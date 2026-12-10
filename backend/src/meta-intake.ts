import { log } from './logging.js'
import type { ClientSession } from 'mongoose'
import { z } from 'zod'
import { env } from './config.js'
import { transaction } from './database.js'
import { graph, GraphError } from './graph.js'
import { writeImportedLeads } from './imported-leads.js'
import { queueLeadAlerts, releaseLeadDigests } from './lead-notifications.js'
import { metaConfig } from './meta-config.js'
import { queueConversion } from './meta-conversions.js'
import { saveMetaHealth } from './meta-health.js'
import { discoverMetaForms } from './meta-forms.js'
import { normalizeLead } from './meta-lead-fields.js'
import {
  Activity,
  Lead,
  MetaConnection,
  MetaLeadForm,
  Member,
  Notification,
  MetaPage,
  SheetConnection,
  WebhookEvent,
  Workspace,
} from './models.js'
import { publish, publishNewMetaLead, schedule } from './runtime.js'
import { id, providerId } from './validation.js'

export const metaDelivery = z.object({
  leadId: providerId,
  pageId: providerId,
  formId: providerId,
  metaPageId: id,
  historical: z.boolean().optional(),
  webhookReceivedAt: z.iso.datetime().optional(),
  intakeSource: z.enum(['poller', 'backfill']).optional(),
})
type Delivery = z.infer<typeof metaDelivery>
const field = z.object({
  name: z.string().min(1).max(250),
  values: z.array(z.string().max(10_000)).max(100),
})
const graphLead = z.object({
  id: providerId,
  form_id: providerId.nullish(),
  field_data: z.array(field).max(500).default([]),
  ad_id: providerId.nullish(),
  ad_name: z.string().nullish(),
  adset_id: providerId.nullish(),
  adset_name: z.string().nullish(),
  campaign_id: providerId.nullish(),
  campaign_name: z.string().nullish(),
  platform: z.string().nullish(),
  created_time: z
    .string()
    .refine((value) => Number.isFinite(Date.parse(value)))
    .nullish(),
})

async function target(workspaceId: string, value: Delivery, session?: ClientSession) {
  const page = await MetaPage.findOne({
    workspaceId,
    _id: value.metaPageId,
    pageId: value.pageId,
    ...(!value.historical && { webhookSubscribed: true }),
  })
    .select('+encryptedPageToken')
    .session(session ?? null)
    .lean()
  if (!page?.encryptedPageToken || !page.connectionId) return
  const form = await MetaLeadForm.findOne({
    workspaceId,
    pageId: value.metaPageId,
    formId: value.formId,
    enabled: true,
    providerInactive: { $ne: true },
  })
    .session(session ?? null)
    .lean()
  if (!form?.campaignConnectionId) return
  const connection = await MetaConnection.findOne({ workspaceId, _id: page.connectionId })
    .session(session ?? null)
    .lean()
  const campaign = await SheetConnection.findOne({ workspaceId, _id: form.campaignConnectionId })
    .session(session ?? null)
    .lean()
  if (
    !connection ||
    connection.status === 'revoked' ||
    !campaign ||
    !(await Workspace.exists({ _id: workspaceId, archivedAt: null }).session(session ?? null))
  )
    return
  return {
    pageToken: page.encryptedPageToken,
    acceptLeadsFrom: page.acceptLeadsFrom,
    form,
    connection,
    campaign,
  }
}

export async function markMetaPageExpired(
  workspaceId: string,
  metaPageId: string,
  encryptedPageToken: string,
) {
  const changed = await transaction(async (session) => {
    const page = await MetaPage.findOne({
      workspaceId,
      _id: metaPageId,
      encryptedPageToken,
    }).session(session)
    if (!page?.connectionId) return false
    const scope = { workspaceId, _id: page.connectionId }
    const row = await MetaConnection.findOne(scope).session(session)
    if (!row || row.pageTokenInvalidAt) return false
    await saveMetaHealth(scope, 'invalid', row.tokenExpiresAt ?? null, new Date(), session)
    await MetaConnection.updateOne(scope, { pageTokenInvalidAt: new Date() }, { session })
    return true
  })
  if (changed) publish(workspaceId)
}

