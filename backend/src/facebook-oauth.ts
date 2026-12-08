import { createHmac } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { env, required } from './config.js'
import { transaction } from './database.js'
import { graph, graphList, tokenResult, GraphError } from './graph.js'
import { metaConfig } from './meta-config.js'
import {
  FacebookForm,
  FacebookPage,
  Integration,
  Member,
  MetaAdAccount,
  MetaAudit,
  MetaConnection,
  MetaLeadForm,
  MetaOAuthState,
  MetaPage,
  User,
  Workspace,
} from './models.js'
import { readAccess, failure, publish } from './runtime.js'
import { isSheetAdmin } from './sheet-sources.js'
import { sessionCookieName, sessionSlotHeader, validSessionSlot } from './session-slot.js'
import { equal, randomToken } from './security.js'
import { id, providerId } from './validation.js'

export const facebookConnect = Router()
export const metaCallback = Router()
export const legacyFacebookCallback = Router()
const callbackLimit = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many Meta authorization callbacks. Try again shortly.' },
})

class MetaPageInUse extends Error {}
export const facebookReady = () => metaConfig.configured
export const requiredScopes = [
  'ads_read',
  'leads_retrieval',
  'pages_manage_metadata',
  'pages_read_engagement',
  'pages_show_list',
]
const lifetime = 10 * 60_000

export function metaSettings() {
  if (!metaConfig.configured) return failure(503, 'Meta Lead Ads is not configured.')
  return metaConfig
}

export function requireMeta(_req: Request, res: Response, next: () => void) {
  if (!metaConfig.configured) {
    res.status(503).json({ configured: false, error: 'Meta Lead Ads is not configured.' })
    return
  }
  next()
}

export async function metaAccess(workspaceId: string, userId: string, target?: string | null) {
  const member = await Member.findOne({ workspaceId, userId }).lean()
  if (member && ['owner', 'admin'].includes(member.role ?? '') && (await isSheetAdmin(userId))) {
    if (
      target &&
      !(await Member.exists({ _id: target, workspaceId, role: 'client', clientTeamOwnerId: null }))
    )
      return failure(404, 'Client not found.')
    return { clientId: target ?? null, admin: true, access: {} }
  }
  if (member?.role === 'owner' && !target) return { clientId: null, admin: false, access: {} }
  if (
    member?.role === 'client' &&
    !member.clientTeamOwnerId &&
    (!target || target === String(member._id))
  )
    return { clientId: String(member._id), admin: false, access: member }
  return failure(403, 'Workspace management access denied.')
}

const stateSchema = z.object({
  nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  userId: id,
  workspaceId: id,
  clientId: id.nullable(),
  slot: z.string().refine(validSessionSlot).optional(),
  expiresAt: z.number().int(),
  legacy: z.boolean(),
})
type State = z.infer<typeof stateSchema>

function sign(payload: string) {
  return createHmac('sha256', required('ACCESS_SECRET'))
    .update('meta-oauth:' + payload)
    .digest('base64url')
}

export function encodeMetaState(state: State) {
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url')
  return payload + '.' + sign(payload)
}

export function decodeMetaState(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return
  const [payload, signature, ...extra] = value.split('.')
  if (!signature || extra.length || !equal(sign(payload), signature)) return
  try {
    const parsed = stateSchema.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString()))
    if (parsed.success && parsed.data.expiresAt > Date.now()) return parsed.data
  } catch {
    return
  }
}

function redirectUri(legacy: boolean) {
  return legacy
    ? required('PUBLIC_API_ORIGIN') + '/api/v1/meta/facebook/callback'
    : metaSettings().settings.META_OAUTH_REDIRECT_URI
}

export async function startMetaOAuth(req: Request, res: Response, legacy = false) {
  const { settings } = metaSettings()
  const target = id.optional().parse(req.query.clientId)
  const { clientId } = await metaAccess(req.workspaceId, req.userId, target)
  const state = {
    nonce: randomToken(),
    userId: req.userId,
    workspaceId: req.workspaceId,
    clientId,
    slot: req.header(sessionSlotHeader),
    expiresAt: Date.now() + lifetime,
    legacy,
  }
  await MetaOAuthState.create({
    nonce: state.nonce,
    userId: state.userId,
    workspaceId: state.workspaceId,
    clientId,
    expiresAt: new Date(state.expiresAt),
  })
  const url = new URL('https://www.facebook.com/' + settings.META_GRAPH_VERSION + '/dialog/oauth')
  url.search = new URLSearchParams({
    client_id: settings.META_APP_ID,
    redirect_uri: redirectUri(legacy),
    response_type: 'code',
    state: encodeMetaState(state),
    ...(env.META_FACEBOOK_CONFIG_ID
      ? { config_id: env.META_FACEBOOK_CONFIG_ID }
      : { scope: requiredScopes.join(',') }),
  }).toString()
  res.json({ url: url.href })
}

