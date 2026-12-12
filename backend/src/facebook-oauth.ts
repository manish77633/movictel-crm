import { createHmac } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { env, required } from './config.js'
import { transaction } from './database.js'
import { log } from './logging.js'
import { graph, graphList, tokenResult, GraphError, setLeadgenSubscription } from './graph.js'
import { metaConfig } from './meta-config.js'
import { enableMetaPageAutoImport } from './meta-forms.js'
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
  MetaPendingConnection,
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
    return { status: 'missing_scopes' }
  }
  const [user, pages] = await Promise.all([
    graph('me', userToken, { fields: 'id' }).then((value) =>
      z.object({ id: providerId }).parse(value),
    ),
    graphList('me/accounts', userToken, 'id,name').then((value) => z.array(asset).parse(value)),
  ])
  const selectionId = randomToken()
  await MetaPendingConnection.create({
    selectionId,
    workspaceId: state.workspaceId,
    clientId: state.clientId,
    userId: state.userId,
    fbUserId: user.id,
    encryptedUserToken: tokenCipher.encrypt(userToken),
    pages,
    scopes,
    tokenExpiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null,
    expiresAt: new Date(Date.now() + 15 * 60_000),
  })
  return { status: 'select_pages', selectionId }
}

const selectionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

async function pendingSelection(req: Request) {
  const selectionId = selectionIdSchema.parse(req.params.selectionId)
  const requester = await metaAccess(req.workspaceId, req.userId)
  const query = {
    selectionId,
    workspaceId: req.workspaceId,
    usedAt: null,
    expiresAt: { $gt: new Date() },
  }
  const pending = await MetaPendingConnection.findOne(query).select('+encryptedUserToken')
  if (!pending || (pending.userId !== req.userId && !requester.admin))
    return failure(404, 'Page selection expired or unavailable.')
  const access = await metaAccess(req.workspaceId, req.userId, pending.clientId)
  return { pending, query, admin: access.admin }
}

async function pageHolder(
  pageId: string,
  identity: { workspaceId: string; clientId?: string | null; fbUserId?: string | null },
) {
  const row = await MetaPage.findOne({ pageId }).select('workspaceId connectionId').lean()
  if (row) {
    const own =
      row.workspaceId === identity.workspaceId &&
      (await MetaConnection.exists({
        workspaceId: identity.workspaceId,
        clientId: identity.clientId ?? null,
        fbUserId: identity.fbUserId,
        _id: row.connectionId,
      }))
    return { status: own ? 'already_connected_here' : 'unavailable', workspaceId: row.workspaceId }
  }
  const legacy = await FacebookForm.findOne({
    pageId,
    selected: true,
    ...(identity.clientId ? {} : { workspaceId: { $ne: identity.workspaceId } }),
  })
    .select('workspaceId')
    .lean()
  return legacy
    ? { status: 'unavailable', workspaceId: legacy.workspaceId }
    : { status: 'available' }
}

export async function getMetaSelection(req: Request, res: Response) {
  const { pending, admin } = await pendingSelection(req)
  const pages = await Promise.all(
    z
      .array(asset)
      .parse(pending.pages)
      .map(async (page) => {
        const holder = await pageHolder(page.id!, pending)
        return {
          id: page.id,
          name: page.name,
          status: holder.status,
          ...(admin &&
            holder.status === 'unavailable' && {
              workspaceId: holder.workspaceId,
              workspaceName: (await Workspace.findById(holder.workspaceId).select('name').lean())
                ?.name,
            }),
        }
      }),
  )
  res.json({ pages })
}

export async function cancelMetaSelection(req: Request, res: Response) {
  const { query } = await pendingSelection(req)
  await MetaPendingConnection.deleteOne(query)
  res.sendStatus(204)
}

