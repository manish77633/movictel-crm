import { createHmac } from 'node:crypto'
import { Router, urlencoded } from 'express'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { transaction } from './database.js'
import { metaSettings, requireMeta } from './facebook-oauth.js'
import {
  MetaAdAccount,
  MetaConnection,
  MetaDataset,
  MetaDeletionReceipt,
  MetaLeadForm,
  MetaPage,
} from './models.js'
import { failure, publish } from './runtime.js'
import { digest, equal } from './security.js'
import { providerId } from './validation.js'

const signedRequest = z.object({
  algorithm: z.literal('HMAC-SHA256'),
  user_id: providerId,
  issued_at: z.number().int().positive(),
})

export function verifyMetaSignedRequest(value: unknown, secret: string) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{1,4096}$/.test(value)) return
  const [signature, encoded] = value.split('.')
  const expected = createHmac('sha256', secret).update(encoded).digest('base64url')
  if (!equal(signature, expected)) return
  try {
    const payload = signedRequest.safeParse(
      JSON.parse(Buffer.from(encoded, 'base64url').toString()),
    )
    if (payload.success && payload.data.issued_at <= Math.floor(Date.now() / 1000) + 300)
      return payload.data
  } catch {
    return
  }
}

export const metaCompliance = Router()
metaCompliance.post(
  '/deauthorize',
  rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false }),
  requireMeta,
  urlencoded({ extended: false, limit: '8kb', parameterLimit: 4 }),
  async (req, res) => {
    const { settings } = metaSettings()
    const payload = verifyMetaSignedRequest(req.body?.signed_request, settings.META_APP_SECRET)
    if (!payload) return failure(403, 'Invalid signed request.')
    const issuedAt = new Date(payload.issued_at * 1000 + 999)
    const scope = {
      fbUserId: payload.user_id,
      status: { $ne: 'revoked' },
      $or: [{ authorizedAt: null }, { authorizedAt: { $lte: issuedAt } }],
    }
    const workspaces = await transaction(async (session) => {
      const ids = await MetaConnection.distinct('workspaceId', scope).session(session)
      await MetaConnection.updateMany(scope, { status: 'revoked', health: 'invalid' }, { session })
      return ids
    })
    workspaces.forEach(publish)
    res.json({ ok: true })
  },
)

metaCompliance.post(
  '/data-deletion',
  rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: 'draft-8', legacyHeaders: false }),
  requireMeta,
  urlencoded({ extended: false, limit: '8kb', parameterLimit: 4 }),
  async (req, res) => {
    const { settings } = metaSettings()
    const signed = req.body?.signed_request
    const payload = verifyMetaSignedRequest(signed, settings.META_APP_SECRET)
    if (!payload) return failure(403, 'Invalid signed request.')
    const confirmation = createHmac('sha256', settings.META_APP_SECRET)
      .update('movictel-meta-data-deletion:' + signed)
      .digest('base64url')
    const receiptDigest = digest(confirmation)
    const issuedAt = new Date(payload.issued_at * 1000 + 999)
    const workspaces = await transaction(async (session) => {
      if (await MetaDeletionReceipt.exists({ digest: receiptDigest }).session(session)) return []
      const scope = {
        fbUserId: payload.user_id,
        $or: [{ authorizedAt: null }, { authorizedAt: { $lte: issuedAt } }],
      }
      const rows = await MetaConnection.find(scope).select('workspaceId').session(session).lean()
      const workspaces = new Set<string>()
      for (const row of rows) {
        const related = { workspaceId: row.workspaceId, connectionId: String(row._id) }
        const pages = await MetaPage.distinct('_id', related).session(session)
        await MetaLeadForm.deleteMany(
          { workspaceId: row.workspaceId, pageId: { $in: pages.map(String) } },
          { session },
        )
        await MetaPage.deleteMany(related, { session })
        await MetaDataset.deleteMany(related, { session })
        await MetaAdAccount.deleteMany(related, { session })
        await MetaConnection.deleteOne({ ...scope, _id: row._id }, { session })
        workspaces.add(row.workspaceId)
      }
      await MetaDeletionReceipt.updateOne(
        { digest: receiptDigest },
        { $setOnInsert: { expiresAt: new Date(Date.now() + 90 * 86_400_000) } },
        { upsert: true, session },
      )
      return [...workspaces]
    })
    workspaces.forEach(publish)
    const url = new URL('/data-deletion', settings.META_FRONTEND_REDIRECT_URL)
    url.searchParams.set('code', confirmation)
    res.json({ url: url.href, confirmation_code: confirmation })
  },
)

metaCompliance.get('/data-deletion/:code', async (req, res) => {
  const result = z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .safeParse(req.params.code)
  res.set('Cache-Control', 'no-store')
  if (
    !result.success ||
    !(await MetaDeletionReceipt.exists({
      digest: digest(result.data),
      expiresAt: { $gt: new Date() },
    }))
  )
    return failure(404, 'Deletion confirmation could not be found.')
  res.json({ status: 'completed' })
})
