import { dispatchMetaEvents } from './meta-dispatch.js'
import { log } from './logging.js'
import { rateLimit } from 'express-rate-limit'
import { Router } from 'express'
import { z } from 'zod'
import { production, required } from './config.js'
import { digest, equal, validSignature } from './security.js'
import {
  FacebookForm,
  Integration,
  MetaLeadForm,
  MetaPage,
  WebhookEvent,
  Workspace,
} from './models.js'
import { failure } from './runtime.js'
import { providerId } from './validation.js'
import { metaConfig } from './meta-config.js'
export const webhooks = Router()
const rejectedSignatureLimit = rateLimit({
  windowMs: 60_000,
  limit: 600,
  handler: (_req, res) => {
    res.status(401).json({ error: 'Signature verification failed.' })
  },
})
export async function registerEvent(
  workspaceId: string,
  provider: string,
  eventKey: string,
  payload: object,
) {
  try {
    await WebhookEvent.updateOne(
      { provider, eventKey },
      { $setOnInsert: { payload, status: 'pending', workspaceId } },
      { upsert: true },
    )
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error
  }
}
webhooks.get('/:provider', (req, res) => {
  const provider = z.enum(['facebook', 'whatsapp']).parse(req.params.provider)
  const supplied = req.query['hub.verify_token']
  if (req.query['hub.mode'] !== 'subscribe' || typeof supplied !== 'string')
    return failure(403, 'Verification failed.')
  const token =
    provider === 'facebook' && metaConfig.configured
      ? metaConfig.settings.META_WEBHOOK_VERIFY_TOKEN
      : required('META_WEBHOOK_TOKEN')
  if (!equal(digest(supplied), digest(token))) return failure(403, 'Verification failed.')
  res.type('text/plain').send(
    z
      .string()
      .regex(/^\d{1,128}$/)
      .parse(req.query['hub.challenge']),
  )
})
const facebookEvent = z.object({ leadgen_id: providerId, form_id: providerId, page_id: providerId })
export const inbound = z.object({
  id: z.string().min(1).max(250),
  from: providerId,
  timestamp: providerId,
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  image: z.object({ id: providerId, caption: z.string().optional() }).optional(),
  document: z.object({ id: providerId, filename: z.string().optional() }).optional(),
})
export const delivery = z.object({
  id: z.string().min(1).max(250),
  status: z.enum(['sent', 'delivered', 'read', 'failed']),
  timestamp: providerId,
  biz_opaque_callback_data: z.string().optional(),
})
const whatsappValue = z.object({
  metadata: z.object({ phone_number_id: providerId }),
  messages: z.array(inbound).optional(),
  statuses: z.array(delivery).optional(),
})
webhooks.post('/:provider', async (req, res) => {
  const provider = z.enum(['facebook', 'whatsapp']).parse(req.params.provider)
  if (
    !Buffer.isBuffer(req.body) ||
    !validSignature(req.body, req.header('x-hub-signature-256') || '', required('META_APP_SECRET'))
  )
    return rejectedSignatureLimit(req, res, () => {
      res.status(401).json({ error: 'Signature verification failed.' })
    })
  let payload: unknown
  try {
    payload = JSON.parse(req.body.toString('utf8'))
  } catch {
    return failure(400, 'Invalid JSON.')
  }
  const event = z
    .object({
      object: z.string(),
      entry: z.array(
        z.object({
          changes: z.array(z.object({ field: z.string(), value: z.unknown() })).optional(),
        }),
      ),
    })
    .parse(payload)
  const queued: { workspaceId: string; eventKey: string; payload: object; errorClass?: string }[] =
    []
  const changes = event.entry.flatMap((entry) => entry.changes ?? [])
  async function persistChange(change: (typeof changes)[number]) {
    if (provider === 'facebook' && event.object === 'page' && change.field === 'leadgen') {
      const item = facebookEvent.safeParse(change.value)
      if (!item.success) {
        log.info({ reason: 'malformed_change' }, 'Ignored Meta delivery')
        return
      }
      const { page_id: pageId, form_id: formId, leadgen_id: leadId } = item.data
      const page = await MetaPage.findOne({ pageId }).lean()
      if (page) {
        const metaPageId = String(page._id)
        const receivedAt = new Date()
        await MetaPage.updateOne(
          {
            _id: metaPageId,
            workspaceId: page.workspaceId,
            $or: [{ lastWebhookAt: null }, { lastWebhookAt: { $lte: receivedAt } }],
          },
          { lastWebhookAt: receivedAt },
        )
        const form = await MetaLeadForm.findOne({
          workspaceId: page.workspaceId,
          pageId: metaPageId,
          formId,
        }).lean()
        const reason =
          !form || form.providerInactive
            ? page.defaultCampaignId
              ? undefined
              : 'unknown_form'
            : !page.webhookSubscribed || !form.enabled
              ? 'disabled_form'
              : !form.campaignConnectionId
                ? 'unmapped_form'
                : undefined
        if (reason) log.info({ reason }, 'Ignored Meta delivery')
        if (
          page.webhookSubscribed &&
          (await Workspace.exists({ _id: page.workspaceId, archivedAt: null }))
        )
          queued.push({
            workspaceId: page.workspaceId,
            eventKey: page.workspaceId + ':' + leadId,
            errorClass: reason,
            payload: {
              pageId,
              formId,
              leadId,
              metaPageId,
              webhookReceivedAt: receivedAt.toISOString(),
            },
          })
        return
      }
      // TODO(Phase 5): Remove the development-only legacy Facebook form lookup.
      if (production) {
        log.info({ reason: 'unknown_page' }, 'Ignored Meta delivery')
        return
      }
      const form = await FacebookForm.findOne({
        pageId,
        externalId: formId,
        selected: true,
      }).lean()
      if (form?.workspaceId)
        await registerEvent(form.workspaceId, provider, form.workspaceId + ':' + leadId, {
          pageId,
          formId,
          leadId,
        })
    }
    if (
      provider === 'whatsapp' &&
      event.object === 'whatsapp_business_account' &&
      change.field === 'messages'
    ) {
      const item = whatsappValue.safeParse(change.value)
      if (!item.success) return
      const phoneId = item.data.metadata.phone_number_id
      const integration = await Integration.findOne({ provider, phoneId }).lean()
      if (!integration?.workspaceId) return
      for (const message of item.data.messages ?? [])
        await registerEvent(integration.workspaceId, provider, phoneId + ':in:' + message.id, {
          phoneId,
          message,
        })
      for (const status of item.data.statuses ?? [])
        await registerEvent(
          integration.workspaceId,
          provider,
          phoneId + ':out:' + status.id + ':' + status.status,
          { phoneId, status },
        )
    }
  }
  if (provider === 'facebook') {
    for (let start = 0; start < changes.length; start += 5) {
      await Promise.all(changes.slice(start, start + 5).map(persistChange))
    }
  } else {
    for (const change of changes) await persistChange(change)
  }
  if (queued.length)
    await WebhookEvent.bulkWrite(
      queued.map(({ workspaceId, eventKey, payload, errorClass }) => ({
        updateOne: {
          filter: { provider: 'facebook', eventKey },
          update: {
            $setOnInsert: {
              status: errorClass ? 'failed' : 'pending',
              workspaceId,
              payload,
              errorClass,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    )
  if (queued.length) {
    const keys = queued.map((item) => item.eventKey)
    res.once('finish', () => {
      void WebhookEvent.find({
        provider: 'facebook',
        eventKey: { $in: keys },
        status: 'pending',
        $or: [{ attempts: null }, { attempts: 0 }],
      })
        .select('_id')
        .lean()
        .then((events) => dispatchMetaEvents(events.map((event) => String(event._id))))
        .catch(() => log.warn('Could not dispatch Meta webhooks immediately; queued for recovery'))
    })
  }
  res.sendStatus(200)
})
