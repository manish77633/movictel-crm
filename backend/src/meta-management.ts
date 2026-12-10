import { metaDeliveryRuntime } from './meta-dispatch.js'
import { randomUUID } from 'node:crypto'
import { rateLimit } from 'express-rate-limit'
import { Router, type Request } from 'express'
import { z } from 'zod'
import { canAccessCampaignTab } from './campaign-access.js'
import { transaction } from './database.js'
import {
  cancelMetaSelection,
  confirmMetaSelection,
  getMetaSelection,
  metaAccess,
  metaSettings,
  requireMeta,
  startMetaOAuth,
} from './facebook-oauth.js'
import { graph, setLeadgenSubscription } from './graph.js'
import {
  FacebookPage,
  Integration,
  MetaAdAccount,
  MetaAudit,
  Lead,
  MetaConnection,
  MetaDataset,
  MetaLeadForm,
  MetaOAuthState,
  MetaStageEventMapping,
  Workspace,
  MetaPage,
  SheetConnection,
  WebhookEvent,
} from './models.js'
import { authenticate, failure, manager, publish, workspaced } from './runtime.js'
import { id, line } from './validation.js'
import { metaDelivery } from './meta-intake.js'
import { enableMetaPageAutoImport } from './meta-forms.js'
import { registerEvent } from './webhooks.js'

export const metaManagement = Router()
metaManagement.use(
  [
    '/oauth/start',
    '/oauth/result',
    '/oauth/selections',
    '/connections',
    '/overview',
    '/audit',
    '/campaigns',
  ],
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
metaManagement.get('/oauth/selections/:selectionId', getMetaSelection)
metaManagement.post('/oauth/selections/:selectionId', confirmMetaSelection)
metaManagement.delete('/oauth/selections/:selectionId', cancelMetaSelection)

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

const overviewQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: id.optional(),
  workspaceId: id.optional(),
})

const safeHealth = z.enum(['valid', 'expiring', 'invalid'])

async function requireOverviewAdmin(req: Request) {
  if (!(await metaAccess(req.workspaceId, req.userId)).admin)
    return failure(403, 'CRM admin access required.')
}

metaManagement.get('/overview', async (req, res) => {
  await requireOverviewAdmin(req)
  const { limit, cursor, workspaceId } = overviewQuery.parse(req.query)
  const workspaces = await Workspace.find({
    ...(workspaceId ? { _id: workspaceId } : cursor ? { _id: { $gt: cursor } } : {}),
  })
    .select('name archivedAt')
    .sort('_id')
    .limit(limit + 1)
    .lean()
  const more = workspaces.length > limit
  if (more) workspaces.pop()
  const scope = { workspaceId: { $in: workspaces.map((row) => String(row._id)) } }
  const [connections, pages, forms, mappings, events, audit, delivery] = await Promise.all([
    MetaConnection.find(scope)
      .select('workspaceId clientId fbUserId status health')
      .limit(100)
      .lean(),
    MetaPage.find(scope)
      .select(
        'workspaceId connectionId pageId name webhookSubscribed lastWebhookAt lastLeadAt lastPollRecoveryAt',
      )
      .limit(100)
      .lean(),
    MetaLeadForm.find(scope)
      .select('workspaceId pageId formId name enabled campaignConnectionId')
      .limit(100)
      .lean(),
    MetaStageEventMapping.find(scope)
      .select('workspaceId stage eventName enabled')
      .limit(100)
      .lean(),
    WebhookEvent.find({ ...scope, provider: { $in: ['facebook', 'facebook-sync'] } })
      .select('workspaceId provider status errorClass createdAt')
      .sort('-createdAt')
      .limit(100)
      .lean(),
    MetaAudit.find({})
      .select('workspaceId connectionId actorId action target createdAt')
      .sort('-createdAt')
      .limit(100)
      .lean(),
    deliveryLatencies({ workspaceId }),
  ])
  res.json({
    delivery,
    workspaces,
    pages,
    forms,
    mappings,
    events,
    audit,
    connections: connections.map((row) => ({
      ...row,
      health: safeHealth.safeParse(row.health).data ?? 'unknown',
    })),
    nextCursor: !workspaceId && more ? String(workspaces.at(-1)!._id) : null,
  })
})