export async function confirmMetaSelection(req: Request, res: Response) {
  const { pending, query, admin } = await pendingSelection(req)
  const { pageIds, moves, autoImport } = z
    .object({
      pageIds: z.array(providerId).min(1).max(100),
      moves: z.record(providerId, id).optional(),
      autoImport: z.boolean().default(false),
    })
    .strict()
    .parse(req.body)
  if (moves && (!admin || Object.keys(moves).some((pageId) => !pageIds.includes(pageId))))
    return failure(403, 'Page move permission denied.')
  const pages = z.array(asset).parse(pending.pages)
  const selected = [...new Set(pageIds)].map((pageId) => pages.find((page) => page.id === pageId))
  if (selected.some((page) => !page))
    return failure(400, 'Select only Pages listed for this login.')
  const claimed = await MetaPendingConnection.findOneAndUpdate(query, { usedAt: new Date() })
  if (!claimed) return failure(404, 'Page selection expired or unavailable.')
  const { tokenCipher } = metaSettings()
  const results = []
  try {
    const userToken = tokenCipher.decrypt(pending.encryptedUserToken!)
    const accounts = z
      .array(asset.extend({ id: z.string().regex(/^act_\d+$/) }))
      .parse(await graphList('me/adaccounts', userToken, 'id,account_id,name'))
    for (const page of selected) {
      const pageId = page!.id!
      const label = { id: pageId, name: page!.name }
      const holder = await pageHolder(pageId, pending)
      if (holder.status === 'unavailable' && moves?.[pageId] !== holder.workspaceId) {
        results.push({ ...label, status: 'unavailable' })
        continue
      }
      let assetToken: z.infer<typeof pageAsset>
      let forms: z.infer<typeof asset>[]
      try {
        assetToken = pageAsset.parse(
          await graph(pageId, userToken, { fields: 'id,name,access_token' }),
        )
        if (assetToken.id !== pageId) throw new GraphError('provider_error')
        forms = z
          .array(asset)
          .parse(await graphList(pageId + '/leadgen_forms', assetToken.access_token, 'id,name'))
      } catch (error) {
        if (!(error instanceof GraphError || error instanceof z.ZodError)) throw error
        const kind = error instanceof GraphError ? error.kind : 'provider_error'
        const messages = {
          not_found: 'Meta could not find this Page. Reconnect and try again.',
          permission_missing: 'Check Leads Access in Meta and reconnect.',
          token_expired: 'Facebook access expired. Reconnect your Facebook account.',
          rate_limited: 'Meta is limiting requests. Wait a moment, then reconnect and try again.',
          transient: 'Meta is temporarily unavailable. Reconnect and try again.',
          provider_error:
            'Meta did not return valid Page or form details. Reconnect and try again.',
        }
        results.push({
          ...label,
          status: kind === 'permission_missing' ? 'leads_access_missing' : kind,
          message: messages[kind],
        })
        continue
      }
      try {
        await savePage(
          {
            workspaceId: pending.workspaceId,
            clientId: pending.clientId ?? null,
            userId: req.userId,
          },
          pending.fbUserId!,
          pending.scopes ?? [],
          pending.tokenExpiresAt ?? null,
          userToken,
          { ...assetToken, forms },
          accounts,
          moves?.[pageId],
          autoImport,
        )
        results.push({ ...label, status: 'saved' })
      } catch (error) {
        if (error instanceof MetaPageInUse) results.push({ ...label, status: 'unavailable' })
        else if (error instanceof GraphError)
          results.push({
            ...label,
            status: 'subscription_failed',
            message: 'Could not subscribe the Page. Reconnect and try again.',
          })
        else throw error
      }
    }
  } finally {
    await MetaPendingConnection.deleteOne({ _id: pending._id })
  }
  res.json({ results })
}

