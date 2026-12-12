import { Router, type Request } from 'express'
import { z } from 'zod'
import { transaction } from './database.js'
import { metaAccess, metaSettings, requireMeta } from './facebook-oauth.js'
import { visibleMetaConnection } from './meta-management.js'
import {
  conversionEventName,
  conversionStage,
  conversionType,
  metaFeedbackAcknowledgment,
  stageMappings,
  sheetConversionType,
} from './meta-conversions.js'
import {
  Lead,
  LeadEvent,
  Member,
  MetaAudit,
  MetaConnection,
  MetaDataset,
  MetaStageEventMapping,
  SheetConnection,
  Workspace,
} from './models.js'
import { authenticate, failure, leadFilter, manager, publish, workspaced } from './runtime.js'
import { id, providerId } from './validation.js'

export const conversionManagement = Router()
conversionManagement.use(
  [
    '/stage-mappings',
    '/feedback-settings',
    '/conversion-events',
    '/connections/:connectionId/datasets',
    '/connections/:connectionId/conversion-health',
  ],
  requireMeta,
  authenticate,
  workspaced,
)

conversionManagement.get('/feedback-settings', async (req, res) => {
  manager(req)
  const workspace = await Workspace.findById(req.workspaceId).lean()
  res.json({
    enabled: workspace?.metaFeedbackEnabled === true,
    sendContact: workspace?.metaFeedbackSendContact === true,
    acknowledgment: metaFeedbackAcknowledgment,
  })
})

conversionManagement.put('/feedback-settings', async (req, res) => {
  manager(req)
  const { enabled, sendContact, acknowledgment } = z
    .object({
      enabled: z.boolean(),
      sendContact: z.boolean(),
      acknowledgment: z.string().optional(),
    })
    .strict()
    .parse(req.body)
  if (enabled && acknowledgment !== metaFeedbackAcknowledgment)
    return failure(400, 'Confirm responsibility for sharing lead data with Meta.')
  const workspaceId = req.workspaceId
  await transaction(async (session) => {
    await Workspace.updateOne(
      { _id: workspaceId, archivedAt: null },
      { metaFeedbackEnabled: enabled, metaFeedbackSendContact: enabled && sendContact },
      { session },
    )
    await MetaAudit.create(
      [
        {
          workspaceId,
          actorId: req.userId,
          action: enabled
            ? sendContact
              ? 'feedback.enable_with_contact'
              : 'feedback.enable'
            : 'feedback.disable',
          target: metaFeedbackAcknowledgment,
        },
      ],
      { session },
    )
  })
  publish(workspaceId)
  res.json({
    enabled,
    sendContact: enabled && sendContact,
    acknowledgment: metaFeedbackAcknowledgment,
  })
})

conversionManagement.get('/stage-mappings', async (req, res) => {
  res.json(await stageMappings(req.workspaceId))
})
conversionManagement.patch('/stage-mappings/:stage', async (req, res) => {
  manager(req)
  const stage = conversionStage.parse(req.params.stage)
  const change = z
    .object({ eventName: conversionEventName, enabled: z.boolean() })
    .strict()
    .parse(req.body)
  const { workspaceId } = req
  await transaction(async (session) => {
    const scope = { workspaceId, stage }
    const current = await MetaStageEventMapping.findOne(scope)
      .sort('-updatedAt -_id')
      .session(session)
    if (current)
      await MetaStageEventMapping.updateOne({ ...scope, _id: current._id }, change, { session })
    else await MetaStageEventMapping.create([{ ...scope, ...change }], { session })
    await MetaAudit.create(
      [{ workspaceId, actorId: req.userId, action: 'stage.update', target: stage }],
      { session },
    )
  })
  res.json({ stage, ...change })
})

