import type { ClientSession } from 'mongoose'
import { z } from 'zod'
import { env, production } from './config.js'
import { transaction } from './database.js'
import { graph, GraphError } from './graph.js'
import { log } from './logging.js'
import { metaConfig, sheetFeedbackConfig } from './meta-config.js'
import { saveMetaHealth } from './meta-health.js'
import {
  Lead,
  LeadEvent,
  MetaConnection,
  MetaDataset,
  MetaLeadForm,
  MetaPage,
  MetaStageEventMapping,
  SheetConnection,
  Workspace,
} from './models.js'
import { publish } from './runtime.js'
import { digest } from './security.js'
import { statuses } from './validation.js'

export const conversionType = 'meta.crm_stage'
export const metaFeedbackAcknowledgment = 'meta-crm-feedback-v1'
export const sheetConversionType = 'sheets.crm_stage'

export function sheetFeedbackDatasetScope(workspaceId: string) {
  return { workspaceId, connectionId: 'google-sheets' }
}

export function sheetFeedbackCampaign(workspaceId: string, campaignId: string) {
  return SheetConnection.findOne({ workspaceId, _id: campaignId, kind: { $ne: 'meta' } }).select(
    'feedbackDatasetRecordId feedbackAuthorizedAt',
  )
}
const day = 86_400_000
export const conversionStage = z.enum(statuses)
export const conversionEventName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u)
type Stage = z.infer<typeof conversionStage>
const defaults: Record<Stage, string> = {
  New: 'Lead',
  Contacted: 'Lead_Contacted',
  Interested: 'Lead_Qualified',
  'Follow-up': 'Lead_FollowUp',
  Converted: 'Lead_Converted',
  Lost: 'Lead_Lost',
}
export async function stageMappings(workspaceId: string, session?: ClientSession) {
  const rows = await MetaStageEventMapping.find({ workspaceId })
    .sort('-updatedAt -_id')
    .session(session ?? null)
    .lean()
  return statuses.map((stage) => {
    const found = rows.find((row) => row.stage === stage)
    return {
      stage,
      eventName: found?.eventName ?? defaults[stage],
      enabled: found?.enabled ?? stage !== 'Follow-up',
    }
  })
}

export function hashConversionContact(email?: string, phone?: string) {
  const normalizedEmail = z.email().safeParse(email?.trim().toLowerCase())
  const input = phone
    ?.trim()
    .replace(/[\s().-]/g, '')
    .replace(/^00/, '+')
  const normalizedPhone =
    input && /^\+?[1-9]\d{6,14}$/.test(input) ? input.replace(/^\+/, '') : undefined
  return {
    hashedEmail: normalizedEmail.success ? digest(normalizedEmail.data) : undefined,
    hashedPhone: normalizedPhone ? digest(normalizedPhone) : undefined,
  }
}

export function conversionPayload(event: {
  eventName: string
  eventId: string
  occurredAt: Date
  metaLeadId: string
  hashedEmail?: string
  hashedPhone?: string
}) {
  const testCode =
    !production &&
    z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,80}$/)
      .safeParse(env.META_TEST_EVENT_CODE)
  return {
    data: [
      {
        event_name: event.eventName,
        event_id: event.eventId,
        event_time: Math.floor(event.occurredAt.getTime() / 1000),
        action_source: 'system_generated',
        user_data: {
          lead_id: event.metaLeadId,
          ...(event.hashedEmail && { em: [event.hashedEmail] }),
          ...(event.hashedPhone && { ph: [event.hashedPhone] }),
        },
        custom_data: { event_source: 'crm', lead_event_source: 'Movictel CRM' },
      },
    ],
    ...(testCode && testCode.success && { test_event_code: testCode.data }),
  }
}

type ConversionLead = {
  _id: unknown
  workspaceId: string
  source?: string
  sheetMetaLeadId?: string
  sheetFeedbackConsent?: string
  metaLeadId?: string
  metaFormId?: string
  metaClientId?: string
  metaConnectionId?: string
  pageId?: string
  campaignSheetId?: string
  receivedAt?: Date
  createdAt?: Date
  consent?: string
  email?: string
  phone?: string
}

function sheetFeedbackAllowed(
  lead: Pick<ConversionLead, 'consent' | 'sheetFeedbackConsent'>,
  campaignAuthorized: boolean,
) {
  return (
    lead.consent !== 'opted_out' &&
    lead.sheetFeedbackConsent !== 'opted_out' &&
    (campaignAuthorized || lead.sheetFeedbackConsent === 'granted')
  )
}

