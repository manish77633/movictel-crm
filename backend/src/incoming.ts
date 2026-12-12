import { transaction } from './database.js'
import { queueLeadAlerts, releaseLeadDigests } from './lead-notifications.js'
import { clientAssignees } from './client-assignment.js'
import { z } from 'zod'
import {
  Activity,
  Conversation,
  FacebookForm,
  Integration,
  Lead,
  Message,
  WebhookEvent,
} from './models.js'
import { log } from './logging.js'
import { env, production } from './config.js'
import { metaConfig } from './meta-config.js'
import { graph } from './graph.js'
import { pageToken, syncFacebook } from './integrations.js'
import { publish, schedule } from './runtime.js'
import { inbound, delivery } from './webhooks.js'
import { id, providerId } from './validation.js'

import { normalizeLead } from './meta-lead-fields.js'
import { dueMetaDelivery, processMetaDelivery } from './meta-intake.js'

export { normalizeLead } from './meta-lead-fields.js'
async function facebookLead(workspaceId: string, value: unknown, eventKey: string) {
  const { pageId, formId, leadId, historical } = z
    .object({
      pageId: providerId,
      formId: providerId,
      leadId: providerId,
      historical: z.boolean().optional(),
    })
    .parse(value)
  if (!(await FacebookForm.exists({ workspaceId, pageId, externalId: formId, selected: true })))
    return
  const fetched = await graph<{
    field_data?: { name: string; values: string[] }[]
    campaign_name?: string
    platform?: string
    created_time?: string
  }>(leadId, await pageToken(workspaceId, pageId), {
    fields: 'id,field_data,campaign_name,platform,created_time',
  })
  const answers = Object.fromEntries(
    (fetched.field_data || []).map((item) => [item.name, item.values]),
  )
  const source = fetched.platform === 'ig' ? 'Instagram' : 'Facebook'
  const batchId = 'meta:' + workspaceId + ':' + leadId
  const consentAllowed =
    env.META_OPT_IN_FORM_ID === formId &&
    !!env.META_OPT_IN_FIELD &&
    !!env.META_OPT_IN_ACCEPTED_VALUE &&
    answers[env.META_OPT_IN_FIELD]?.[0] === env.META_OPT_IN_ACCEPTED_VALUE
  const consent = consentAllowed && !historical ? 'granted' : 'unknown'
  const receivedAt = fetched.created_time ? new Date(fetched.created_time) : undefined
  const row = await transaction(async (session) => {
    const filter = { workspaceId, source, externalId: leadId }
    const existing = await Lead.findOne(filter).session(session)
    if (existing) return existing
    const [assignedTo] = await clientAssignees(workspaceId, undefined, 1, session)
    const [created] = await Lead.create(
      [
        {
          ...filter,
          ...normalizeLead(answers, leadId),
          pageId,
          formId,
          campaign: fetched.campaign_name,
          legacyMetaAlertedAt: new Date(),
          status: 'New',
          consent,
          consentAt: consent === 'granted' ? new Date() : undefined,
          receivedAt: receivedAt && Number.isFinite(receivedAt.getTime()) ? receivedAt : undefined,
          assignedTo,
        },
      ],
      { session },
    )
    await queueLeadAlerts(
      workspaceId,
      batchId,
      undefined,
      undefined,
      fetched.campaign_name || source,
      'Lead form',
      [{ id: String(created._id), name: created.name || 'Lead', assignedTo }],
      session,
    )
    return created
  })
  if (!row) return
  await releaseLeadDigests(batchId)
  await Activity.updateOne(
    { workspaceId, eventKey },
    {
      $setOnInsert: {
        leadId: String(row._id),
        kind: 'lead.imported',
        detail: 'Lead imported from ' + source,
      },
    },
    { upsert: true },
  )
  if (!historical) await schedule(workspaceId, String(row._id), 'lead.imported', eventKey, formId)
  await Integration.updateOne({ workspaceId, provider: 'facebook' }, { lastSyncAt: new Date() })
}
const order: Record<string, number> = {
  queued: 0,
  sending: 0,
  unknown: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
}
export function canApplyStatus(current: string, incoming: string) {
  if (incoming === 'failed') return order[current] < 2
  if (current === 'failed') return incoming === 'delivered' || incoming === 'read'
  return order[incoming] > order[current]
}
async function whatsappEvent(workspaceId: string, value: unknown) {
  const event = z
    .object({ phoneId: providerId, message: inbound.optional(), status: delivery.optional() })
    .parse(value)
  if (!(await Integration.exists({ workspaceId, provider: 'whatsapp', phoneId: event.phoneId })))
    return
  if (event.status) {
    const receipt = event.status
    const callback = id.safeParse(receipt.biz_opaque_callback_data)
    const row = await Message.findOne({
      workspaceId,
      direction: 'outbound',
      providerPhoneId: event.phoneId,
      $or: [{ externalId: receipt.id }, ...(callback.success ? [{ _id: callback.data }] : [])],
    })
    if (!row) throw new Error('Outbound message is not recorded yet.')
    if (canApplyStatus(row.status || 'queued', receipt.status))
      await Message.updateOne(
        { _id: row._id, workspaceId, status: row.status },
        {
          status: receipt.status,
          externalId: receipt.id,
          providerTimestamp: new Date(Number(receipt.timestamp) * 1000),
        },
      )
    return
  }
  if (!event.message) return
  const message = event.message
  const phone = '+' + message.from
  const text = message.text?.body || message.image?.caption || message.document?.filename || ''
  const time = new Date(Number(message.timestamp) * 1000)
  if (!Number.isFinite(time.getTime()) || time.getTime() > Date.now() + 300_000) return
  await transaction(async (session) => {
    if (await Message.exists({ workspaceId, externalId: message.id }).session(session)) return
    const optedOut = /^(stop|unsubscribe|opt out)$/i.test(text.trim())
    if (optedOut)
      await Lead.updateMany({ workspaceId, phone }, { consent: 'opted_out' }, { session })
    const existing = await Conversation.findOne({ workspaceId, phone }).session(session)
    let lead = existing?.leadId
      ? await Lead.findOne({ workspaceId, _id: existing.leadId, archivedAt: null }).session(session)
      : await Lead.findOne({ workspaceId, phone, archivedAt: null })
          .sort('-createdAt')
          .session(session)
    if (existing?.leadId && !lead) return
    if (!lead) {
      const [assignedTo] = await clientAssignees(workspaceId, undefined, 1, session)
      const [created] = await Lead.create(
        [
          {
            workspaceId,
            phone,
            name: phone,
            source: 'WhatsApp',
            receivedAt: time,
            assignedTo,
            status: 'New',
            consent: optedOut ? 'opted_out' : 'unknown',
          },
        ],
        { session },
      )
      lead = created
    }
    const leadId = String(lead._id)
    const chat = await Conversation.findOneAndUpdate(
      { workspaceId, phone },
      {
        $set: {
          lastMessage: text,
          status: 'open',
          lastInboundPhoneId: event.phoneId,
          ...(existing?.lastInboundPhoneId !== event.phoneId && { lastInboundAt: time }),
        },
        $setOnInsert: { leadId },
        ...(existing?.lastInboundPhoneId === event.phoneId && { $max: { lastInboundAt: time } }),
        $inc: { unread: 1 },
      },
      { upsert: true, new: true, session, setDefaultsOnInsert: false },
    )
    if (!chat) return
    await Message.create(
      [
        {
          workspaceId,
          conversationId: String(chat._id),
          externalId: message.id,
          direction: 'inbound',
          providerPhoneId: event.phoneId,
          type: message.type,
          text,
          mediaId: message.image?.id || message.document?.id,
          status: 'received',
          providerTimestamp: time,
        },
      ],
      { session },
    )
    await Activity.create(
      [{ workspaceId, leadId, kind: 'message.received', detail: 'WhatsApp message received' }],
      { session },
    )
  })
}
export function pendingEventFilter(now = new Date()) {
  return {
    status: 'pending',
    $or: [
      ...(!production
        ? [
            { provider: 'whatsapp' },
            { provider: 'facebook', 'payload.metaPageId': { $exists: false } },
            { provider: 'facebook-sync', 'payload.connectionId': { $exists: false } },
          ]
        : []),
      ...(metaConfig.configured
        ? [
            dueMetaDelivery(now),
            { provider: 'facebook-sync', 'payload.connectionId': { $exists: true } },
          ]
        : []),
    ],
  }
}