const datasetPath = '/connections/:connectionId/datasets'
async function datasetScope(req: Request) {
  manager(req)
  const scope = { workspaceId: req.workspaceId, connectionId: id.parse(req.params.connectionId) }
  if (!(await MetaConnection.exists({ workspaceId: scope.workspaceId, _id: scope.connectionId })))
    return failure(404, 'Connection not found.')
  return scope
}
conversionManagement.get(datasetPath, async (req, res) => {
  const rows = await MetaDataset.find(await datasetScope(req))
    .select('datasetId campaignIds connectionDefault +encryptedAccessToken')
    .sort('datasetId')
    .lean()
  res.json(
    rows.map(({ _id, datasetId, campaignIds, connectionDefault, encryptedAccessToken }) => ({
      _id,
      datasetId,
      campaignIds,
      connectionDefault,
      hasToken: Boolean(encryptedAccessToken),
    })),
  )
})
conversionManagement.delete(datasetPath + '/:datasetId/token', async (req, res) => {
  const scope = await datasetScope(req)
  const datasetId = providerId.parse(req.params.datasetId)
  const result = await MetaDataset.updateOne(
    { ...scope, datasetId },
    { $unset: { encryptedAccessToken: 1, tokenInvalidAt: 1 } },
  )
  if (!result.matchedCount) return failure(404, 'Dataset not found.')
  publish(scope.workspaceId)
  res.sendStatus(204)
})
conversionManagement.put(datasetPath + '/:datasetId', async (req, res) => {
  const scope = await datasetScope(req)
  const datasetId = providerId.parse(req.params.datasetId)
  const change = z
    .object({
      accessToken: z
        .string()
        .trim()
        .min(1)
        .max(4096)
        .regex(/^[A-Za-z0-9_-]+$/)
        .optional(),
      campaignIds: z.array(id).max(100),
      connectionDefault: z.boolean(),
    })
    .strict()
    .parse(req.body)
  // CAPI upload tokens can be authorized to POST events without permission to
  // read dataset metadata. Verify the token through the actual /events upload
  // response instead of requiring GET /{datasetId}?fields=id here.
  const campaignIds = [...new Set(change.campaignIds)]
  const { workspaceId, connectionId } = scope
  await transaction(async (session) => {
    const connection = await MetaConnection.findOne({ workspaceId, _id: connectionId }).session(
      session,
    )
    if (!connection) return failure(404, 'Connection not found.')
    if (
      (await SheetConnection.countDocuments({ workspaceId, _id: { $in: campaignIds } }).session(
        session,
      )) !== campaignIds.length
    )
      return failure(404, 'Campaign not found.')
    const serial = { ...scope, datasetId }
    const current = await MetaDataset.findOne(serial)
      .select('+encryptedAccessToken')
      .session(session)
    if (!change.accessToken && !current?.encryptedAccessToken)
      return failure(400, 'An Events Manager access token is required.')
    const others = await MetaDataset.find({ ...scope, datasetId: { $ne: datasetId } }).session(
      session,
    )
    for (const row of others)
      await MetaDataset.updateOne(
        { ...scope, _id: row._id },
        {
          campaignIds:
            row.campaignIds?.filter((campaignId) => !campaignIds.includes(campaignId)) ?? [],
          ...(change.connectionDefault && { connectionDefault: false }),
        },
        { session },
      )
    const saved = await MetaDataset.findOneAndUpdate(
      serial,
      {
        campaignIds,
        connectionDefault: change.connectionDefault,
        ...(change.accessToken && {
          encryptedAccessToken: metaSettings().tokenCipher.encrypt(change.accessToken),
          tokenInvalidAt: null,
        }),
      },
      { new: true, upsert: true, session },
    )
    await MetaAudit.create(
      [
        {
          workspaceId,
          connectionId,
          actorId: req.userId,
          action: 'dataset.update',
          target: datasetId,
        },
      ],
      { session },
    )
    if (change.accessToken && connection.conversionTokenInvalidAt) {
      if (
        !(await MetaDataset.exists({ ...scope, tokenInvalidAt: { $type: 'date' } }).session(
          session,
        ))
      ) {
        await MetaConnection.updateOne(
          { workspaceId, _id: connectionId },
          {
            $unset: { conversionTokenInvalidAt: 1 },
            $set: {
              nextHealthCheckAt: new Date(),
              ...(!connection.pageTokenInvalidAt &&
                connection.status !== 'revoked' &&
                (!connection.tokenExpiresAt || connection.tokenExpiresAt > new Date()) && {
                  status: 'active',
                  health: 'valid',
                }),
            },
          },
          { session },
        )
      }
      await LeadEvent.updateMany(
        {
          workspaceId,
          connectionId,
          datasetRecordId: String(saved!._id),
          type: conversionType,
          status: 'pending',
          errorClass: 'token_expired',
        },
        { $set: { nextAttemptAt: new Date() }, $inc: { retryGeneration: 1 } },
        { session },
      )
    }
  })
  publish(workspaceId)
  res.json({ datasetId, campaignIds, connectionDefault: change.connectionDefault })
})