facebookConnect.post('/connect', requireMeta, (req, res) => startMetaOAuth(req, res, true))

const asset = z.object({ id: providerId, name: z.string().max(512).optional() })
const pageAsset = asset.extend({ access_token: z.string().min(1) })
const permission = z.object({ permission: z.string(), status: z.string() })

async function completeOAuth(state: State, code: string) {
  const { settings, tokenCipher } = metaSettings()
  const app = { client_id: settings.META_APP_ID, client_secret: settings.META_APP_SECRET }
  const initial = tokenResult.parse(
    await graph('oauth/access_token', undefined, {
      ...app,
      code,
      redirect_uri: redirectUri(state.legacy),
    }),
  )
  const token = tokenResult.parse(
    await graph('oauth/access_token', undefined, {
      ...app,
      grant_type: 'fb_exchange_token',
      fb_exchange_token: initial.access_token,
    }),
  )
  const userToken = token.access_token
  const permissions = z
    .array(permission)
    .parse(await graphList('me/permissions', userToken, 'permission,status'))
  const scopes = permissions
    .filter((item) => item.status === 'granted')
    .map((item) => item.permission)
  const missingScopes = requiredScopes.filter((scope) => !scopes.includes(scope))
  if (missingScopes.length) {
    await MetaOAuthState.updateOne(
      { nonce: state.nonce },
      { missingScopes, expiresAt: new Date(Date.now() + lifetime) },
    )
    return 'missing_scopes'
  }
  const [user, pages, accounts] = await Promise.all([
    graph('me', userToken, { fields: 'id' }).then((value) =>
      z.object({ id: providerId }).parse(value),
    ),
    graphList('me/accounts', userToken, 'id,name,access_token').then((value) =>
      z.array(pageAsset).parse(value),
    ),
    graphList('me/adaccounts', userToken, 'id,account_id,name').then((value) =>
      z
        .array(
          asset.extend({ id: z.string().regex(/^act_\d+$/), account_id: providerId.optional() }),
        )
        .parse(value),
    ),
  ])
  const assets: (z.infer<typeof pageAsset> & { forms: z.infer<typeof asset>[] })[] = []
  for (const page of pages) {
    const forms = z
      .array(asset)
      .parse(await graphList(page.id + '/leadgen_forms', page.access_token, 'id,name'))
    assets.push({ ...page, forms })
  }
  const scope = { workspaceId: state.workspaceId }
  await metaAccess(state.workspaceId, state.userId, state.clientId)
  await transaction(async (session) => {
    if (!(await Workspace.exists({ _id: state.workspaceId, archivedAt: null }).session(session)))
      return failure(403, 'Workspace access denied.')
    const identity = { ...scope, clientId: state.clientId, fbUserId: user.id }
    const previous = await MetaConnection.findOne(identity).session(session)
    if (previous?.leaseUntil && previous.leaseUntil > new Date())
      return failure(409, 'Connection is busy. Try again.')
    const connection = await MetaConnection.findOneAndUpdate(
      identity,
      {
        $set: {
          encryptedUserToken: tokenCipher.encrypt(userToken),
          authorizedAt: new Date(),
          tokenExpiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null,
          scopes,
          status: 'active',
          health: 'valid',
          nextHealthCheckAt: new Date(),
        },
        $unset: { pageTokenInvalidAt: 1 },
        $setOnInsert: { createdBy: state.userId },
      },
      { new: true, upsert: true, session },
    )
    const connectionId = String(connection!._id)
    await MetaAudit.create(
      [
        {
          ...scope,
          connectionId,
          actorId: state.userId,
          action: previous ? 'connection.reconnect' : 'connection.connect',
        },
      ],
      { session },
    )
    const pageScope = { ...scope, connectionId }
    const stale = { ...pageScope, pageId: { $nin: pages.map((page) => page.id) } }
    if (await MetaPage.exists({ ...stale, webhookSubscribed: true }).session(session))
      return failure(409, 'Disable unavailable Pages before reconnecting.')
    const staleIds = (await MetaPage.distinct('_id', stale).session(session)).map(String)
    await MetaLeadForm.deleteMany({ ...scope, pageId: { $in: staleIds } }, { session })
    await MetaPage.deleteMany(stale, { session })
    for (const page of assets) {
      if (
        await MetaPage.exists({
          pageId: { $in: [page.id] },
          connectionId: { $ne: connectionId },
        }).session(session)
      )
        throw new MetaPageInUse()
      if (
        await FacebookForm.exists({
          workspaceId: { $ne: scope.workspaceId },
          pageId: page.id,
          selected: true,
        }).session(session)
      )
        throw new MetaPageInUse()
      const legacySelected = state.clientId
        ? []
        : await FacebookForm.distinct('externalId', {
            ...scope,
            pageId: page.id,
            selected: true,
          }).session(session)
      if (
        state.clientId &&
        (await FacebookForm.exists({ ...scope, pageId: page.id, selected: true }).session(session))
      )
        throw new MetaPageInUse()
      const stored = await MetaPage.findOneAndUpdate(
        { ...pageScope, pageId: page.id },
        {
          name: page.name,
          encryptedPageToken: tokenCipher.encrypt(page.access_token),
          ...(legacySelected.length && { webhookSubscribed: true }),
        },
        { new: true, upsert: true, session },
      )
      const formScope = { ...scope, pageId: String(stored!._id) }
      for (const form of page.forms)
        await MetaLeadForm.updateOne(
          { ...formScope, formId: form.id },
          {
            name: form.name,
            ...(legacySelected.includes(form.id) && { enabled: true }),
          },
          { upsert: true, session },
        )
      await MetaLeadForm.deleteMany(
        { ...formScope, formId: { $nin: page.forms.map((form) => form.id) } },
        { session },
      )
      if (!state.clientId) {
        await FacebookForm.updateMany(
          { ...scope, pageId: page.id },
          { selected: false },
          { session },
        )
        await FacebookPage.deleteMany({ ...scope, externalId: page.id }, { session })
      }
    }
    await MetaAdAccount.deleteMany(
      { ...pageScope, adAccountId: { $nin: accounts.map((account) => account.id) } },
      { session },
    )
    if (!state.clientId)
      await Integration.updateOne(
        { ...scope, provider: 'facebook' },
        {
          label: 'Facebook Lead Ads',
          expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null,
        },
        { upsert: true, session },
      )
    for (const account of accounts)
      await MetaAdAccount.updateOne(
        { ...pageScope, adAccountId: account.id },
        { name: account.name },
        { upsert: true, session },
      )
  })
  publish(state.workspaceId)
  return 'connected'
}

