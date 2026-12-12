import { transaction } from './database.js'
import { Router, type Request } from 'express'
import { z } from 'zod'
import mongoose from 'mongoose'
import { clientAssignees } from './client-assignment.js'
import { receivesLeadEmail } from './lead-notifications.js'
import {
  Activity,
  AccountToken,
  Conversation,
  FollowUp,
  Invitation,
  Lead,
  LeadDigest,
  Member,
  Message,
  Note,
  Notification,
  Session,
  SheetConnection,
  SupportMessage,
  User,
} from './models.js'
import {
  clientLeadProgress,
  failure,
  leadFilter,
  lockedLeadMessage,
  manager,
  publish,
  record,
  requireUnlockedLead,
  schedule,
  visibleLead,
} from './runtime.js'
import { email, followUp, id, lead, line, password, role, statuses } from './validation.js'
import { digest, passwordHash, randomToken } from './security.js'
import { isSheetAdmin, selectedTabs, sheetAdminEmails } from './sheet-sources.js'
import { sendEmail } from './auth.js'
import { queueConversion, sheetFeedbackCampaign } from './meta-conversions.js'
import { conversionTimeline } from './meta-conversion-routes.js'
import { frontend, production } from './config.js'
import { leadResponse } from './lead-response.js'
import { normalizeSheetPlatform, sheetLeadPlatform } from './google-sheets.js'