function inWindow(occurredAt: Date, receivedAt: Date | undefined, now: Date) {
  return (
    (!receivedAt ||
      Math.floor(occurredAt.getTime() / 1000) > Math.floor(receivedAt.getTime() / 1000)) &&
    occurredAt <= now &&
    occurredAt.getTime() >= now.getTime() - 7 * day
  )
}

async function conversionConnection(row: ConversionLead, session: ClientSession) {
  const { workspaceId } = row
  if (row.metaConnectionId)
    return MetaConnection.findOne({
      workspaceId,
      _id: row.metaConnectionId,
      clientId: row.metaClientId ?? null,
    }).session(session)
  if (!row.pageId || !row.metaFormId) return
  const page = await MetaPage.findOne({ workspaceId, pageId: row.pageId }).session(session)
  if (
    !page?.connectionId ||
    !(await MetaLeadForm.exists({
      workspaceId,
      pageId: String(page._id),
      formId: row.metaFormId,
    }).session(session))
  )
    return
  return MetaConnection.findOne({
    workspaceId,
    _id: page.connectionId,
    clientId: row.metaClientId ?? null,
  }).session(session)
}

export async function queueConversion(
  row: ConversionLead,
  stage: Stage,
  occurredAt: Date,
  changeId: string,
  session: ClientSession,
) {
  if (row.source === 'Google Sheets') {
    if (!sheetFeedbackConfig.configured || !row.campaignSheetId || !row.sheetMetaLeadId) return
    if (stage !== 'Interested' && stage !== 'Converted') return
    const campaign = await sheetFeedbackCampaign(row.workspaceId, row.campaignSheetId).session(
      session,
    )
    if (!campaign?.feedbackDatasetRecordId) return
    const errorClass = sheetFeedbackAllowed(row, Boolean(campaign.feedbackAuthorizedAt))
      ? undefined
      : 'consent_not_granted'
    const eventId = digest([String(row._id), sheetConversionType, stage, changeId].join(':'))
    await LeadEvent.updateOne(
      { eventId },
      {
        $setOnInsert: {
          workspaceId: row.workspaceId,
          leadId: String(row._id),
          type: sheetConversionType,
          stage,
          eventName: defaults[stage],
          occurredAt,
          campaignId: row.campaignSheetId,
          datasetRecordId: campaign.feedbackDatasetRecordId,
          status: errorClass ? 'skipped' : 'pending',
          errorClass,
          attempts: 0,
          ...(!errorClass && { metaLeadId: row.sheetMetaLeadId }),
        },
      },
      { upsert: true, session },
    )
    return
  }
  if (!row.metaLeadId && !row.metaFormId && !row.metaConnectionId) return
  const { workspaceId } = row
  const workspace = await Workspace.findOne({ _id: workspaceId, archivedAt: null })
    .session(session)
    .lean()
  const leadId = String(row._id)
  const mapping = (await stageMappings(workspaceId, session)).find((item) => item.stage === stage)
  const connection = await conversionConnection(row, session)
  const connectionId = connection ? String(connection._id) : undefined
  const campaignId = row.campaignSheetId
  const scope = { workspaceId, connectionId, encryptedAccessToken: { $type: 'string' } }
  const dataset =
    connection &&
    ((campaignId &&
      (await MetaDataset.findOne({ ...scope, campaignIds: campaignId }).session(session))) ||
      (await MetaDataset.findOne({ ...scope, connectionDefault: true }).session(session)))
  const errorClass =
    !row.metaLeadId || !/^\d{15,17}$/.test(row.metaLeadId)
      ? 'no_lead_id'
      : !mapping?.enabled
        ? 'stage_unmapped'
        : row.consent === 'opted_out'
          ? 'lead_opted_out'
          : !workspace?.metaFeedbackEnabled
            ? 'feedback_disabled'
            : !inWindow(occurredAt, row.receivedAt ?? row.createdAt, occurredAt)
              ? 'outside_time_window'
              : !connection ||
                  !['active', undefined].includes(connection.status) ||
                  connection.health === 'invalid' ||
                  connection.conversionTokenInvalidAt ||
                  (connection.tokenExpiresAt && connection.tokenExpiresAt <= occurredAt)
                ? 'connection_unavailable'
                : !dataset
                  ? 'no_dataset'
                  : !metaConfig.configured
                    ? 'meta_not_configured'
                    : undefined
  const eventId = digest([leadId, stage, occurredAt.toISOString(), changeId].join(':'))
  await LeadEvent.updateOne(
    { eventId },
    {
      $setOnInsert: {
        workspaceId,
        leadId,
        type: conversionType,
        stage,
        occurredAt,
        eventName: mapping?.eventName,
        connectionId,
        campaignId,
        clientId: row.metaClientId,
        datasetRecordId: dataset ? String(dataset._id) : undefined,
        status: errorClass ? 'skipped' : 'pending',
        errorClass,
        attempts: 0,
        ...(!errorClass && {
          metaLeadId: row.metaLeadId,
          ...(workspace?.metaFeedbackSendContact && hashConversionContact(row.email, row.phone)),
        }),
      },
    },
    { upsert: true, session },
  )
}