async function callback(req: Request, res: Response, legacy: boolean) {
  const redirect = new URL(metaSettings().settings.META_FRONTEND_REDIRECT_URL)
  const finish = (status: string) => {
    redirect.search = new URLSearchParams({ status }).toString()
    res.redirect(redirect.href)
  }
  const state = decodeMetaState(req.query.state)
  if (!state || state.legacy !== legacy) return finish('invalid_state')
  try {
    const userId = await readAccess(req.cookies[sessionCookieName('access', state.slot)])
    if (
      userId !== state.userId ||
      !(await User.exists({ _id: userId, verified: true })) ||
      !(await Workspace.exists({ _id: state.workspaceId, archivedAt: null }))
    )
      return finish('invalid_state')
    await metaAccess(state.workspaceId, userId, state.clientId)
    const used = await MetaOAuthState.findOneAndUpdate(
      {
        nonce: state.nonce,
        workspaceId: state.workspaceId,
        clientId: state.clientId,
        userId,
        usedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { usedAt: new Date() },
    )
    if (!used) return finish('invalid_state')
    if (req.query.error) return finish('denied')
    const code = z.string().min(1).max(4000).safeParse(req.query.code)
    if (!code.success) return finish('invalid_code')
    return finish(await completeOAuth(state, code.data))
  } catch (error) {
    if (error instanceof MetaPageInUse) return finish('page_in_use')
    return finish(error instanceof GraphError ? error.kind : 'connection_failed')
  }
}

metaCallback.get('/oauth/callback', requireMeta, callbackLimit, (req, res) =>
  callback(req, res, false),
)
legacyFacebookCallback.get('/facebook/callback', requireMeta, callbackLimit, (req, res) =>
  callback(req, res, true),
)