const deliveryLatencyThresholdMs = 30_000

async function notifyHighMetaLatency(
  workspaceId: string,
  pageId: string,
  metaPageId: string,
  now: Date,
) {
  const cutoff = new Date(now.getTime() - 86400_000)
  const eligible = await MetaPage.exists({
    _id: metaPageId,
    workspaceId,
    $or: [{ lastLatencyAlertAt: null }, { lastLatencyAlertAt: { $lt: cutoff } }],
  })
  if (!eligible) return
  const rows = await Lead.find({
    workspaceId,
    pageId,
    metaIntakeSource: 'webhook',
    metaCreatedAt: { $type: 'date' },
    metaSavedAt: { $gte: new Date(now.getTime() - 3600_000) },
  })
    .select('metaSavedAt metaCreatedAt')
    .sort('-metaSavedAt')
    .limit(100)
    .lean()
  const durations = rows
    .map((row) => row.metaSavedAt!.getTime() - row.metaCreatedAt!.getTime())
    .filter((ms) => ms >= 0)
    .sort((a, b) => a - b)
  const p95 = durations[Math.ceil(durations.length * 0.95) - 1]
  if (durations.length < 5 || p95 <= deliveryLatencyThresholdMs) return
  await transaction(async (session) => {
    const changed = await MetaPage.updateOne(
      {
        _id: metaPageId,
        workspaceId,
        $or: [{ lastLatencyAlertAt: null }, { lastLatencyAlertAt: { $lt: cutoff } }],
      },
      { lastLatencyAlertAt: now },
      { session },
    )
    if (!changed.matchedCount) return
    const staff = await Member.find({ workspaceId, role: { $in: ['owner', 'admin'] } })
      .select('userId')
      .session(session)
      .lean()
    await Notification.insertMany(
      staff.map(({ userId }) => ({
        workspaceId,
        userId,
        text: 'Recent Meta lead p95 delivery time exceeds 30 seconds.',
      })),
      { session },
    )
  })
  publish(workspaceId)
}