conversionManagement.get('/connections/:connectionId/conversion-health', async (req, res) => {
  const connection = await visibleMetaConnection(req)
  const scope = {
    workspaceId: req.workspaceId,
    connectionId: String(connection._id),
    type: conversionType,
  }
  const pending = { ...scope, status: 'pending' }
  const [queued, sent, failed, skipped, parked, recent, recentSkipped] = await Promise.all([
    LeadEvent.countDocuments({ ...pending, errorClass: { $ne: 'token_expired' } }),
    LeadEvent.countDocuments({ ...scope, status: 'sent' }),
    LeadEvent.countDocuments({ ...scope, status: 'failed' }),
    LeadEvent.countDocuments({ ...scope, status: 'skipped' }),
    LeadEvent.countDocuments({ ...pending, errorClass: 'token_expired' }),
    LeadEvent.find({
      ...scope,
      $or: [{ status: 'failed' }, { status: 'pending', errorClass: 'token_expired' }],
    })
      .select('updatedAt errorClass stage status')
      .sort('-updatedAt -_id')
      .limit(30)
      .lean(),
    LeadEvent.find({ ...scope, status: 'skipped' })
      .select('errorClass stage')
      .sort('-updatedAt -_id')
      .limit(30)
      .lean(),
  ])
  res.json({ counts: { pending: queued, sent, failed, skipped, parked }, recent, recentSkipped })
})

conversionManagement.get('/conversion-events/counts', async (req, res) => {
  manager(req)
  const scope = { workspaceId: req.workspaceId, type: conversionType }
  const pendingScope = { ...scope, status: 'pending' }
  const [pending, sent, failed, skipped, parked] = await Promise.all([
    LeadEvent.countDocuments({
      ...pendingScope,
      $or: [{ errorClass: null }, { errorClass: { $ne: 'token_expired' } }],
    }),
    LeadEvent.countDocuments({ ...scope, status: 'sent' }),
    LeadEvent.countDocuments({ ...scope, status: 'failed' }),
    LeadEvent.countDocuments({ ...scope, status: 'skipped' }),
    LeadEvent.countDocuments({ ...pendingScope, errorClass: 'token_expired' }),
  ])
  res.json({ pending, sent, failed, skipped, parked })
})

conversionManagement.post('/conversion-events/:eventId/retry', async (req, res) => {
  const clientId =
    req.role === 'client' ? (await metaAccess(req.workspaceId, req.userId)).clientId : undefined
  if (clientId === undefined) manager(req)
  const { workspaceId } = req
  const _id = id.parse(req.params.eventId)
  await transaction(async (session) => {
    const event = await LeadEvent.findOne({
      workspaceId,
      _id,
      type: conversionType,
      ...(clientId && { clientId }),
      leaseUntil: null,
      $or: [{ status: 'failed' }, { status: 'pending', errorClass: 'token_expired' }],
    }).session(session)
    if (!event || !(await Lead.exists({ ...leadFilter(req), _id: event.leadId }).session(session)))
      return failure(404, 'Retryable conversion event not found.')
    await LeadEvent.updateOne(
      { workspaceId, _id },
      {
        $set: { status: 'pending', attempts: 0, nextAttemptAt: new Date() },
        $inc: { retryGeneration: 1 },
      },
      { session },
    )
  })
  publish(workspaceId)
  res.status(202).json({ queued: true })
})

export async function conversionTimeline(req: Request, leadId: string, assignedTo?: string) {
  if (
    req.role === 'client' &&
    assignedTo !== req.userId &&
    (await Member.exists({
      workspaceId: req.workspaceId,
      userId: req.userId,
      clientTeamOwnerId: { $type: 'string' },
    }))
  )
    return []
  const events = await LeadEvent.find({
    workspaceId: req.workspaceId,
    leadId,
    type: { $in: [conversionType, sheetConversionType] },
    ...(req.role === 'client' && { clientId: { $in: [null, req.clientTeamOwnerId] } }),
  })
    .select('type stage status errorClass occurredAt')
    .sort('-occurredAt -_id')
    .limit(100)
    .lean()
  return events.map((event) => ({
    _id: String(event._id),
    workspaceId: req.workspaceId,
    leadId,
    kind: 'meta.conversion',
    detail: [
      event.type === sheetConversionType ? 'Sheet feedback to Meta' : 'Meta CRM event',
      event.stage,
      event.status,
      event.errorClass?.replaceAll('_', ' '),
    ]
      .filter(Boolean)
      .join(' · '),
    createdAt: event.occurredAt ?? event.createdAt,
  }))
}
