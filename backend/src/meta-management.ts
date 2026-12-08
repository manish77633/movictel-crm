import { rateLimit } from 'express-rate-limit'
import { Router, type Request } from 'express'
import { z } from 'zod'
import { canAccessCampaignTab } from './campaign-access.js'
import { transaction } from './database.js'
import { metaAccess, metaSettings, requireMeta, startMetaOAuth } from './facebook-oauth.js'
import { graph } from './graph.js'
import {
  FacebookPage,
  Integration,
  MetaAdAccount,
  MetaAudit,
  MetaConnection,
  MetaDataset,
  MetaLeadForm,
  MetaOAuthState,
  MetaPage,
  SheetConnection,
  WebhookEvent,
} from './models.js'
import { authenticate, failure, manager, publish, workspaced } from './runtime.js'
import { id, line } from './validation.js'
import { metaDelivery } from './meta-intake.js'
import { registerEvent } from './webhooks.js'

export const metaManagement = Router()
metaManagement.use(
  ['/oauth/start', '/oauth/result', '/connections', '/campaigns'],
  requireMeta,
  authenticate,
  workspaced,
)
metaManagement.post('/campaigns', async (req, res) => {
  manager(req)
  const { campaignName } = z.object({ campaignName: line }).parse(req.body)
  const campaign = await SheetConnection.create({
    workspaceId: req.workspaceId,
    campaignName,
    kind: 'meta',
  })
  publish(req.workspaceId)
  res.status(201).json({ _id: campaign.id, campaignName, kind: 'meta' })
})
metaManagement.get(
  '/oauth/start',
  rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false }),
  (req, res) => startMetaOAuth(req, res),
)
metaManagement.get('/oauth/result', async (req, res) => {
  const access = await metaAccess(
    req.workspaceId,
    req.userId,
    id.optional().parse(req.query.clientId),
  )
  const result = await MetaOAuthState.findOne({
    workspaceId: req.workspaceId,
    userId: req.userId,
    clientId: access.clientId,
    usedAt: { $ne: null },
    expiresAt: { $gt: new Date() },
  })
    .sort('-usedAt')
    .select('missingScopes')
    .lean()
  res.json({ missingScopes: result?.missingScopes ?? [] })
})

metaManagement.get('/connections', async (req, res) => {
  const clientId = id.optional().parse(req.query.clientId)
  const access = await metaAccess(req.workspaceId, req.userId, clientId)
  const rows = await MetaConnection.find({
    workspaceId: req.workspaceId,
    ...((!access.admin || clientId) && { clientId: access.clientId }),
  })
    .select('clientId fbUserId tokenExpiresAt status health scopes createdAt')
    .sort('-createdAt')
    .lean()
  res.json(rows)
})

export async function visibleMetaConnection(req: Request) {
  const connectionId = id.parse(req.params.connectionId)
  const access = await metaAccess(req.workspaceId, req.userId)
  const row = await MetaConnection.findOne({
    workspaceId: req.workspaceId,
    _id: connectionId,
    ...(!access.admin && { clientId: access.clientId }),
  }).lean()
  return row ?? failure(404, 'Connection not found.')
}

export async function withMetaLease<T>(
  workspaceId: string,
  connectionId: string,
  work: () => Promise<T>,
) {
  const now = new Date()
  const leaseUntil = new Date(now.getTime() + 10 * 60_000)
  const scope = { workspaceId, _id: connectionId }
  const row = await MetaConnection.findOneAndUpdate(
    {
      ...scope,
      $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }],
    },
    { leaseUntil },
  )
  if (!row) return failure(409, 'Connection is busy. Try again.')
  try {
    return await work()
  } finally {
    await MetaConnection.updateOne({ ...scope, leaseUntil }, { $unset: { leaseUntil: 1 } })
  }
}

