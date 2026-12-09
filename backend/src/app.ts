import { metaDeliveryRuntime } from './meta-dispatch.js'
import { GraphError } from './graph.js'
import express from 'express'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import { rateLimit } from 'express-rate-limit'
import { ZodError } from 'zod'
import { databaseHealthy } from './database.js'
import { log } from './logging.js'
import { auth, workspaces } from './auth.js'
import { crm } from './crm.js'
import { conversations, rules } from './messaging.js'
import { webhooks } from './webhooks.js'
import { integrations } from './integrations.js'
import { authenticate, failure, manager, workspaced } from './runtime.js'
import { isSheetAdmin, sheetCampaigns, sheetSources } from './sheet-sources.js'
import { Member, User, Workspace } from './models.js'
import { id } from './validation.js'
import { allowsFrontendOrigin, env, production } from './config.js'
import { support } from './support.js'
import { metaConfig } from './meta-config.js'
import { metaCompliance } from './meta-compliance.js'
import { legacyFacebookCallback, metaAccess, metaCallback, requireMeta } from './facebook-oauth.js'
import { conversionManagement } from './meta-conversion-routes.js'
import { metaManagement } from './meta-management.js'

export { log } from './logging.js'
export const app = express()
app.disable('x-powered-by')
const proxyTrust = env.TRUST_PROXY?.trim()
if (proxyTrust && proxyTrust !== '0')
  app.set('trust proxy', /^\d+$/.test(proxyTrust) ? Number(proxyTrust) : proxyTrust)