export const crm = Router()
const leadInput = lead.partial()
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const leadsFilter = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(statuses).optional(),
  source: z.string().max(80).optional(),
  assignedTo: id.optional(),
  campaign: z.string().max(160).optional(),
  campaignSheetId: id.optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(['newest', 'oldest', 'name']).default('newest'),
  batch: z.uuid().optional(),
  pendingBatch: z.literal('1').optional(),
})
function filteredLeads(req: Request, query: z.infer<typeof leadsFilter>) {
  const { q, status, source, assignedTo, campaign, campaignSheetId } = query
  const filter = {
    ...leadFilter(req),
    ...(status && { status }),
    ...(source && {
      source: source === 'meta-lead-ads' ? { $in: ['Facebook', 'Instagram'] } : source,
    }),
    ...(campaign && { campaign }),
    ...(campaignSheetId && { campaignSheetId }),
  }
  const regex = q ? new RegExp(escape(q), 'i') : undefined
  return {
    ...filter,
    ...(assignedTo && req.role !== 'agent' && { assignedTo }),
    ...(regex && { $or: [{ name: regex }, { email: regex }, { phone: regex }] }),
  }
}
crm.get('/leads', async (req, res) => {
  const query = leadsFilter.parse(req.query)
  const progress = await clientLeadProgress(req)
  const batchScope = query.batch && {
    workspaceId: req.workspaceId,
    userId: req.userId,
    batchId: query.batch,
  }
  const digest = batchScope ? await LeadDigest.findOne(batchScope).select('leadIds').lean() : null
  const notifiedIds = batchScope
    ? digest?.leadIds ?? (await Notification.distinct('leadId', batchScope))
    : undefined
  const includedIds =
    query.pendingBatch && progress
      ? progress.pendingIds.filter((id) => !notifiedIds || notifiedIds.includes(id))
      : notifiedIds
  const filter = {
    ...filteredLeads(req, query),
    ...(includedIds || (query.q && progress)
      ? {
          _id: {
            ...(includedIds && { $in: includedIds }),
            ...(query.q && progress && { $nin: [...progress.lockedIds] }),
          },
        }
      : {}),
  }
  const sort =
    query.sort === 'name'
      ? 'name _id'
      : query.sort === 'oldest'
        ? 'createdAt _id'
        : '-createdAt -_id'
  const [rows, total] = await Promise.all([
    Lead.find(filter)
      .sort(sort)
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    Lead.countDocuments(filter),
  ])
  res.json({
    rows: rows.map((row) => leadResponse(req, row, progress?.lockedIds, false)),
    total,
    progress: progress?.counts,
  })
})
crm.get('/leads/export', async (req, res) => {
  const progress = await clientLeadProgress(req)
  const rows = await Lead.find({
    ...filteredLeads(req, leadsFilter.parse(req.query)),
    ...(progress && { _id: { $nin: [...progress.lockedIds] } }),
  })
    .select('name phone email company source campaign campaignSheetName status sheetFields')
    .sort('-createdAt')
    .limit(10_000)
    .lean()
  const csv = (value: unknown) =>
    '"' +
    String(value ?? '')
      .replace(/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/, (value) => "'" + value)
      .replaceAll('"', '""') +
    '"'
  await record(
    req.workspaceId,
    '',
    'leads.exported',
    'Exported ' + rows.length + ' leads',
    req.userId,
  )
  res
    .attachment('leads.csv')
    .type('text/csv')
    .send(
      [
        'Name,Phone,Email,Company,Source,Campaign,Status',
        ...rows.map((row) =>
          [
            row.name,
            row.phone,
            row.email,
            row.company,
            (row.source === 'Google Sheets' && sheetLeadPlatform(row.sheetFields)) || row.source,
            row.campaignSheetName ||
              (req.role === 'client' && row.source === 'Google Sheets' ? undefined : row.campaign),
            row.status,
          ]
            .map(csv)
            .join(','),
        ),
      ].join('\r\n'),
    )
})
crm.post('/leads', async (req, res) => {
  if (req.campaignSheetIds)
    return failure(403, 'This account can manage leads in its assigned campaigns.')
  const input = lead.parse(req.body)
  const row = await transaction(async (session) => {
    const [assignedTo] = await clientAssignees(req.workspaceId, undefined, 1, session)
    const [created] = await Lead.create(
      [
        {
          status: 'New',
          consent: 'unknown',
          ...input,
          workspaceId: req.workspaceId,
          source: 'Manual',
          assignedTo: assignedTo ?? req.userId,
          consentAt: input.consent === 'granted' ? new Date() : undefined,
        },
      ],
      { session },
    )
    return created
  })
  await record(req.workspaceId, String(row._id), 'lead.created', 'Lead added', req.userId)
  publish(req.workspaceId)
  const progress = await clientLeadProgress(req)
  res.status(201).json(leadResponse(req, row.toObject(), progress?.lockedIds))
})
crm.get('/leads/:id', async (req, res) => {
  const leadId = id.parse(req.params.id)
  const row = await visibleLead(req, leadId)
  const scope = { workspaceId: req.workspaceId, leadId }
  const [notes, activities, followUps, conversation, conversions, sheet] = await Promise.all([
    Note.find(scope).sort('-createdAt').limit(100),
    Activity.find(scope).sort('-createdAt').limit(100),
    FollowUp.find(scope).sort('dueAt').limit(100),
    Conversation.findOne(scope),
    conversionTimeline(req, leadId, row.assignedTo),
    row.source === 'Google Sheets' && row.campaignSheetId
      ? sheetFeedbackCampaign(req.workspaceId, row.campaignSheetId)
      : undefined,
  ])
  const timeline = [...activities, ...conversions]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 100)
  res.json({
    row: leadResponse(req, row.toObject()),
    notes,
    activities: timeline,
    followUps,
    conversation,
    ...(sheet?.feedbackDatasetRecordId && sheet.feedbackAuthorizedAt && {
      campaignFeedbackAuthorized: true,
    }),
  })
})
async function changeLead(
  req: Request,
  leadId: string,
  input: z.infer<typeof leadInput>,
  session: mongoose.ClientSession,
) {
  const row = await Lead.findOne({ ...leadFilter(req), _id: leadId }).session(session)
  if (!row) return failure(404, 'Lead not found.')
  await requireUnlockedLead(req, leadId, session)
  const oldStatus = row.status
  const changedAt = new Date()
  if (input.sheetFeedbackConsent !== undefined && row.source !== 'Google Sheets')
    return failure(400, 'Sheet feedback consent applies only to Google Sheets leads.')
  row.set(input)
  if (input.status && input.status !== oldStatus) row.statusUpdatedAt = changedAt
  if (input.consent === 'granted' && row.isModified('consent')) row.set('consentAt', changedAt)
  if (input.status === 'Contacted' && !row.contactedAt) row.set('contactedAt', changedAt)
  const edited = row.isModified()
  await row.save({ session })
  if (input.status && input.status !== oldStatus) {
    const [event] = await Activity.create(
      [
        {
          workspaceId: req.workspaceId,
          leadId,
          kind: 'lead.status',
          detail: 'Moved to ' + input.status,
          actorId: req.userId,
        },
      ],
      { session },
    )
    await schedule(req.workspaceId, leadId, 'lead.status', String(event._id), row.formId, session)
    await queueConversion(row, input.status, changedAt, String(event._id), session)
  } else if (req.clientPreviewEdit && edited) {
    await Activity.create(
      [
        {
          workspaceId: req.workspaceId,
          leadId,
          kind: 'lead.updated',
          detail: 'Lead updated',
          actorId: req.userId,
        },
      ],
      { session },
    )
  }
  return leadResponse(req, row.toObject())
}
async function updateLead(req: Request, input: z.infer<typeof leadInput>) {
  const leadId = id.parse(req.params.id)
  const row = await transaction((session) => changeLead(req, leadId, input, session))
  publish(req.workspaceId)
  return row
}
crm.patch('/leads/:id', async (req, res) => {
  res.json(await updateLead(req, leadInput.parse(req.body)))
})
crm.patch('/leads/:id/status', async (req, res) => {
  res.json(await updateLead(req, z.object({ status: z.enum(statuses) }).parse(req.body)))
})
crm.post('/leads/bulk-status', async (req, res) => {
  manager(req)
  const { ids, status } = z
    .object({ ids: z.array(id).min(1).max(100), status: z.enum(statuses) })
    .strict()
    .parse(req.body)
  const uniqueIds = [...new Set(ids)]
  await transaction(async (session) => {
    for (const leadId of uniqueIds) await changeLead(req, leadId, { status }, session)
  })
  publish(req.workspaceId)
  res.json({ updated: uniqueIds.length })
})
crm.delete('/leads/:id', async (req, res) => {
  manager(req)
  const row = await visibleLead(req, id.parse(req.params.id))
  await row.updateOne({ archivedAt: new Date() })
  await record(req.workspaceId, String(row._id), 'lead.archived', 'Lead archived', req.userId)
  publish(req.workspaceId)
  res.json({ ok: true })
})
crm.post('/leads/:id/notes', async (req, res) => {
  const row = await visibleLead(req, id.parse(req.params.id))
  const text = z.string().trim().min(1).max(5000).parse(req.body.text)
  const note = await Note.create({
    workspaceId: req.workspaceId,
    leadId: String(row._id),
    authorId: req.userId,
    text,
  })
  await record(req.workspaceId, String(row._id), 'lead.note', 'Note added', req.userId)
  publish(req.workspaceId)
  res.status(201).json(note)
})
async function assign(req: Request, leadIds: string[], userId: string) {
  manager(req)
  if (!(await Member.exists({ workspaceId: req.workspaceId, userId })))
    failure(400, 'Choose a workspace member.')
  const rows = await Lead.find({ ...leadFilter(req), _id: { $in: leadIds } })
  if (rows.length !== new Set(leadIds).size) failure(404, 'One or more leads are unavailable.')
  await Lead.updateMany({ ...leadFilter(req), _id: { $in: leadIds } }, { assignedTo: userId })
  await FollowUp.updateMany(
    { workspaceId: req.workspaceId, leadId: { $in: leadIds }, status: 'pending' },
    { $set: { assignedTo: userId }, $unset: { notifiedAt: 1 } },
  )
  await Promise.all(
    rows.map((row) =>
      record(req.workspaceId, String(row._id), 'lead.assigned', 'Lead assigned', req.userId),
    ),
  )
  publish(req.workspaceId)
}
crm.post('/leads/:id/assign', async (req, res) => {
  await assign(req, [id.parse(req.params.id)], id.parse(req.body.userId))
  res.json({ ok: true })
})
crm.post('/leads/bulk-assign', async (req, res) => {
  const input = z.object({ ids: z.array(id).min(1).max(100), userId: id }).parse(req.body)
  await assign(req, input.ids, input.userId)
  res.json({ ok: true })
})
async function visibleIds(req: Request) {
  if (req.role !== 'agent' && req.role !== 'client' && !req.campaignSheetIds) return
  const progress = await clientLeadProgress(req)
  const ids = await Lead.distinct('_id', leadFilter(req))
  return ids.map(String).filter((id) => !progress?.lockedIds.has(id))
}
crm.get('/followups', async (req, res) => {
  const ids = await visibleIds(req)
  const rows = await FollowUp.find({
    workspaceId: req.workspaceId,
    ...(ids && { leadId: { $in: ids } }),
  })
    .sort('dueAt')
    .limit(200)
    .lean()
  res.json(
    rows.map((row) => ({
      ...row,
      status:
        row.status === 'pending' && row.dueAt && row.dueAt < new Date() ? 'overdue' : row.status,
    })),
  )
})
crm.post('/followups', async (req, res) => {
  const input = followUp.parse(req.body)
  const lead = await visibleLead(req, input.leadId)
  const task = await FollowUp.create({
    priority: 'normal',
    ...input,
    workspaceId: req.workspaceId,
    assignedTo: lead.assignedTo,
    status: 'pending',
  })
  await record(req.workspaceId, input.leadId, 'followup.created', 'Follow-up scheduled', req.userId)
  await schedule(
    req.workspaceId,
    input.leadId,
    'followup.created',
    String(task._id),
    lead.formId ?? undefined,
  )
  publish(req.workspaceId)
  res.status(201).json(task)
})
async function updateTask(req: Request, patch: object) {
  const row = await FollowUp.findOne({ workspaceId: req.workspaceId, _id: id.parse(req.params.id) })
  if (!row?.leadId) return failure(404, 'Follow-up not found.')
  await visibleLead(req, row.leadId)
  row.set(patch)
  if (row.isModified('dueAt')) row.set('notifiedAt', undefined)
  const edited = row.isModified()
  await row.save()
  if (req.clientPreviewEdit && edited)
    await record(req.workspaceId, row.leadId, 'followup.updated', 'Follow-up updated', req.userId)
  publish(req.workspaceId)
  return row
}
crm.patch('/followups/:id', async (req, res) => {
  res.json(
    await updateTask(
      req,
      followUp
        .omit({ leadId: true })
        .partial()
        .extend({ status: z.enum(['pending', 'completed', 'cancelled']).optional() })
        .parse(req.body),
    ),
  )
})
crm.delete('/followups/:id', async (req, res) => {
  res.json(await updateTask(req, { status: 'cancelled' }))
})
crm.get('/dashboard/activities', async (req, res) => {
  const ids = await visibleIds(req)
  res.json(
    await Activity.find({ workspaceId: req.workspaceId, ...(ids && { leadId: { $in: ids } }) })
      .sort('-createdAt')
      .limit(30),
  )
})
const dateFilter = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  allDates: z.literal('1').optional(),
})
crm.get(['/dashboard/overview', '/dashboard/analytics'], async (req, res) => {
  const query = leadsFilter.merge(dateFilter).parse(req.query)
  const from = query.from ? new Date(query.from) : new Date(Date.now() - 29 * 86400_000)
  const to = query.to ? new Date(query.to) : new Date()
  if (!query.allDates && (to < from || to.getTime() - from.getTime() > 366 * 86400_000))
    return failure(400, 'Choose a date range up to one year.')
  const progress = await clientLeadProgress(req)
  const visible = {
    ...filteredLeads(req, query),
    ...(query.q && progress && { _id: { $nin: [...progress.lockedIds] } }),
  }
  const dateRange = { $gte: from, $lte: to }
  const sheetSource = 'Google Sheets'
  const filter = query.allDates
    ? visible
    : {
        $and: [
          visible,
          {
            $or: [
              {
                source: sheetSource,
                leadReceivedOn: {
                  $gte: from.toISOString().slice(0, 10),
                  $lte: to.toISOString().slice(0, 10),
                },
              },
              { source: { $ne: sheetSource }, createdAt: dateRange },
            ],
          },
        ],
      }
  const [report, recent, dates] = await Promise.all([
    Lead.aggregate([
      { $match: filter },
      {
        $facet: {
          stages: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
          sources: [
            {
              $group: {
                _id: {
                  source: '$source',
                  platform: {
                    $cond: [
                      { $eq: ['$source', sheetSource] },
                      {
                        $reduce: {
                          input: { $ifNull: ['$sheetFields', []] },
                          initialValue: null,
                          in: {
                            $cond: [
                              {
                                $eq: [
                                  { $toLower: { $trim: { input: '$$this.label' } } },
                                  'platform',
                                ],
                              },
                              '$$this.value',
                              '$$value',
                            ],
                          },
                        },
                      },
                      null,
                    ],
                  },
                },
                count: { $sum: 1 },
              },
            },
          ],
          campaigns: [
            {
              $group: {
                _id: {
                  $ifNull: [
                    '$campaignSheetName',
                    req.role === 'client'
                      ? { $cond: [{ $eq: ['$source', sheetSource] }, null, '$campaign'] }
                      : '$campaign',
                  ],
                },
                count: { $sum: 1 },
              },
            },
          ],
          forms: [{ $group: { _id: '$formId', count: { $sum: 1 } } }],
          team: [{ $group: { _id: '$assignedTo', count: { $sum: 1 } } }],
          response: [
            { $match: { contactedAt: { $type: 'date' } } },
            {
              $group: {
                _id: null,
                average: { $avg: { $subtract: ['$contactedAt', '$createdAt'] } },
              },
            },
          ],
        },
      },
    ]),
    Lead.find(filter).sort('-createdAt').limit(8).lean(),
    Lead.aggregate([
      { $match: filter },
      {
        $match: {
          $or: [
            { source: sheetSource, leadReceivedOn: { $gt: '' } },
            { source: { $ne: sheetSource }, createdAt: { $type: 'date' } },
          ],
        },
      },
      {
        $group: {
          _id: {
            $cond: [
              { $eq: ['$source', sheetSource] },
              '$leadReceivedOn',
              { $dateToString: { date: '$createdAt', format: '%Y-%m-%d' } },
            ],
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ])
  const conversations =
    req.role === 'agent' || req.campaignSheetIds
      ? await Conversation.distinct('_id', {
          workspaceId: req.workspaceId,
          leadId: { $in: await visibleIds(req) },
        })
      : undefined
  const messages = await Message.aggregate([
    {
      $match: {
        workspaceId: req.workspaceId,
        direction: 'outbound',
        ...(!query.allDates && { createdAt: dateRange }),
        ...(conversations && { conversationId: { $in: conversations.map(String) } }),
      },
    },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ])
  const sourceCounts = new Map<string | null, number>()
  for (const { _id, count } of report[0]?.sources ?? []) {
    const name = normalizeSheetPlatform(_id.platform) || _id.source || null
    sourceCounts.set(name, (sourceCounts.get(name) ?? 0) + count)
  }
  res.json({
    ...report[0],
    sources: [...sourceCounts].map(([_id, count]) => ({ _id, count })),
    ...(req.role === 'client' && { forms: [] }),
    recent: recent.map((row) => leadResponse(req, row, progress?.lockedIds, false)),
    messages,
    dates,
  })
})
crm.get('/team/lead-progress', async (req, res) => {
  manager(req)
  const clients = await Member.find({
    workspaceId: req.workspaceId,
    role: 'client',
    clientTeamOwnerId: null,
  }).lean()
  const progress = []
  for (const client of clients) {
    const result = await clientLeadProgress({
      workspaceId: req.workspaceId,
      role: 'client',
      clientTeamOwnerId: String(client._id),
      campaignSheetIds: client.campaignSheetIds,
      campaignTabs: client.campaignTabs,
    })
    progress.push([String(client._id), result?.counts])
  }
  res.json(Object.fromEntries(progress))
})
crm.get('/team', async (req, res) => {
  const rows = await Member.find({
    workspaceId: req.workspaceId,
    ...(req.role === 'client' && {
      $or: [{ _id: req.clientTeamOwnerId }, { clientTeamOwnerId: req.clientTeamOwnerId }],
    }),
  }).lean()
  const users = await User.find({ _id: { $in: rows.map((row) => row.userId) } })
    .select('name email')
    .lean()
  res.json(
    rows.map((row) => ({ ...row, user: users.find((user) => String(user._id) === row.userId) })),
  )
})
crm.post('/team/members', async (req, res) => {
  if (req.role !== 'client' || req.clientPreviewEdit)
    return failure(403, 'Only a client team owner can create team accounts.')
  const input = z
    .object({ name: line, email, password, leadEmailEnabled: z.boolean().optional() })
    .parse(req.body)
  if (sheetAdminEmails().includes(input.email))
    return failure(409, 'Use a team member email address.')
  await transaction(async (session) => {
    const owner = await Member.findOne({
      _id: req.clientTeamOwnerId,
      workspaceId: req.workspaceId,
      userId: req.userId,
      role: 'client',
      clientTeamOwnerId: null,
    }).session(session)
    if (!owner) return failure(403, 'Only a client team owner can create team accounts.')
    if (await User.exists({ email: input.email }).session(session))
      return failure(409, 'This email already has an account.')
    const [user] = await User.create(
      [
        {
          name: input.name,
          email: input.email,
          password: passwordHash(input.password),
          verified: true,
        },
      ],
      { session },
    )
    await Member.create(
      [
        {
          workspaceId: req.workspaceId,
          userId: user.id,
          role: 'client',
          clientTeamOwnerId: owner.id,
          leadEmailEnabled: input.leadEmailEnabled === true,
        },
      ],
      { session },
    )
  })
  publish(req.workspaceId)
  res.status(201).json({ ok: true })
})
crm.patch('/team/members/:id/notifications', async (req, res) => {
  if (
    req.role !== 'client' ||
    req.clientPreviewEdit ||
    !(await Member.exists({
      _id: req.clientTeamOwnerId,
      workspaceId: req.workspaceId,
      userId: req.userId,
      role: 'client',
      clientTeamOwnerId: null,
    }))
  )
    return failure(403, 'Only the client team owner can change team email preferences.')
  const input = z.object({ leadEmailEnabled: z.boolean() }).parse(req.body)
  const member = await Member.findOneAndUpdate(
    {
      _id: id.parse(req.params.id),
      workspaceId: req.workspaceId,
      role: 'client',
      clientTeamOwnerId: req.clientTeamOwnerId,
    },
    input,
  )
  if (!member) return failure(404, 'Team member not found.')
  publish(req.workspaceId)
  res.json(input)
})
const clientCampaignAccess = z.array(id).max(500).nullable().optional()
const clientCampaignTabs = z
  .array(
    z.object({
      campaignSheetId: id,
      tabIds: z.array(z.number().int().nonnegative()).max(100),
    }),
  )
  .max(500)
  .optional()
async function validateTabAccess(
  workspaceId: string,
  ids: string[] | undefined,
  rules: z.infer<typeof clientCampaignTabs>,
) {
  if (!rules?.length) return undefined
  if (new Set(rules.map((rule) => rule.campaignSheetId)).size !== rules.length)
    return failure(400, 'Select tabs once per sheet connection.')
  const connections = await SheetConnection.find({ workspaceId, _id: { $in: ids ?? [] } })
  for (const rule of rules) {
    const connection = connections.find((row) => row.id === rule.campaignSheetId)
    if (
      !connection ||
      rule.tabIds.some((id) => !selectedTabs(connection).some((tab) => tab.sheetId === id))
    )
      return failure(400, 'Select connected tabs from the chosen campaigns.')
  }
  return rules
}
async function validateCampaignAccess(workspaceId: string, campaignIds?: string[] | null) {
  if (!campaignIds) return
  const distinct = [...new Set(campaignIds)]
  if (
    (await SheetConnection.countDocuments({ workspaceId, _id: { $in: distinct } })) !==
    distinct.length
  )
    return failure(400, 'Select campaign sheets in this workspace.')
  return distinct
}
async function requireClientAdmin(req: Request) {
  manager(req)
  if (!(await isSheetAdmin(req.userId))) return failure(403, 'Only a CRM admin can manage clients.')
}
const clientProfileFields = {
  name: line,
  email,
  phone: z
    .string()
    .trim()
    .max(40)
    .transform((value) => value.replace(/[\s().-]/g, ''))
    .pipe(
      z
        .string()
        .regex(/^\+?[0-9]{7,15}$/, 'Enter a valid phone number.')
        .or(z.literal('')),
    )
    .optional(),
  notificationEmails: z
    .array(email)
    .max(10)
    .optional()
    .transform((addresses) => addresses && [...new Set(addresses)]),
}

function additionalEmails(addresses: string[], primary: string) {
  return addresses.filter((address) => address !== primary)
}

crm.post('/team/clients', async (req, res) => {
  await requireClientAdmin(req)
  const input = z
    .discriminatedUnion('action', [
      z.object({
        action: z.literal('create'),
        ...clientProfileFields,
        password,
        campaignSheetIds: clientCampaignAccess,
        campaignTabs: clientCampaignTabs,
      }),
      z.object({
        action: z.literal('grant'),
        email,
        campaignSheetIds: clientCampaignAccess,
        campaignTabs: clientCampaignTabs,
      }),
    ])
    .parse(req.body)
  if (sheetAdminEmails().includes(input.email)) return failure(409, 'Use a client email address.')
  const campaignSheetIds = await validateCampaignAccess(req.workspaceId, input.campaignSheetIds)
  const campaignTabs = await validateTabAccess(
    req.workspaceId,
    campaignSheetIds,
    input.campaignTabs,
  )
  await transaction(async (session) => {
    let user = await User.findOne({ email: input.email }).session(session)
    if (input.action === 'create') {
      if (user)
        return failure(409, 'This email already has an account. Use Grant workspace access.')
      const [created] = await User.create(
        [
          {
            email: input.email,
            name: input.name,
            phone: input.phone || undefined,
            notificationEmails: additionalEmails(input.notificationEmails ?? [], input.email),
            password: passwordHash(input.password),
            verified: true,
          },
        ],
        { session },
      )
      user = created
    }
    if (!user?.verified) return failure(404, 'No active account uses this email.')
    const membership = await Member.findOne({
      workspaceId: req.workspaceId,
      userId: user.id,
    }).session(session)
    if (membership) {
      if (membership.role !== 'client' || membership.clientTeamOwnerId)
        return failure(409, 'This person already has a different role in this workspace.')
      if (input.campaignSheetIds !== undefined) {
        membership.campaignSheetIds = campaignSheetIds
        if (input.campaignTabs !== undefined || !campaignSheetIds)
          membership.campaignTabs = campaignTabs
        else
          membership.campaignTabs = (membership.campaignTabs ?? []).filter((rule) =>
            campaignSheetIds.includes((rule as { campaignSheetId: string }).campaignSheetId),
          )
        await membership.save({ session })
      }
    } else {
      await Member.create(
        [
          {
            workspaceId: req.workspaceId,
            userId: user.id,
            role: 'client',
            campaignSheetIds,
            campaignTabs,
          },
        ],
        { session },
      )
    }
  })
  publish(req.workspaceId)
  res.status(201).json({ ok: true })
})
crm.patch('/team/clients/:id', async (req, res) => {
  await requireClientAdmin(req)
  const input = z
    .object({ campaignSheetIds: clientCampaignAccess.unwrap(), campaignTabs: clientCampaignTabs })
    .parse(req.body)
  const campaignSheetIds = await validateCampaignAccess(req.workspaceId, input.campaignSheetIds)
  const campaignTabs = await validateTabAccess(
    req.workspaceId,
    campaignSheetIds,
    input.campaignTabs,
  )
  const row = await Member.findOne({
    _id: id.parse(req.params.id),
    workspaceId: req.workspaceId,
    role: 'client',
    clientTeamOwnerId: null,
  })
  if (!row) return failure(404, 'Client not found in this workspace.')
  row.campaignSheetIds = campaignSheetIds
  if (input.campaignTabs !== undefined || !campaignSheetIds) row.campaignTabs = campaignTabs
  else
    row.campaignTabs = (row.campaignTabs ?? []).filter((rule) =>
      campaignSheetIds.includes((rule as { campaignSheetId: string }).campaignSheetId),
    )
  await row.save()
  publish(req.workspaceId)
  res.json({ ok: true })
})
async function editableClient(req: Request, session?: mongoose.ClientSession) {
  const member = await Member.findOne({
    _id: id.parse(req.params.id),
    workspaceId: req.workspaceId,
    role: 'client',
    clientTeamOwnerId: null,
  }).session(session ?? null)
  if (!member?.userId) return failure(404, 'Client not found in this workspace.')
  const user = await User.findById(member.userId)
    .select('name email phone notificationEmails verified')
    .session(session ?? null)
  const memberships = await Member.find({ userId: member.userId }).session(session ?? null)
  const workspaceIds = memberships.map((row) => row.workspaceId)
  const managed = await Member.countDocuments({
    workspaceId: { $in: workspaceIds },
    userId: req.userId,
    role: { $in: ['owner', 'admin'] },
  }).session(session ?? null)
  if (
    !user?.email ||
    !user.verified ||
    sheetAdminEmails().includes(user.email) ||
    memberships.some((row) => row.role !== 'client' || row.clientTeamOwnerId) ||
    managed !== workspaceIds.length
  ) {
    return failure(
      403,
      'You can edit account details only for a client account whose workspaces you manage.',
    )
  }
  return { user, workspaceIds }
}

crm.get('/team/clients/:id/account', async (req, res) => {
  await requireClientAdmin(req)
  const { user } = await editableClient(req)
  res.json({
    name: user.name,
    email: user.email,
    phone: user.phone ?? '',
    notificationEmails: user.notificationEmails ?? [],
  })
})

crm.patch('/team/clients/:id/account', async (req, res) => {
  await requireClientAdmin(req)
  const input = z
    .object({ ...clientProfileFields, password: password.optional() })
    .partial()
    .parse(req.body)
  if (input.email && sheetAdminEmails().includes(input.email))
    return failure(409, 'Use a client email address.')
  const affected = await transaction(async (session) => {
    const { user, workspaceIds } = await editableClient(req, session)
    const emailChanged = Boolean(input.email && user.email !== input.email)
    if (
      emailChanged &&
      (await User.exists({ _id: { $ne: user.id }, email: input.email }).session(session))
    )
      return failure(409, 'This primary email is already used by another account.')

    const primary = input.email ?? user.email!
    if (input.name !== undefined) user.name = input.name
    if (input.phone !== undefined) user.phone = input.phone || undefined
    if (input.email !== undefined) user.email = primary
    if (input.notificationEmails !== undefined || emailChanged)
      user.notificationEmails = additionalEmails(
        input.notificationEmails ?? user.notificationEmails ?? [],
        primary,
      )
    if (input.password) user.password = passwordHash(input.password)
    await user.save({ session })
    if (emailChanged || input.password) {
      await Session.deleteMany({ userId: user.id }, { session })
      await AccountToken.deleteMany({ userId: user.id }, { session })
    }
    return workspaceIds
  })
  affected.forEach(publish)
  res.json({ ok: true })
})

crm.delete('/team/clients/:id/account', async (req, res) => {
  await requireClientAdmin(req)
  const memberId = id.parse(req.params.id)
  const affected = await transaction(async (session) => {
    const member = await Member.findOne({
      _id: memberId,
      workspaceId: req.workspaceId,
      role: 'client',
    }).session(session)
    if (!member?.userId) return failure(404, 'Client not found in this workspace.')
    const user = await User.findById(member.userId).session(session)
    if (!user?.email || sheetAdminEmails().includes(user.email))
      return failure(403, 'This account cannot be deleted here.')
    const memberships = await Member.find({ userId: user.id }).session(session)
    const workspaceIds = memberships.map((row) => row.workspaceId)
    const managed = await Member.countDocuments({
      workspaceId: { $in: workspaceIds },
      userId: req.userId,
      role: { $in: ['owner', 'admin'] },
    }).session(session)
    if (memberships.some((row) => row.role !== 'client') || managed !== workspaceIds.length)
      return failure(
        403,
        'You can delete this account only if you manage all its workspaces and it only has client access.',
      )
    await User.deleteOne({ _id: user.id }, { session })
    await Member.deleteMany({ userId: user.id }, { session })
    await Session.deleteMany({ userId: user.id }, { session })
    await AccountToken.deleteMany({ userId: user.id }, { session })
    await Notification.deleteMany({ userId: user.id }, { session })
    await SupportMessage.deleteMany(
      { clientId: { $in: memberships.map((row) => row.id) } },
      { session },
    )
    await Invitation.deleteMany({ email: user.email }, { session })
    await Lead.updateMany(
      { workspaceId: { $in: workspaceIds }, assignedTo: user.id },
      { $unset: { assignedTo: 1 } },
      { session },
    )
    await FollowUp.updateMany(
      { workspaceId: { $in: workspaceIds }, assignedTo: user.id },
      { $unset: { assignedTo: 1 } },
      { session },
    )
    return workspaceIds
  })
  affected.forEach(publish)
  res.json({ ok: true })
})
crm.post('/team/invite', async (req, res) => {
  if (production) return failure(404, 'Use the admin panel to create client accounts.')
  if (req.role !== 'owner') return failure(403, 'Only an owner can invite members.')
  const input = z.object({ email, role }).parse(req.body)
  const token = randomToken()
  await Invitation.create({
    ...input,
    workspaceId: req.workspaceId,
    digest: digest(token),
    expiresAt: new Date(Date.now() + 7 * 86400_000),
  })
  await sendEmail(
    input.email,
    'Join a movictel-crm workspace',
    frontend + '/account?mode=invite&token=' + token,
  )
  res.status(201).json({ ok: true })
})
crm.patch('/team/:id', async (req, res) => {
  if (req.role !== 'owner') return failure(403, 'Only an owner can change roles.')
  const row = await Member.findOneAndUpdate(
    { _id: id.parse(req.params.id), workspaceId: req.workspaceId, role: { $ne: 'owner' } },
    { role: role.parse(req.body.role) },
    { new: true },
  )
  if (!row) return failure(404, 'Member not found.')
  res.json(row)
})
crm.delete('/team/:id', async (req, res) => {
  manager(req)
  if (req.role !== 'owner' && !(await isSheetAdmin(req.userId)))
    return failure(403, 'Only a CRM admin can remove clients.')
  const row = await Member.findOneAndDelete({
    _id: id.parse(req.params.id),
    workspaceId: req.workspaceId,
    role: req.role === 'owner' ? { $ne: 'owner' } : 'client',
  })
  if (!row) return failure(404, 'Member not found.')
  if (row.userId) {
    await Lead.updateMany(
      { workspaceId: req.workspaceId, assignedTo: row.userId },
      { $unset: { assignedTo: 1 } },
    )
    await FollowUp.updateMany(
      { workspaceId: req.workspaceId, assignedTo: row.userId },
      { $unset: { assignedTo: 1 } },
    )
  }
  publish(req.workspaceId)
  res.json({ ok: true })
})
async function notificationFilter(req: Request) {
  const ids =
    req.role === 'client'
      ? await Lead.distinct('_id', leadFilter(req)).then((ids) => ids.map(String))
      : await visibleIds(req)
  return { workspaceId: req.workspaceId, userId: req.userId, ...(ids && { leadId: { $in: ids } }) }
}
const notificationCategories = {
  'new-leads': { batchId: { $type: 'string' } },
  'follow-ups': { eventKey: /^followup:/ },
  other: { $nor: [{ batchId: { $type: 'string' } }, { eventKey: /^followup:/ }] },
}
crm.get('/notifications', async (req, res) => {
  const input = z
    .object({
      page: z.coerce.number().int().min(1).max(10000).default(1),
      limit: z.coerce.number().int().min(1).max(40).default(40),
      category: z.enum(['all', 'new-leads', 'follow-ups', 'other']).default('all'),
      status: z.enum(['all', 'read', 'unread']).default('all'),
      q: z.string().trim().max(120).optional(),
    })
    .parse(req.query)
  const filter = await notificationFilter(req)
  const progress = await clientLeadProgress(req)
  const matching = {
    ...filter,
    ...(input.category !== 'all' && notificationCategories[input.category]),
    ...(input.status === 'read' && { read: true }),
    ...(input.status === 'unread' && { read: { $ne: true } }),
    ...(input.q && {
      text: new RegExp(escape(input.q), 'i'),
      ...(progress && { leadId: { ...filter.leadId, $nin: [...progress.lockedIds] } }),
    }),
  }
  const [total, all, unread, newLeads, followUps, other] = await Promise.all([
    Notification.countDocuments(matching),
    Notification.countDocuments(filter),
    Notification.countDocuments({ ...filter, read: { $ne: true } }),
    Notification.countDocuments({ ...filter, ...notificationCategories['new-leads'] }),
    Notification.countDocuments({ ...filter, ...notificationCategories['follow-ups'] }),
    Notification.countDocuments({ ...filter, ...notificationCategories.other }),
  ])
  const page = Math.min(input.page, Math.max(1, Math.ceil(total / input.limit)))
  const rows = await Notification.find(matching)
    .sort('-createdAt -_id')
    .skip((page - 1) * input.limit)
    .limit(input.limit)
  res.json({
    rows: rows.map((row) =>
      progress?.lockedIds.has(row.leadId ?? '')
        ? { ...row.toObject(), text: lockedLeadMessage }
        : row,
    ),
    unread,
    total,
    page,
    limit: input.limit,
    counts: { all, 'new-leads': newLeads, 'follow-ups': followUps, other, read: all - unread },
  })
})
crm.patch('/notifications/read-all', async (req, res) => {
  await Notification.updateMany(
    { ...(await notificationFilter(req)), read: { $ne: true } },
    { read: true },
  )
  publish(req.workspaceId)
  res.json({ ok: true })
})
crm.patch('/notifications/:id', async (req, res) => {
  const { read } = z.object({ read: z.boolean().default(true) }).parse(req.body ?? {})
  await Notification.updateOne(
    { ...(await notificationFilter(req)), _id: id.parse(req.params.id) },
    { read },
  )
  publish(req.workspaceId)
  res.json({ ok: true })
})
crm.delete('/notifications', async (req, res) => {
  const { ids } = z.object({ ids: z.array(id).min(1).max(100) }).parse(req.body)
  await Notification.deleteMany({ ...(await notificationFilter(req)), _id: { $in: ids } })
  publish(req.workspaceId)
  res.json({ ok: true })
})
crm.get('/notification-settings', async (req, res) => {
  const member = await Member.findOne({
    workspaceId: req.workspaceId,
    userId: req.userId,
    role: 'client',
  })
  if (!member) return failure(403, 'Notification settings are available for client accounts.')
  res.json({ leadEmailEnabled: receivesLeadEmail(member) })
})