export async function importMetaLead(workspaceId: string, value: Delivery) {
  if (!metaConfig.configured) return 'ignored'
  let route = await target(workspaceId, value)
  if (
    !route &&
    !value.historical &&
    (await MetaPage.exists({
      workspaceId,
      _id: value.metaPageId,
      pageId: value.pageId,
      webhookSubscribed: true,
      defaultCampaignId: { $type: 'string' },
    }))
  ) {
    await discoverMetaForms(workspaceId, value.metaPageId)
    route = await target(workspaceId, value)
    if (
      !route &&
      !(await MetaLeadForm.exists({
        workspaceId,
        pageId: value.metaPageId,
        formId: value.formId,
      }))
    )
      throw new GraphError('not_found')
  }
  if (!route) return 'ignored'
  let fetched
  try {
    fetched = graphLead.parse(
      await graph(value.leadId, metaConfig.tokenCipher.decrypt(route.pageToken), {
        fields:
          'id,form_id,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,platform,created_time',
      }),
    )
  } catch (error) {
    if (error instanceof GraphError && error.kind === 'token_expired')
      await markMetaPageExpired(workspaceId, value.metaPageId, route.pageToken)
    throw error
  }
  if (fetched.id !== value.leadId || (fetched.form_id && fetched.form_id !== value.formId))
    return 'ignored'
  if (
    route.acceptLeadsFrom &&
    (!fetched.created_time || Date.parse(fetched.created_time) < route.acceptLeadsFrom.getTime())
  )
    return 'ignored'
  const answers = Object.fromEntries(fetched.field_data.map(({ name, values }) => [name, values]))
  const { answers: sourceAnswers, ...contact } = normalizeLead(answers, value.leadId)
  const source = fetched.platform === 'ig' ? 'Instagram' : 'Facebook'
  const batchId = 'meta:' + workspaceId + ':' + value.leadId
  const now = new Date()
  const consent =
    !value.historical &&
    env.META_OPT_IN_FORM_ID === value.formId &&
    env.META_OPT_IN_FIELD &&
    env.META_OPT_IN_ACCEPTED_VALUE &&
    answers[env.META_OPT_IN_FIELD]?.[0] === env.META_OPT_IN_ACCEPTED_VALUE
  const result = await transaction(async (session) => {
    const current = await target(workspaceId, value, session)
    if (!current || current.pageToken !== route.pageToken) return false
    const { form, campaign, connection } = current
    const campaignId = String(campaign._id)
    const clientId = connection.clientId ?? undefined
    const campaignName = campaign.campaignName || campaign.tabName || 'Meta Lead Ads'
    const formName = form.name || 'Meta Lead Form'
    const sourceFields = [
      ...fetched.field_data.map(({ name, values }) => ({ label: name, value: values.join(', ') })),
      ...Object.entries({
        ad_id: fetched.ad_id,
        ad_name: fetched.ad_name,
        adset_id: fetched.adset_id,
        adset_name: fetched.adset_name,
        campaign_id: fetched.campaign_id,
        campaign_name: fetched.campaign_name,
        form_name: formName,
        platform: fetched.platform,
      }).flatMap(([label, value]) => (value ? [{ label, value }] : [])),
    ]
    const identity = { workspaceId, metaLeadId: value.leadId }
    const prior = await Lead.findOne(identity).session(session)
    const legacy =
      !prior &&
      (await Lead.findOne({
        workspaceId,
        source,
        externalId: value.leadId,
        pageId: value.pageId,
        formId: value.formId,
        metaLeadId: null,
        campaignSheetId: null,
      }).session(session))
    // A reassigned form must never refresh a lead owned by another client or campaign.
    if (
      prior &&
      (prior.metaFormId !== value.formId ||
        (prior.metaClientId ?? undefined) !== clientId ||
        (prior.campaignSheetId && prior.campaignSheetId !== campaignId))
    )
      return false
    const result = await writeImportedLeads(
      [
        {
          updateOne: {
            filter: legacy ? { workspaceId, _id: legacy._id } : identity,
            update: {
              $set: {
                answers: sourceAnswers,
                sheetFields: sourceFields,
                ...(fetched.created_time && { receivedAt: new Date(fetched.created_time) }),
                ...((legacy || (prior && !prior.campaignSheetId)) && {
                  metaLeadId: value.leadId,
                  metaFormId: value.formId,
                  metaConnectionId: String(connection._id),
                  metaClientId: clientId,
                  campaignSheetId: campaignId,
                  campaignSheetName: campaignName,
                }),
              },
              $setOnInsert: {
                ...contact,
                source,
                externalId: value.leadId,
                metaCreatedAt: fetched.created_time ? new Date(fetched.created_time) : undefined,
                metaWebhookReceivedAt: value.webhookReceivedAt
                  ? new Date(value.webhookReceivedAt)
                  : undefined,
                metaSavedAt: now,
                metaIntakeSource: value.intakeSource ?? (value.historical ? 'backfill' : 'webhook'),
                metaFormId: value.formId,
                metaConnectionId: String(connection._id),
                metaClientId: clientId,
                pageId: value.pageId,
                formId: value.formId,
                campaign: campaignName,
                campaignSheetId: campaignId,
                campaignSheetName: campaignName,
                status: 'New',
                consent: consent ? 'granted' : 'unknown',
                ...(consent && { consentAt: now }),
                createdAt: now,
                updatedAt: now,
              },
            },
            upsert: true,
            timestamps: false,
          },
        },
      ],
      {
        workspaceId,
        campaignId,
        clientId,
        campaign: campaignName,
        tab: formName,
        batchId,
        names: [contact.name],
      },
      session,
    )
    const newlyMapped = legacy ?? (prior && !prior.campaignSheetId ? prior : undefined)
    if (newlyMapped && !newlyMapped.legacyMetaAlertedAt && !newlyMapped.archivedAt) {
      await queueLeadAlerts(
        workspaceId,
        batchId,
        campaignId,
        undefined,
        campaignName,
        formName,
        [
          {
            id: String(newlyMapped._id),
            name: newlyMapped.name || contact.name,
            assignedTo: newlyMapped.assignedTo,
          },
        ],
        session,
        clientId,
      )
    }
    if (result.upsertedCount) {
      const leadId = String(result.upsertedIds[0])
      await Activity.create(
        [
          {
            workspaceId,
            eventKey: batchId,
            leadId,
            kind: 'lead.imported',
            detail: 'Lead imported from ' + source,
          },
        ],
        { session },
      )
      const imported = await Lead.findOne({ workspaceId, _id: leadId }).session(session)
      if (imported) await queueConversion(imported, 'New', now, leadId, session)
      await MetaPage.updateOne({ workspaceId, _id: form.pageId }, { lastLeadAt: now }, { session })
      if (!value.historical)
        await schedule(workspaceId, leadId, 'lead.imported', batchId, value.formId, session)
    }
    return {
      changed: Boolean(result.upsertedCount || result.modifiedCount),
      insertedId: result.upsertedCount ? String(result.upsertedIds[0]) : undefined,
    }
  })
  if (!result) return 'ignored'
  await releaseLeadDigests(batchId)
  if (result.changed) publish(workspaceId)
  if (result.insertedId && !value.historical)
    await publishNewMetaLead(workspaceId, result.insertedId, batchId).catch(() =>
      log.warn({ workspaceId, leadId: result.insertedId }, 'Meta lead badge dispatch failed'),
    )
  if (
    result.insertedId &&
    !value.historical &&
    fetched.created_time &&
    now.getTime() - Date.parse(fetched.created_time) > deliveryLatencyThresholdMs
  ) {
    await notifyHighMetaLatency(workspaceId, value.pageId, value.metaPageId, now).catch(() =>
      log.warn({ workspaceId, pageId: value.pageId }, 'Meta latency alert failed'),
    )
  }
  return 'processed'
}

