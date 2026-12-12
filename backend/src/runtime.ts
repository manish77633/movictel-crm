import type { ClientSession } from 'mongoose'
import type { Server } from 'socket.io'
import type { Request } from 'express'
import {
  User,
  Member,
  Lead,
  Notification,
  Activity,
  Automation,
  Execution,
  Session,
  Workspace,
} from './models.js'
import { cookie, required } from './config.js'
import { createHmac } from 'node:crypto'
import { equal } from './security.js'
import { campaignTabRules } from './campaign-access.js'
import { sessionCookieName, sessionSlotHeader, validSessionSlot } from './session-slot.js'

export type Role = 'owner' | 'admin' | 'client' | 'agent'
declare module 'express-serve-static-core' {
  interface Request {
    userId: string
    workspaceId: string
    role: Role
    campaignSheetIds?: string[]
    campaignTabs?: unknown
    clientTeamOwnerId?: string
    clientPreviewEdit?: boolean
  }
}
export const failure = (status: number, message: string): never => {
  throw Object.assign(new Error(message), { status })
}
export let sockets: Server | undefined
export const registerSockets = (server: Server) => {
  sockets = server
}
export function publish(workspaceId: string) {
  sockets?.to(workspaceId).emit('workspace.changed')
}
export async function publishNewMetaLead(workspaceId: string, leadId: string, batchId: string) {
  if (!sockets) return
  const [lead, notifications, staff] = await Promise.all([
    Lead.findOne({ workspaceId, _id: leadId }).select('assignedTo').lean(),
    Notification.find({ workspaceId, leadId, batchId }).select('userId').lean(),
    Member.find({ workspaceId, role: { $in: ['owner', 'admin', 'agent'] } })
      .select('userId role')
      .lean(),
  ])
  if (!lead) return
  const users = new Set([
    ...notifications.map((row) => row.userId),
    ...staff
      .filter((member) => member.role !== 'agent' || member.userId === lead.assignedTo)
      .map((member) => member.userId),
  ])
  for (const userId of users) {
    if (userId) sockets?.to(workspaceId + ':user:' + userId).emit('meta.lead.new')
  }
}
export function accessToken(userId: string, sessionId: string) {
  const payload = [userId, sessionId, Date.now() + 900_000].join('.')
  return (
    payload + '.' + createHmac('sha256', required('ACCESS_SECRET')).update(payload).digest('hex')
  )
}
export async function readAccess(token: string | undefined) {
  if (typeof token !== 'string') return undefined
  const [id, sessionId, expiry, signature, extra] = token.split('.')
  if (
    !/^[a-f0-9]{24}$/.test(id) ||
    !/^[a-f0-9]{24}$/.test(sessionId) ||
    !signature ||
    extra ||
    !Number.isFinite(Number(expiry)) ||
    Number(expiry) <= Date.now()
  )
    return undefined
  const expected = createHmac('sha256', required('ACCESS_SECRET'))
    .update([id, sessionId, expiry].join('.'))
    .digest('hex')
  if (!equal(signature, expected)) return undefined
  return (await Session.exists({ _id: sessionId, userId: id, expiresAt: { $gt: new Date() } }))
    ? id
    : undefined
}
export async function authenticate(req: Request, _res: unknown, next: () => void) {
  const slot = req.header(sessionSlotHeader)
  if (slot !== undefined && !validSessionSlot(slot)) return failure(401, 'Sign in to continue.')
  const userId = await readAccess(req.cookies[sessionCookieName('access', slot)])
  if (!userId || !(await User.exists({ _id: userId, verified: true })))
    return failure(401, 'Sign in to continue.')
  req.userId = userId
  next()
}
export async function workspaced(req: Request, _res: unknown, next: () => void) {
  const workspaceId = req.header('x-workspace-id')
  if (!workspaceId || !/^[a-f0-9]{24}$/.test(workspaceId))
    return failure(400, 'Choose a workspace.')
  const membership = await Member.findOne({ workspaceId, userId: req.userId }).lean()
  if (
    !membership ||
    !['owner', 'admin', 'client', 'agent'].includes(membership.role || '') ||
    !(await Workspace.exists({ _id: workspaceId, archivedAt: null }))
  )
    return failure(403, 'Workspace access denied.')
  req.workspaceId = workspaceId
  req.role = membership.role as Role
  if (req.role === 'client') {
    const owner = membership.clientTeamOwnerId
      ? await Member.findOne({
          _id: membership.clientTeamOwnerId,
          workspaceId,
          role: 'client',
          clientTeamOwnerId: null,
        }).lean()
      : membership
    if (!owner) return failure(403, 'Workspace access denied.')
    req.clientTeamOwnerId = String(owner._id)
    req.campaignSheetIds = owner.campaignSheetIds
    req.campaignTabs = owner.campaignTabs
  }
  next()
}
export function manager(req: Request) {
  if (req.role !== 'owner' && req.role !== 'admin')
    failure(403, 'Only an owner or admin can do this.')
}
type LeadScope = Pick<
  Request,
  'workspaceId' | 'role' | 'campaignSheetIds' | 'campaignTabs' | 'clientTeamOwnerId'