app.use(
  helmet(),
  rateLimit({
    windowMs: 60_000,
    limit: 300,
    skip: (req) => req.method === 'POST' && /^\/api\/v1\/webhooks\/facebook\/?$/i.test(req.path),
  }),
)
app.get('/api/v1/health', async (_req, res) => {
  const ready = await databaseHealthy()
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'unavailable',
    meta: { configured: metaConfig.configured },
  })
})
app.post(
  '/api/v1/webhooks/facebook',
  rateLimit({
    windowMs: 60_000,
    limit: 3000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  }),
)
const rawWebhook = express.raw({ type: 'application/json', limit: '512kb', inflate: false })
app.use('/api/v1/webhooks', (req, res, next) => {
  if (/^\/facebook\/?$/i.test(req.path)) {
    if (production || metaConfig.configured)
      return requireMeta(req, res, () => rawWebhook(req, res, () => webhooks(req, res, next)))
    return rawWebhook(req, res, () => webhooks(req, res, next))
  }
  // TODO(Phase 5): Remove the development-only legacy WhatsApp webhook routes.
  if (!production) return rawWebhook(req, res, () => webhooks(req, res, next))
  next()
})
app.use('/api/v1/meta', metaCompliance)
app.use(express.json({ limit: '64kb' }), cookieParser())
app.use((req, res, next) => {
  const origin = req.header('origin')
  if (
    !['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
    (!allowsFrontendOrigin(origin) || req.header('sec-fetch-site') === 'cross-site')
  ) {
    res.status(403).json({ error: 'Request origin is not allowed.' })
    return
  }
  if (req.path.startsWith('/api/v1')) res.set('Cache-Control', 'no-store')
  next()
})
app.get('/api/v1/health/meta', authenticate, workspaced, async (req, res) => {
  if (!(await metaAccess(req.workspaceId, req.userId)).admin)
    return failure(403, 'CRM admin access required.')
  const ready = await databaseHealthy()
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ok' : 'unavailable',
    ...metaDeliveryRuntime(),
    autoSync: metaConfig.configured && metaConfig.settings.META_AUTO_SYNC,
    pollIntervalSeconds: metaConfig.configured
      ? (metaConfig.settings.META_POLL_INTERVAL_SECONDS ?? null)
      : null,
    defaultPollSeconds: { unhealthy: 120, healthy: 600 },
  })
})
app.use('/api/v1/auth', auth)
app.use('/api/v1/workspaces', workspaces)
const clientPreview = express.Router({ mergeParams: true })
clientPreview.use(async (req, res, next) => {
  manager(req)
  if (!(await isSheetAdmin(req.userId)))
    return failure(403, 'Only a CRM admin can open a client dashboard.')
  const member = await Member.findOne({
    _id: id.parse(req.params.memberId),
    workspaceId: req.workspaceId,
    role: 'client',
    clientTeamOwnerId: null,
  }).lean()
  const user = member?.userId
    ? await User.findOne({ _id: member.userId, verified: true }).select('name email').lean()
    : null
  if (!member || !user) return failure(404, 'Client access is unavailable in this workspace.')

  const read = req.method === 'GET' || req.method === 'HEAD'
  if (read) {
    const allowed =
      /^\/(workspaces|campaign-sheets|team|followups|notifications|leads)$/.test(req.path) ||
      /^\/dashboard\/(overview|analytics|activities)$/.test(req.path) ||
      /^\/leads\/[a-f0-9]{24}$/.test(req.path)
    if (!allowed) return failure(404, 'Endpoint not found.')
  } else {
    const allowed =
      (req.method === 'PATCH' &&
        (/^\/leads\/[a-f0-9]{24}(?:\/status)?$/.test(req.path) ||
          /^\/followups\/[a-f0-9]{24}$/.test(req.path))) ||
      (req.method === 'POST' &&
        (req.path === '/followups' || /^\/leads\/[a-f0-9]{24}\/notes$/.test(req.path)))
    if (req.header('x-client-preview-edit') !== '1' || !allowed)
      return failure(403, 'This action is unavailable in the client dashboard.')
    req.clientPreviewEdit = true
  }

  req.role = 'client'
  req.clientTeamOwnerId = String(member._id)
  req.campaignSheetIds = member.campaignSheetIds
  req.campaignTabs = member.campaignTabs
  if (read) req.userId = String(user._id)
  res.locals.clientPreviewUser = user
  next()
})
clientPreview.get('/workspaces', async (req, res) => {
  const workspace = await Workspace.findOne({ _id: req.workspaceId, archivedAt: null })
    .select('name timezone')
    .lean()
  if (!workspace) return failure(404, 'Workspace is unavailable.')
  res.json({
    user: res.locals.clientPreviewUser,
    canAdministerSheets: false,
    rows: [
      { ...workspace, role: 'client', campaignRestricted: Array.isArray(req.campaignSheetIds) },
    ],
  })
})
clientPreview.use('/campaign-sheets', sheetCampaigns)
clientPreview.use(crm)
clientPreview.use((_req, res) => res.status(404).json({ error: 'Endpoint not found.' }))
app.use('/api/v1/client-preview/:memberId', authenticate, workspaced, clientPreview)
app.use('/api/v1/integrations/google-sheets', authenticate, workspaced, sheetSources)
app.use('/api/v1/campaign-sheets', authenticate, workspaced, sheetCampaigns)
app.use('/api/v1/support', authenticate, workspaced, support)
app.get('/api/v1/integrations/meta/status', authenticate, workspaced, (req, res) => {
  manager(req)
  if (!metaConfig.configured) {
    res.status(503).json({ configured: false, error: 'Meta Lead Ads is not configured.' })
    return
  }
  res.json({ configured: true })
})
app.use('/api/v1/meta', metaCallback)
// TODO(Phase 5): Remove the legacy Meta callback, integration, WhatsApp and automation routes.
if (!production) {
  app.use('/api/v1/meta', legacyFacebookCallback)
  app.use('/api/v1/integrations', authenticate, workspaced, integrations)
  app.use('/api/v1/conversations', authenticate, workspaced, conversations)
  app.use('/api/v1', authenticate, workspaced, rules)
}
app.use('/api/v1/meta', conversionManagement, metaManagement)
app.use('/api/v1', authenticate, workspaced, crm)
app.use((_req, res) => {
  res.status(404).json({ error: 'Endpoint not found.' })
})
const handle: express.ErrorRequestHandler = (error, req, res, _next) => {
  if (res.headersSent) return _next(error)
  if (error instanceof GraphError) {
    const messages = {
      not_found: 'Meta has not made this lead available yet.',
      token_expired: 'Meta access expired. Reconnect and try again.',
      permission_missing: 'Meta permission is missing. Review access and reconnect.',
      rate_limited: 'Meta is limiting requests. Try again shortly.',
      transient: 'Meta is temporarily unavailable. Try again shortly.',
      provider_error: 'Meta did not return a valid response.',
    }
    res.status(502).json({ error: messages[error.kind], code: error.kind })
    return
  }
  if (error instanceof ZodError) {
    res.status(400).json({
      error: 'Check ' + (error.issues[0]?.path.join('.') || 'the fields') + ' and try again.',
    })
    return
  }
  if (error.code === 11000) {
    res.status(409).json({ error: 'This record already exists or the connected asset is in use.' })
    return
  }
  const status =
    Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
      ? error.status
      : 500
  if (status >= 500)
    log.error({ status, method: req.method, errorType: error.name }, 'Request failed')
  res.status(status).json({
    error:
      status === 500
        ? 'The server could not complete the request.'
        : error.type === 'entity.parse.failed'
          ? 'Invalid JSON.'
          : error.message,
  })
}
app.use(handle)