export function dueConversions(now = new Date(), type = conversionType) {
  const config = type === sheetConversionType ? sheetFeedbackConfig : metaConfig
  return {
    type,
    ...(!config.configured && { _id: { $exists: false } }),
    status: 'pending',
    $and: [
      { $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] },
      { $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
    ],
  }
}

const resultSchema = z.object({
  events_received: z.number().int().positive(),
  fbtrace_id: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .optional()
    .catch(undefined),
})
export async function processConversion(eventId: string, now = new Date(), type = conversionType) {
  const config = type === sheetConversionType ? sheetFeedbackConfig : metaConfig
  if (!config.configured) return
  const leaseUntil = new Date(now.getTime() + 300_000)
  const scope = { _id: eventId, leaseUntil }
  const event = await LeadEvent.findOneAndUpdate(
    { _id: eventId, ...dueConversions(now, type) },
    {
      $set: { leaseUntil },
    },
    { new: true },
  ).select('+metaLeadId +hashedEmail +hashedPhone')
  if (!event) return
  const { workspaceId } = event
  const finish = async (
    status: string,
    errorClass: string | null,
    nextAttemptAt: Date | null = null,
    fbtraceId?: string,
  ) => {
    await LeadEvent.updateOne(scope, {
      $set: {
        status,
        errorClass,
        nextAttemptAt,
        ...(fbtraceId && { fbtraceId }),
        ...(status === 'sent' && { sentAt: now }),
      },
      $unset: {
        leaseUntil: 1,
        ...(['sent', 'skipped'].includes(status) && {
          hashedEmail: 1,
          hashedPhone: 1,
          metaLeadId: 1,
        }),
      },
    })
    if (status !== 'pending' || errorClass) publish(workspaceId)
  }
  try {
    if (!event.occurredAt || !event.metaLeadId || !event.eventName)
      return await finish('skipped', 'no_lead_id')
    const fromSheet = event.type === sheetConversionType
    const row = await Lead.findOne({ workspaceId, _id: event.leadId, archivedAt: null }).lean()
    const workspace = await Workspace.findOne({ _id: workspaceId, archivedAt: null }).lean()
    if (
      !row ||
      (row.source === 'Google Sheets') !== fromSheet ||
      (fromSheet ? row.sheetMetaLeadId : row.metaLeadId) !== event.metaLeadId ||
      (row.metaClientId ?? null) !== (event.clientId ?? null) ||
      (row.campaignSheetId ?? null) !== (event.campaignId ?? null) ||
      !workspace
    )
      return await finish('skipped', 'lead_unavailable')
    if (!inWindow(event.occurredAt, fromSheet ? undefined : (row.receivedAt ?? row.createdAt), now))
      return await finish('skipped', 'outside_time_window')
    const campaign =
      fromSheet && event.campaignId
        ? await sheetFeedbackCampaign(workspaceId, event.campaignId)
        : undefined
    if (fromSheet && !sheetFeedbackAllowed(row, Boolean(campaign?.feedbackAuthorizedAt)))
      return await finish('skipped', 'consent_not_granted')
    if (!fromSheet && row.consent === 'opted_out') return await finish('skipped', 'lead_opted_out')
    if (!fromSheet && !workspace.metaFeedbackEnabled)
      return await finish('skipped', 'feedback_disabled')
    const earlier = await LeadEvent.exists({
      workspaceId,
      leadId: event.leadId,
      type: event.type,
      status: 'pending',
      datasetRecordId: event.datasetRecordId,
      $or: [
        { occurredAt: { $lt: event.occurredAt } },
        { occurredAt: event.occurredAt, _id: { $lt: event._id } },
      ],
    })
    if (earlier)
      return await finish('pending', event.errorClass ?? null, new Date(now.getTime() + 5000))
    const connection = fromSheet
      ? undefined
      : await MetaConnection.findOne({
          workspaceId,
          _id: event.connectionId,
          clientId: event.clientId ?? null,
        }).lean()
    const dataset = await MetaDataset.findOne({
      workspaceId,
      _id: event.datasetRecordId,
      connectionId: fromSheet
        ? sheetFeedbackDatasetScope(workspaceId).connectionId
        : event.connectionId,
    })
      .select('+encryptedAccessToken')
      .lean()
    if (
      !dataset?.datasetId ||
      !dataset.encryptedAccessToken ||
      (fromSheet
        ? campaign?.feedbackDatasetRecordId !== event.datasetRecordId
        : !dataset.connectionDefault && !dataset.campaignIds?.includes(event.campaignId ?? ''))
    )
      return await finish('skipped', 'no_dataset')

    if (dataset.tokenInvalidAt && (fromSheet || (connection && connection.status !== 'revoked')))
      return await finish('pending', 'token_expired', new Date(now.getTime() + 60_000))
    if (
      !fromSheet &&
      (!connection ||
        connection.status !== 'active' ||
        connection.health === 'invalid' ||
        (connection.tokenExpiresAt && connection.tokenExpiresAt <= now))
    )
      return await finish('skipped', 'connection_unavailable')

    const eventIdForDelivery = event.eventId
    if (!eventIdForDelivery) return await finish('skipped', 'invalid_event')
    const attempts = (event.attempts ?? 0) + 1
    await LeadEvent.updateOne(scope, { attempts })
    try {
      const body = conversionPayload({
        eventId: eventIdForDelivery,
        eventName: event.eventName,
        occurredAt: event.occurredAt,
        metaLeadId: event.metaLeadId,
        ...(workspace.metaFeedbackSendContact && {
          hashedEmail: event.hashedEmail,
          hashedPhone: event.hashedPhone,
        }),
      })
      const token = config.tokenCipher.decrypt(dataset.encryptedAccessToken)
      const accepted = resultSchema.parse(
        await graph(dataset.datasetId + '/events', token, {}, body),
      )
      await finish('sent', null, null, accepted.fbtrace_id)
    } catch (error) {
      const kind = error instanceof GraphError ? error.kind : 'invalid_provider_response'
      const trace = error instanceof GraphError ? error.fbtraceId : undefined
      log.warn(
        {
          workspaceId,
          eventId,
          errorClass: kind,
          ...(attempts >= 5 && { alert: 'meta_conversion_retries_exhausted' }),
        },
        'Meta CRM event delivery failed',
      )
      if (kind === 'token_expired') {
        await transaction(async (session) => {
          if (
            !(await MetaDataset.exists({
              _id: dataset._id,
              workspaceId,
              encryptedAccessToken: dataset.encryptedAccessToken,
            }).session(session))
          )
            return
          await MetaDataset.updateOne(
            { workspaceId, _id: dataset._id },
            { tokenInvalidAt: now },
            { session },
          )
          if (!connection) return
          const target = { workspaceId, _id: String(connection._id) }
          await saveMetaHealth(target, 'invalid', connection.tokenExpiresAt ?? null, now, session)
          await MetaConnection.updateOne(target, { conversionTokenInvalidAt: now }, { session })
        })
        await finish('pending', kind, new Date(now.getTime() + 60_000), trace)
      } else {
        await finish(
          attempts >= 5 ? 'failed' : 'pending',
          kind,
          attempts >= 5 ? null : new Date(now.getTime() + 5000 * 2 ** (attempts - 1)),
          trace,
        )
      }
    }
  } finally {
    await LeadEvent.updateOne(scope, { $unset: { leaseUntil: 1 } })
  }
}

async function drainConversionType(type: string) {
  const events = await LeadEvent.find(dueConversions(new Date(), type))
    .select('_id')
    .sort('occurredAt _id')
    .limit(100)
  for (const event of events) {
    const eventId = String(event._id)
    try {
      await processConversion(eventId, new Date(), type)
    } catch {
      log.warn({ eventId }, 'Could not process queued Meta CRM event')
    }
  }
}

export async function drainConversions() {
  if (!metaConfig.configured) return
  await drainConversionType(conversionType)
}

export async function drainSheetFeedback() {
  if (!sheetFeedbackConfig.configured) return
  await drainConversionType(sheetConversionType)
}