export function dueMetaDelivery(now: Date) {
  return {
    status: 'pending',
    provider: 'facebook',
    'payload.metaPageId': { $exists: true },
    $and: [
      { $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] },
      { $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
    ],
  }
}

export async function processMetaDelivery(eventId: string, now = new Date()) {
  if (!metaConfig.configured) return
  const leaseUntil = new Date(now.getTime() + 300_000)
  const scope = { _id: eventId, leaseUntil }
  const event = await WebhookEvent.findOneAndUpdate(
    { _id: eventId, ...dueMetaDelivery(now) },
    {
      $inc: { attempts: 1 },
      $set: { leaseUntil },
    },
    { new: true },
  )
  if (!event) return
  const parsed = metaDelivery.safeParse(event.payload)
  let result: string
  let errorClass: string | undefined
  try {
    result = parsed.success ? await importMetaLead(event.workspaceId, parsed.data) : 'ignored'
    if (result === 'ignored') errorClass = 'ineligible_form_or_lead'
  } catch (error) {
    errorClass =
      error instanceof GraphError
        ? error.kind
        : error instanceof z.ZodError
          ? 'malformed_provider_response'
          : 'processing_error'
    result =
      (event.attempts ?? 1) >= (errorClass === 'not_found' ? 8 : 5) ||
      errorClass === 'token_expired'
        ? 'failed'
        : 'pending'
  }
  const attempt = event.attempts ?? 1
  const quick = [2000, 5000, 15000, 60000]
  const retryDelay =
    errorClass === 'not_found' && attempt <= quick.length
      ? quick[attempt - 1]
      : Math.min(300000, 5000 * 2 ** (attempt - 1))
  const nextAttemptAt = result === 'pending' ? new Date(now.getTime() + retryDelay) : null
  await WebhookEvent.updateOne(scope, {
    $set: { status: result, nextAttemptAt, errorClass: errorClass ?? null },
    $unset: { leaseUntil: 1, ...(result === 'processed' && { payload: 1 }) },
  })
  if (errorClass)
    log.warn(
      {
        eventId,
        errorClass,
        ...((event.attempts ?? 0) >= 5 && { alert: 'meta_intake_retries_exhausted' }),
      },
      'Meta intake did not complete',
    )
}