> & { userId?: string }

export function leadFilter(req: LeadScope) {
  const rules = campaignTabRules(req.campaignTabs)
  const restricted = req.campaignSheetIds
  const unrestrictedTabs = restricted?.filter(
    (id) => !rules.some((rule) => rule.campaignSheetId === id),
  )
  const scopedTabs = rules.filter((rule) => restricted?.includes(rule.campaignSheetId))
  return {
    workspaceId: req.workspaceId,
    archivedAt: null,
    ...(req.role === 'client' && { metaClientId: { $in: [null, req.clientTeamOwnerId] } }),
    ...(req.role === 'agent' ? { assignedTo: req.userId } : {}),
    ...(restricted && {
      $and: [
        {
          $or: [
            { campaignSheetId: { $in: unrestrictedTabs } },
            ...scopedTabs.map((rule) => ({
              campaignSheetId: rule.campaignSheetId,
              sourceTabId: { $in: rule.tabIds },
            })),
          ],
        },
      ],
    }),
  }
}

export const lockedLeadMessage = 'Please update previous lead statuses to view new leads.'
const clientLeadBatchSize = 20

export function batchProgress(
  leads: { _id: unknown; status?: string | null; statusUpdatedAt?: Date | null }[],
) {
  const pending = (lead: (typeof leads)[number]) =>
    !lead.statusUpdatedAt && (!lead.status || lead.status === 'New')
  const firstPending = leads.findIndex(pending)
  const batchEnd = (Math.floor(firstPending / clientLeadBatchSize) + 1) * clientLeadBatchSize
  const unlockedCount =
    firstPending === -1 ? leads.length : Math.min(leads.length, batchEnd)
  const lockedIds = new Set(leads.slice(unlockedCount).map((lead) => String(lead._id)))
  const pendingIds = leads.slice(0, unlockedCount).filter(pending).map((lead) => String(lead._id))
  return {
    lockedIds,
    pendingIds,
    counts: {
      pending: pendingIds.length,
      updated: unlockedCount - pendingIds.length,
      locked: lockedIds.size,
    },
  }
}

export async function clientLeadProgress(scope: LeadScope, session?: ClientSession) {
  if (scope.role !== 'client') return undefined
  const leads = await Lead.find(leadFilter(scope))
    .select('_id status statusUpdatedAt')
    .sort('createdAt _id')
    .session(session ?? null)
    .lean()
  return batchProgress(leads)
}

export async function requireUnlockedLead(req: Request, leadId: string, session?: ClientSession) {
  if ((await clientLeadProgress(req, session))?.lockedIds.has(leadId))
    return failure(423, lockedLeadMessage)
}

export async function visibleLead(req: Request, leadId: string) {
  const lead = await Lead.findOne({ ...leadFilter(req), _id: leadId })
  if (!lead) return failure(404, 'Lead not found.')
  await requireUnlockedLead(req, leadId)
  return lead
}
export async function record(
  workspaceId: string,
  leadId: string,
  kind: string,
  detail: string,
  actorId?: string,
) {
  return Activity.create({ workspaceId, leadId, kind, detail, actorId })
}
export async function schedule(
  workspaceId: string,
  leadId: string,
  trigger: string,
  eventKey: string,
  formId?: string,
  session?: ClientSession,
) {
  const rules = await Automation.find({
    workspaceId,
    trigger,
    enabled: true,
    $or: [{ formId: null }, { formId }],
  })
    .session(session ?? null)
    .lean()
  await Promise.all(
    rules.map((rule) =>
      Execution.updateOne(
        { workspaceId, automationId: String(rule._id), eventKey },
        {
          $setOnInsert: {
            leadId,
            dueAt: new Date(Date.now() + (rule.delay || 0) * 60_000),
            status: 'pending',
          },
        },
        { upsert: true, session },
      ),
    ),
  )
}
export const accessCookie = { ...cookie, maxAge: 900_000 }