const root = '/connections/:connectionId'
metaManagement.get(root + '/pages', async (req, res) => {
  const row = await visibleMetaConnection(req)
  res.json(
    await MetaPage.find({ workspaceId: row.workspaceId, connectionId: String(row._id) })
      .select('pageId name webhookSubscribed lastWebhookAt')
      .sort('name')
      .lean(),
  )
})
metaManagement.get(root + '/forms', async (req, res) => {
  const row = await visibleMetaConnection(req)
  const pages = await MetaPage.distinct('_id', {
    workspaceId: row.workspaceId,
    connectionId: String(row._id),
  })
  res.json(
    await MetaLeadForm.find({ workspaceId: row.workspaceId, pageId: { $in: pages.map(String) } })
      .select('pageId formId name enabled campaignConnectionId lastPolledAt')
      .sort('name')
      .lean(),
  )
})
metaManagement.get(root + '/ad-accounts', async (req, res) => {
  const row = await visibleMetaConnection(req)
  res.json(
    await MetaAdAccount.find({ workspaceId: row.workspaceId, connectionId: String(row._id) })
      .select('adAccountId name')
      .sort('name')
      .lean(),
  )
})

metaManagement.post(root + '/sync', async (req, res) => {
  const row = await visibleMetaConnection(req)
  const connectionId = String(row._id)
  const { workspaceId } = row
  const pages = await MetaPage.distinct('_id', { workspaceId, connectionId })
  if (
    !(await MetaLeadForm.exists({
      workspaceId,
      pageId: { $in: pages.map(String) },
      enabled: true,
      campaignConnectionId: { $type: 'string' },
    }))
  )
    return failure(400, 'Enable a lead form and assign it to a campaign.')
  await registerEvent(
    workspaceId,
    'facebook-sync',
    workspaceId + ':' + connectionId + ':' + Date.now(),
    { connectionId },
  )
  res.status(202).json({ queued: true })
})

async function failedDeliveries(req: Request) {
  const row = await visibleMetaConnection(req)
  const pageIds = await MetaPage.distinct('_id', {
    workspaceId: row.workspaceId,
    connectionId: String(row._id),
  })
  return {
    workspaceId: row.workspaceId,
    provider: 'facebook',
    status: 'failed',
    'payload.metaPageId': { $in: pageIds.map(String) },
  }
}

metaManagement.get(root + '/failures', async (req, res) => {
  const failures = await WebhookEvent.find(await failedDeliveries(req))
    .select('payload attempts errorClass updatedAt')
    .sort('-updatedAt')
    .limit(100)
    .lean()
  res.json(
    failures.flatMap((row) => {
      const delivery = metaDelivery.safeParse(row.payload)
      return delivery.success
        ? [
            {
              _id: row._id,
              leadgenId: delivery.data.leadId,
              formId: delivery.data.formId,
              errorClass: row.errorClass,
              attempts: row.attempts,
              updatedAt: row.updatedAt,
            },
          ]
        : []
    }),
  )
})

metaManagement.post(root + '/failures/:eventId/retry', async (req, res) => {
  const _id = id.parse(req.params.eventId)
  const changed = await WebhookEvent.updateOne(
    { ...(await failedDeliveries(req)), _id },
    {
      $set: { status: 'pending', nextAttemptAt: new Date(), attempts: 0 },
      $inc: { retryGeneration: 1 },
      $unset: { leaseUntil: 1, errorClass: 1 },
    },
  )
  if (!changed.matchedCount) return failure(404, 'Failed delivery not found.')
  res.status(202).json({ queued: true })
})

export async function subscribeMetaPage(
  page: { pageId?: string; encryptedPageToken?: string },
  enabled: boolean,
) {
  if (!page.pageId || !page.encryptedPageToken) return failure(409, 'Reconnect the Page first.')
  const token = metaSettings().tokenCipher.decrypt(page.encryptedPageToken)
  const result = await graph(
    page.pageId + '/subscribed_apps',
    token,
    {},
    enabled ? { subscribed_fields: 'leadgen' } : undefined,
    enabled ? 'POST' : 'DELETE',
  )
  if (!z.object({ success: z.literal(true) }).safeParse(result).success)
    return failure(502, 'Meta did not confirm the Page subscription change.')
}

metaManagement.patch(root + '/pages/:pageId', async (req, res) => {
  const row = await visibleMetaConnection(req)
  const _id = id.parse(req.params.pageId)
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body)
  const scope = { workspaceId: row.workspaceId, connectionId: String(row._id) }
  await withMetaLease(scope.workspaceId, scope.connectionId, async () => {
    const page = await MetaPage.findOne({ ...scope, _id }).select('+encryptedPageToken')
    if (!page) return failure(404, 'Page not found.')
    if (Boolean(page.webhookSubscribed) !== enabled) {
      await subscribeMetaPage(page, enabled)
      await MetaPage.updateOne({ ...scope, _id }, { webhookSubscribed: enabled })
    }
  })
  res.json({ enabled })
})