async function savePage(
  state: Pick<State, 'workspaceId' | 'clientId' | 'userId'>,
  fbUserId: string,
  scopes: string[],
  tokenExpiresAt: Date | null,
  userToken: string,
  page: z.infer<typeof pageAsset> & { forms: z.infer<typeof asset>[] },
  accounts: z.infer<typeof asset>[],
  moveFrom?: string,
  autoImport = false,
) {
  const { tokenCipher } = metaSettings()
  const scope = { workspaceId: state.workspaceId }
  await metaAccess(state.workspaceId, state.userId, state.clientId)
  let previousToken: string | undefined
  let removedPrevious = false
  let subscribed = false
  try {
    await transaction(async (session) => {
      if (!(await Workspace.exists({ _id: state.workspaceId, archivedAt: null }).session(session)))
        return failure(403, 'Workspace access denied.')
      const identity = { ...scope, clientId: state.clientId, fbUserId }
      const previous = await MetaConnection.findOne(identity).session(session)
      if (previous?.leaseUntil && previous.leaseUntil > new Date())
        return failure(409, 'Connection is busy. Try again.')
      const connection = await MetaConnection.findOneAndUpdate(
        identity,
        {
          $set: {
            encryptedUserToken: tokenCipher.encrypt(userToken),
            authorizedAt: new Date(),
            tokenExpiresAt,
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
            target: page.id,
          },
        ],
        { session },
      )
      const pageScope = { ...scope, connectionId }
      const other = await MetaPage.findOne({
        pageId: page.id,
        connectionId: { $ne: connectionId },
      })
        .select('+encryptedPageToken')
        .session(session)
      if (other && (!moveFrom || moveFrom !== other.workspaceId || moveFrom === scope.workspaceId))
        throw new MetaPageInUse()
      if (moveFrom && !other) throw new MetaPageInUse()
      if (other) {
        if (
          await MetaConnection.exists({
            _id: other.connectionId,
            leaseUntil: { $gt: new Date() },
          }).session(session)
        )
          return failure(409, 'Connection is busy. Try again.')
        await MetaLeadForm.updateMany(
          { workspaceId: other.workspaceId, pageId: String(other._id) },
          { $set: { enabled: false }, $unset: { campaignConnectionId: 1 } },
          { session },
        )
        await MetaPage.deleteOne({ _id: other._id }, { session })
        await MetaAudit.create(
          [
            {
              workspaceId: other.workspaceId,
              connectionId: other.connectionId,
              actorId: state.userId,
              action: 'page.move_out',
              target: page.id,
            },
          ],
          { session },
        )
        await MetaAudit.create(
          [
            {
              ...scope,
              connectionId,
              actorId: state.userId,
              action: 'page.move_in',
              target: page.id,
            },
          ],
          { session },
        )
      }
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
          ...(other && { acceptLeadsFrom: new Date() }),
        },
        { new: true, upsert: true, session },
      )
      const formScope = { ...scope, pageId: String(stored!._id) }
      let defaultCampaignId = stored!.defaultCampaignId
      if (autoImport && !defaultCampaignId)
        defaultCampaignId = await enableMetaPageAutoImport(stored!, session)
      for (const form of page.forms)
        await MetaLeadForm.updateOne(
          { ...formScope, formId: form.id },
          {
            $set: {
              name: form.name,
              ...(defaultCampaignId && { providerInactive: false }),
              ...(!defaultCampaignId && legacySelected.includes(form.id) && { enabled: true }),
            },
            ...(defaultCampaignId && {
              $setOnInsert: { enabled: true, campaignConnectionId: defaultCampaignId },
            }),
          },
          { upsert: true, session },
        )
      const missingForms = { ...formScope, formId: { $nin: page.forms.map((form) => form.id) } }
      if (defaultCampaignId)
        await MetaLeadForm.updateMany(missingForms, { providerInactive: true }, { session })
      else await MetaLeadForm.deleteMany(missingForms, { session })
      if (!state.clientId) {
        await FacebookForm.updateMany(
          { ...scope, pageId: page.id },
          { selected: false },
          { session },
        )
        await FacebookPage.deleteMany({ ...scope, externalId: page.id }, { session })
      }
      await MetaAudit.create(
        [{ ...scope, connectionId, actorId: state.userId, action: 'page.select', target: page.id }],
        { session },
      )
      await MetaAdAccount.deleteMany(
        { ...pageScope, adAccountId: { $nin: accounts.map((account) => account.id) } },
        { session },
      )
      for (const account of accounts) {
        await MetaAdAccount.updateOne(
          { ...pageScope, adAccountId: account.id },
          {
            name: account.name,
          },
          { upsert: true, session },
        )
      }
      if (!state.clientId)
        await Integration.updateOne(
          { ...scope, provider: 'facebook' },
          {
            label: 'Facebook Lead Ads',
            expiresAt: tokenExpiresAt,
          },
          { upsert: true, session },
        )
      if (!stored?.webhookSubscribed) {
        previousToken = other?.webhookSubscribed
          ? tokenCipher.decrypt(other.encryptedPageToken!)
          : undefined
        if (previousToken) {
          await setLeadgenSubscription(page.id, previousToken, false)
          removedPrevious = true
        }
        await setLeadgenSubscription(page.id, page.access_token, true)
        subscribed = true
        await MetaPage.updateOne({ _id: stored!._id }, { webhookSubscribed: true }, { session })
      }
    })
  } catch (error) {
    // A transport failure during COMMIT may occur after the database accepted it.
    const committed =
      subscribed &&
      (await MetaPage.exists({
        ...scope,
        pageId: page.id,
        webhookSubscribed: true,
      }).catch(() => null))
    if (!committed) {
      if (subscribed)
        await setLeadgenSubscription(page.id, page.access_token, false).catch(() =>
          log.error({ ...scope, pageId: page.id }, 'Meta subscription compensation failed'),
        )
      if (removedPrevious && previousToken)
        await setLeadgenSubscription(page.id, previousToken, true).catch(() =>
          log.error({ ...scope, pageId: page.id }, 'Meta previous subscription restore failed'),
        )
      throw error
    }
  }
  publish(state.workspaceId)
}

async function callback(req: Request, res: Response, legacy: boolean) {
  const redirect = new URL(metaSettings().settings.META_FRONTEND_REDIRECT_URL)
  const finish = (status: string, selectionId?: string) => {
    redirect.search = new URLSearchParams({
      status,
      ...(selectionId && { selectionId }),
    }).toString()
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
    const result = await completeOAuth(state, code.data)
    return finish(result.status, result.selectionId)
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