metaManagement.get('/audit', async (req, res) => {
  await requireOverviewAdmin(req)
  const { from, to, format, workspaceId } = z
    .object({
      from: z.iso.datetime().optional(),
      to: z.iso.datetime().optional(),
      format: z.enum(['json', 'csv']).default('json'),
      workspaceId: id.optional(),
    })
    .strict()
    .parse(req.query)
  if (from && to && from > to) return failure(400, 'Choose a valid audit date range.')
  const limit = format === 'csv' ? 1000 : 100
  const query = {
    ...(workspaceId && { workspaceId }),
    ...((from || to) && {
      createdAt: { ...(from && { $gte: new Date(from) }), ...(to && { $lte: new Date(to) }) },
    }),
  }
  const rows = await MetaAudit.find(query)
    .select('createdAt action actorId workspaceId connectionId target')
    .sort('-createdAt')
    .limit(limit + 1)
    .lean()
  const truncated = rows.length > limit
  if (truncated) rows.pop()
  if (format === 'json') return res.json({ rows, truncated })
  const csvField = (value: unknown) => {
    const text = value instanceof Date ? value.toISOString() : String(value ?? '')
    return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"'
  }
  const csv = rows.map((row) =>
    [row.createdAt, row.action, row.actorId, row.workspaceId, row.connectionId, row.target]
      .map(csvField)
      .join(','),
  )
  res
    .set('X-Export-Truncated', String(truncated))
    .attachment('meta-audit.csv')
    .type('text/csv')
    .send(['createdAt,action,actorId,workspaceId,connectionId,pageId', ...csv].join('\r\n'))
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
type DeliveryScope = { workspaceId?: string; metaConnectionId?: string }

async function recentDeliveryLatency(scope: DeliveryScope, source: 'webhook' | 'poller') {
  const rows = await Lead.find({
    ...(scope.workspaceId && { workspaceId: scope.workspaceId }),
    ...(scope.metaConnectionId && { metaConnectionId: scope.metaConnectionId }),
    metaIntakeSource: source,
    metaSavedAt: { $type: 'date' },
    metaCreatedAt: { $type: 'date' },
  })
    .select('metaCreatedAt metaSavedAt')
    .sort('-metaSavedAt')
    .limit(500)
    .lean()
  const durations = rows
    .flatMap((row) => {
      const elapsed = row.metaSavedAt!.getTime() - row.metaCreatedAt!.getTime()
      return elapsed >= 0 ? [elapsed] : []
    })
    .sort((a, b) => a - b)
  const percentile = (fraction: number) =>
    durations[Math.ceil(durations.length * fraction) - 1] ?? null
  return { count: durations.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) }
}

async function deliveryLatencies(scope: DeliveryScope) {
  const [webhook, poller] = await Promise.all([
    recentDeliveryLatency(scope, 'webhook'),
    recentDeliveryLatency(scope, 'poller'),
  ])
  return { ...webhook, poller }
}

metaManagement.get(root + '/delivery-health', async (req, res) => {
  const connection = await visibleMetaConnection(req)
  const metrics = await deliveryLatencies({
    workspaceId: connection.workspaceId,
    metaConnectionId: String(connection._id),
  })
  res.json({ ...metaDeliveryRuntime(), ...metrics })
})

metaManagement.get(root + '/pages', async (req, res) => {
  const row = await visibleMetaConnection(req)
  res.json(
    await MetaPage.find({ workspaceId: row.workspaceId, connectionId: String(row._id) })
      .select(
        'pageId name webhookSubscribed lastWebhookAt lastLeadAt lastPollRecoveryAt defaultCampaignId',
      )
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
      .select('pageId formId name enabled campaignConnectionId lastPolledAt providerInactive')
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
  const { pageId } = z.object({ pageId: id.optional() }).parse(req.body ?? {})
  const pages = await MetaPage.distinct('_id', {
    workspaceId,
    connectionId,
    ...(pageId && { _id: pageId }),
  })
  if (pageId && !pages.length) return failure(404, 'Page not found.')
  if (
    !(await MetaLeadForm.exists({
      workspaceId,
      pageId: { $in: pages.map(String) },
      enabled: true,
      providerInactive: { $ne: true },
      campaignConnectionId: { $type: 'string' },
    }))
  )
    return failure(400, 'Enable a lead form and assign it to a campaign.')
  await registerEvent(
    workspaceId,
    'facebook-sync',
    workspaceId + ':' + connectionId + ':' + Date.now(),
    { connectionId, ...(pageId && { pageId }) },
  )
  res.status(202).json({ queued: true })
})

metaManagement.post(root + '/backfill', async (req, res) => {
  const row = await visibleMetaConnection(req)
  if (!(await metaAccess(req.workspaceId, req.userId)).admin)
    return failure(403, 'CRM admin access required.')
  const { from, to } = z
    .object({ from: z.iso.datetime(), to: z.iso.datetime() })
    .strict()
    .parse(req.body)
  const start = Date.parse(from)
  const end = Date.parse(to)
  if (start >= end || end > Date.now() || end - start > 30 * 86400_000)
    return failure(400, 'Choose a past date range of up to 30 days.')
  const connectionId = String(row._id)
  await transaction(async (session) => {
    const scope = { workspaceId: row.workspaceId, connectionId }
    const pages = await MetaPage.find(scope).select('pageId').session(session).lean()
    const { workspaceId } = scope
    await WebhookEvent.create(
      [
        {
          workspaceId,
          provider: 'facebook-sync',
          eventKey: randomUUID(),
          status: 'pending',
          payload: { connectionId, range: { from, to } },
        },
      ],
      { session },
    )
    await MetaAudit.create(
      (pages.length ? pages.map((page) => page.pageId) : [undefined]).map((target) => ({
        ...scope,
        actorId: req.userId,
        action: 'connection.backfill',
        target,
      })),
      { session },
    )
  })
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
  await setLeadgenSubscription(page.pageId, token, enabled)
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

metaManagement.post(root + '/pages/:pageId/auto-import', async (req, res) => {
  const row = await visibleMetaConnection(req)
  const workspaceId = row.workspaceId
  const defaultCampaignId = await transaction(async (session) => {
    const page = await MetaPage.findOne({
      workspaceId,
      connectionId: String(row._id),
      _id: id.parse(req.params.pageId),
    }).session(session)
    if (!page) return failure(404, 'Page not found.')
    if (!page.webhookSubscribed) return failure(409, 'Enable the Page webhook first.')
    return page.defaultCampaignId ?? enableMetaPageAutoImport(page, session)
  })
  publish(workspaceId)
  res.json({ defaultCampaignId })
})

const formChange = z
  .object({
    enabled: z.boolean().optional(),
    campaignConnectionId: id.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0)
metaManagement.delete(root + '/pages/:pageId', async (req, res) => {
  const row = await visibleMetaConnection(req)
  const _id = id.parse(req.params.pageId)
  const scope = { workspaceId: row.workspaceId, connectionId: String(row._id) }
  await withMetaLease(scope.workspaceId, scope.connectionId, async () => {
    const page = await MetaPage.findOne({ ...scope, _id }).select('+encryptedPageToken')
    if (!page) return failure(404, 'Page not found.')
    if (page.webhookSubscribed) await subscribeMetaPage(page, false)
    await transaction(async (session) => {
      await MetaLeadForm.deleteMany({ workspaceId: scope.workspaceId, pageId: _id }, { session })
      await MetaPage.deleteOne({ ...scope, _id }, { session })
      await MetaAudit.create(
        [{ ...scope, actorId: req.userId, action: 'page.remove', target: page.pageId }],
        { session },
      )
    })
  })
  publish(scope.workspaceId)
  res.sendStatus(204)
})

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

export async function disconnectMeta(workspaceId: string, connectionId: string, actorId: string) {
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
        (pages.length ? pages.map((page) => page.pageId) : [undefined]).map((target) => ({
          ...scope,
          actorId,
          action: 'connection.disconnect',
          target,
        })),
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