const formChange = z
  .object({
    enabled: z.boolean().optional(),
    campaignConnectionId: id.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0)
metaManagement.patch(root + '/forms/:formId', async (req, res) => {
  const row = await visibleMetaConnection(req)
  const formId = id.parse(req.params.formId)
  const changes = formChange.parse(req.body)
  const { access } = await metaAccess(row.workspaceId, req.userId)
  await transaction(async (session) => {
    const workspaceId = row.workspaceId
    const current = await MetaConnection.findOne({ workspaceId, _id: row._id }).session(session)
    if (!current) return failure(404, 'Connection not found.')
    if (current.leaseUntil && current.leaseUntil > new Date())
      return failure(409, 'Connection is busy. Try again.')
    const form = await MetaLeadForm.findOne({ workspaceId, _id: formId }).session(session)
    if (
      !form ||
      !(await MetaPage.exists({
        workspaceId,
        _id: form.pageId,
        connectionId: String(row._id),
      }).session(session))
    )
      return failure(404, 'Form not found.')
    if (changes.campaignConnectionId) {
      if (
        !canAccessCampaignTab(access, changes.campaignConnectionId) ||
        !(await SheetConnection.exists({ workspaceId, _id: changes.campaignConnectionId }).session(
          session,
        ))
      )
        return failure(404, 'Campaign not found.')
    }
    await MetaLeadForm.updateOne({ workspaceId, _id: formId }, changes, { session })
    await MetaAudit.create(
      [
        {
          workspaceId,
          connectionId: String(row._id),
          actorId: req.userId,
          action: 'form.update',
          target: formId,
        },
      ],
      { session },
    )
  })
  res.json({ ok: true })
})

export async function disconnectMeta(workspaceId: string, connectionId: string, actorId?: string) {
  return withMetaLease(workspaceId, connectionId, async () => {
    const scope = { workspaceId, connectionId }
    const row = await MetaConnection.findOne({ workspaceId, _id: connectionId }).select(
      '+encryptedUserToken',
    )
    const pages = await MetaPage.find(scope).select('+encryptedPageToken')
    let cleanupPending = false
    for (const page of pages.filter((item) => item.webhookSubscribed)) {
      try {
        await subscribeMetaPage(page, false)
      } catch {
        cleanupPending = true
      }
    }
    // Revoking app permissions can invalidate other connections made by the same Facebook user.
    if (
      row?.encryptedUserToken &&
      !(await MetaConnection.exists({
        _id: { $ne: connectionId },
        fbUserId: row.fbUserId,
      }))
    ) {
      try {
        const result = await graph(
          'me/permissions',
          metaSettings().tokenCipher.decrypt(row.encryptedUserToken),
          {},
          undefined,
          'DELETE',
        )
        if (!z.object({ success: z.literal(true) }).safeParse(result).success) cleanupPending = true
      } catch {
        cleanupPending = true
      }
    }
    await transaction(async (session) => {
      await MetaAudit.create(
        [{ workspaceId, connectionId, actorId, action: 'connection.disconnect' }],
        { session },
      )
      await MetaLeadForm.deleteMany(
        { workspaceId, pageId: { $in: pages.map((page) => String(page._id)) } },
        { session },
      )
      await MetaPage.deleteMany(scope, { session })
      await MetaAdAccount.deleteMany(scope, { session })
      await MetaDataset.deleteMany(scope, { session })
      await MetaConnection.deleteOne({ workspaceId, _id: connectionId }, { session })
      if (
        !row?.clientId &&
        !(await MetaConnection.exists({ workspaceId, clientId: null }).session(session)) &&
        !(await FacebookPage.exists({ workspaceId }).session(session))
      )
        await Integration.deleteOne({ workspaceId, provider: 'facebook' }, { session })
    })
    publish(workspaceId)
    return cleanupPending
  })
}

metaManagement.delete(root, async (req, res) => {
  const row = await visibleMetaConnection(req)
  const cleanupPending = await disconnectMeta(row.workspaceId, String(row._id), req.userId)
  res.json({ ok: true, cleanupPending })
})
