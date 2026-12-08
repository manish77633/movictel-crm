import type { ClientSession } from 'mongoose'
import { z } from 'zod'
import { transaction } from './database.js'
import { graph, GraphError } from './graph.js'
import { metaConfig } from './meta-config.js'
import { withMetaLease } from './meta-management.js'
import { Member, MetaConnection, Notification, Workspace } from './models.js'
import { publish } from './runtime.js'

const day = 86_400_000
const debugToken = z.object({
  data: z.object({
    is_valid: z.boolean(),
    app_id: z.string().optional(),
    user_id: z.string().optional(),
    expires_at: z.number().nonnegative().optional(),
    data_access_expires_at: z.number().nonnegative().optional(),
  }),
})

export function tokenHealth(valid: boolean, expiresAt: Date | null, now: Date) {
  if (!valid || (expiresAt && expiresAt <= now)) return 'invalid'
  if (expiresAt && expiresAt.getTime() - now.getTime() < 10 * day) return 'expiring'
  return 'valid'
}

export async function checkDueMetaTokens(onFailure: () => void, now = new Date()) {
  if (!metaConfig.configured || !metaConfig.settings.META_AUTO_SYNC) return
  const { settings, tokenCipher } = metaConfig
  const due = {
    status: { $ne: 'revoked' },
    pageTokenInvalidAt: null,
    conversionTokenInvalidAt: null,
    $or: [{ nextHealthCheckAt: null }, { nextHealthCheckAt: { $lte: now } }],
  }
  const rows = await MetaConnection.find(due).select('workspaceId').limit(100).lean()
  for (const candidate of rows) {
    const { workspaceId } = candidate
    const connectionId = String(candidate._id)
    const scope = { workspaceId, _id: connectionId }
    try {
      await withMetaLease(workspaceId, connectionId, async () => {
        const row = await MetaConnection.findOne({ ...scope, ...due })
          .select('+encryptedUserToken')
          .lean()
        if (
          !row?.encryptedUserToken ||
          !(await Workspace.exists({ _id: workspaceId, archivedAt: null }))
        )
          return
        let expiresAt = row.tokenExpiresAt ?? null
        let valid = false
        try {
          const token = tokenCipher.decrypt(row.encryptedUserToken)
          const appToken = settings.META_APP_ID + '|' + settings.META_APP_SECRET
          const { data } = debugToken.parse(
            await graph('debug_token', appToken, { input_token: token }),
          )
          valid =
            data.is_valid && data.app_id === settings.META_APP_ID && data.user_id === row.fbUserId
          const reported = [data.expires_at, data.data_access_expires_at].filter(
            (value): value is number => Boolean(value),
          )
          if (reported.length) expiresAt = new Date(Math.min(...reported) * 1000)
        } catch (error) {
          if (!(error instanceof GraphError && error.kind === 'token_expired')) {
            await MetaConnection.updateOne(scope, {
              nextHealthCheckAt: new Date(now.getTime() + 60 * 60_000),
            })
            throw error
          }
        }
        const health = tokenHealth(valid, expiresAt, now)
        await transaction((session) => saveMetaHealth(scope, health, expiresAt, now, session))
        if (health !== row.health) publish(workspaceId)
      })
    } catch (error) {
      if ((error as { status?: number }).status !== 409) onFailure()
    }
  }
}

export async function saveMetaHealth(
  scope: { workspaceId: string; _id: string },
  health: ReturnType<typeof tokenHealth>,
  expiresAt: Date | null,
  now: Date,
  session: ClientSession,
) {
  const { workspaceId } = scope
  const prior = await MetaConnection.findOne(scope)
    .select('status health pageTokenInvalidAt conversionTokenInvalidAt createdBy')
    .session(session)
  if (
    !prior ||
    prior.status === 'revoked' ||
    ((prior.pageTokenInvalidAt || prior.conversionTokenInvalidAt) && health !== 'invalid')
  )
    return
  await MetaConnection.updateOne(
    scope,
    {
      health,
      tokenExpiresAt: expiresAt,
      status: health === 'invalid' ? 'expired' : 'active',
      nextHealthCheckAt: new Date(now.getTime() + day),
    },
    { session },
  )
  if (health === 'valid' || prior.health === 'expiring' || prior.health === 'invalid') return
  const owners = await Member.distinct('userId', {
    workspaceId,
    role: 'owner',
    userId: { $type: 'string' },
  }).session(session)
  const creator =
    prior.createdBy &&
    (await Member.exists({
      workspaceId,
      userId: prior.createdBy,
      clientTeamOwnerId: null,
      role: { $in: ['owner', 'admin', 'client'] },
    }).session(session))
  const recipients = new Set(owners)
  if (creator && prior.createdBy) recipients.add(prior.createdBy)
  if (recipients.size)
    await Notification.insertMany(
      [...recipients].map((userId) => ({
        workspaceId,
        userId,
        text: 'Reconnect Facebook Lead Ads to keep receiving leads.',
        read: false,
      })),
      { session },
    )
}
