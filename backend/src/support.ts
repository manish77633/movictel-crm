import { Router, type Request } from 'express'
import { z } from 'zod'
import { Member, SupportMessage, User } from './models.js'
import { failure, manager, publish } from './runtime.js'
import { isSheetAdmin } from './sheet-sources.js'
import { id } from './validation.js'

export const support = Router()

support.use(async (req, _res, next) => {
  if (req.role !== 'client') {
    manager(req)
    if (!(await isSheetAdmin(req.userId)))
      return failure(403, 'Support is managed by the CRM admin.')
  }
  next()
})

async function supportClient(req: Request) {
  const member = await Member.findOne({
    _id: id.parse(req.params.clientId),
    workspaceId: req.workspaceId,
    role: 'client',
    ...(req.role === 'client' && { userId: req.userId }),
  })
    .select('userId')
    .lean()
  if (!member) return failure(404, 'This support conversation is unavailable.')
  return String(member._id)
}

support.get('/', async (req, res) => {
  const members = await Member.find({
    workspaceId: req.workspaceId,
    role: 'client',
    ...(req.role === 'client' && { userId: req.userId }),
  })
    .select('userId')
    .lean()
  const clientIds = members.map((member) => String(member._id))
  const latest = await SupportMessage.aggregate<{
    _id: string
    text: string
    sender: 'client' | 'admin'
    createdAt: Date
  }>([
    { $match: { workspaceId: req.workspaceId, clientId: { $in: clientIds } } },
    { $sort: { clientId: 1, createdAt: -1, _id: -1 } },
    {
      $group: {
        _id: '$clientId',
        text: { $first: '$text' },
        sender: { $first: '$sender' },
        createdAt: { $first: '$createdAt' },
      },
    },
    { $sort: { createdAt: -1, _id: 1 } },
  ])
  const byId = new Map(members.map((member) => [String(member._id), member.userId]))
  const userIds =
    req.role === 'client'
      ? members.map(({ userId }) => userId)
      : latest.map((row) => byId.get(row._id))
  const users = await User.find({ _id: { $in: userIds } })
    .select('name')
    .lean()
  const names = new Map(users.map((user) => [String(user._id), user.name]))
  const rows = latest.map((message) => ({
    clientId: message._id,
    name: names.get(byId.get(message._id) ?? '') || 'Client',
    lastMessage: message.text,
    lastMessageAt: message.createdAt,
    needsReply: message.sender === 'client',
  }))
  if (req.role === 'client' && clientIds.length && !rows.length) {
    res.json({
      rows: [
        { clientId: clientIds[0], name: names.get(req.userId) || 'Client', needsReply: false },
      ],
    })
    return
  }
  res.json({ rows })
})

support.get('/:clientId/messages', async (req, res) => {
  const clientId = await supportClient(req)
  const before = id.optional().parse(req.query.before)
  const filter = { workspaceId: req.workspaceId, clientId }
  const cursor = before
    ? await SupportMessage.findOne({ ...filter, _id: before })
        .select('createdAt')
        .lean()
    : null
  if (before && !cursor) return failure(404, 'This message is unavailable.')
  const rows = await SupportMessage.find({
    ...filter,
    ...(cursor && {
      $or: [
        { createdAt: { $lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, _id: { $lt: cursor._id } },
      ],
    }),
  })
    .select('sender text createdAt')
    .sort('-createdAt -_id')
    .limit(51)
    .lean()
  res.json({ rows: rows.slice(0, 50).reverse(), hasMore: rows.length > 50 })
})

support.post('/:clientId/messages', async (req, res) => {
  const clientId = await supportClient(req)
  const { text } = z.object({ text: z.string().trim().min(1).max(4000) }).parse(req.body)
  const row = await SupportMessage.create({
    workspaceId: req.workspaceId,
    clientId,
    authorId: req.userId,
    sender: req.role === 'client' ? 'client' : 'admin',
    text,
  })
  publish(req.workspaceId)
  res.status(201).json({ id: row.id })
})