export async function drainMetaEvents() {
  if (!metaConfig.configured) return
  const events = await WebhookEvent.find({
    $or: [
      dueMetaDelivery(new Date()),
      { provider: 'facebook-sync', status: 'pending', 'payload.connectionId': { $exists: true } },
    ],
  })
    .sort('createdAt')
    .limit(100)
    .select('_id')
  for (let start = 0; start < events.length; start += 5) {
    await Promise.all(
      events.slice(start, start + 5).map(async (event) => {
        const eventId = String(event._id)
        try {
          await processEvent(eventId)
        } catch {
          log.warn({ eventId }, 'Could not process queued Meta job')
        }
      }),
    )
  }
}

export async function processEvent(eventId: string) {
  const event = await WebhookEvent.findOne({ _id: eventId, ...pendingEventFilter() }).lean()
  if (!event?.workspaceId) return
  const { workspaceId } = event
  if (event.provider === 'facebook') {
    if (typeof event.payload === 'object' && event.payload && 'metaPageId' in event.payload)
      return processMetaDelivery(eventId)
    await facebookLead(workspaceId, event.payload, event.eventKey || eventId)
  }
  if (event.provider === 'facebook-sync') {
    const { connectionId, pageId, range } = z
      .object({
        connectionId: id.optional(),
        pageId: id.optional(),
        range: z.object({ from: z.iso.datetime(), to: z.iso.datetime() }).optional(),
      })
      .parse(event.payload || {})
    const leaseUntil = new Date(Date.now() + 600_000)
    const lease = { _id: eventId, leaseUntil }
    const claim = await WebhookEvent.findOneAndUpdate(
      {
        _id: eventId,
        status: 'pending',
        $or: [{ leaseUntil: null }, { leaseUntil: { $lte: new Date() } }],
      },
      { leaseUntil },
    )
    if (!claim) return
    try {
      await syncFacebook(workspaceId, connectionId, range, pageId)
      await WebhookEvent.updateOne(lease, {
        status: 'processed',
        $unset: { leaseUntil: 1, payload: 1 },
      })
    } finally {
      await WebhookEvent.updateOne(lease, { $unset: { leaseUntil: 1 } })
    }
    publish(workspaceId)
    return
  }
  if (event.provider === 'whatsapp') await whatsappEvent(workspaceId, event.payload)
  await WebhookEvent.updateOne({ _id: eventId }, { status: 'processed', $unset: { payload: 1 } })
  publish(workspaceId)
}
