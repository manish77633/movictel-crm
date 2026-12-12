import { transaction } from './database.js'
import { Router } from 'express'
import mongoose from 'mongoose'
import { randomUUID } from 'node:crypto'
import { releaseLeadDigests } from './lead-notifications.js'
import { writeImportedLeads } from './imported-leads.js'
import { campaignTabRules } from './campaign-access.js'
import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { env } from './config.js'
import { FollowUp, Lead, LeadEvent, Member, MetaDataset, SheetConnection, User } from './models.js'
import { failure, manager, publish } from './runtime.js'
import {
  listSheetTabs,
  parseSheetLink,
  readSheet,
  resolveSheet,
  sheetLeadTimestamp,
  sheetTabUrl,
} from './google-sheets.js'
import { sheetFeedbackConfig } from './meta-config.js'
import { sheetFeedbackDatasetScope, sheetConversionType } from './meta-conversions.js'
import { providerId, id } from './validation.js'

export const sheetSources = Router()
export const sheetCampaigns = Router()
export const sheetSyncInterval = 60_000
const source = 'Google Sheets'
const sheetsOnly = { kind: { $ne: 'meta' } } as const
type Connection = InstanceType<typeof SheetConnection>
type SelectedTab = { sheetId: number; title: string; generation?: string }
type ImportResult = { imported: number; updated: number; skipped: number }
type TabData = { entry: SelectedTab } & Awaited<ReturnType<typeof readSheet>>

export function selectedTabs(row: {
  tabSelections?: unknown[]
  sheetId?: number
  tabName?: string
}): SelectedTab[] {
  return (
    (row.tabSelections as SelectedTab[] | undefined)?.map(({ sheetId, title, generation }) => ({
      sheetId,
      title,
      generation,
    })) ??
    (row.sheetId === undefined ? [] : [{ sheetId: row.sheetId, title: row.tabName || 'Sheet' }])
  )
}

function changeSummary({ imported, updated }: ImportResult, now: Date) {
  return imported || updated
    ? { lastChangedAt: now, lastChangeImported: imported, lastChangeUpdated: updated }
    : {}
}

function importResponse({ imported, updated, skipped }: ImportResult) {
  return { imported, skipped, ...(updated > 0 && { updated }) }
}

export function sheetAdminEmails() {
  return (env.GOOGLE_SHEETS_ADMIN_EMAILS || '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
}

export async function prepareSheetConnections() {
  for await (const row of SheetConnection.find({ campaignName: { $exists: false } }).cursor()) {
    const campaignName = row.tabName || 'Google Sheets'
    await Lead.updateMany(
      { workspaceId: row.workspaceId, source, campaignSheetId: null },
      { $set: { campaignSheetId: row.id, campaignSheetName: campaignName } },
      { timestamps: false },
    )
    await SheetConnection.updateOne({ _id: row._id }, { $set: { campaignName, legacyIds: true } })
  }
  for await (const sheet of SheetConnection.find({ sheetId: { $type: 'number' } })
    .select('sheetId workspaceId')
    .cursor()) {
    await Lead.updateMany(
      {
        workspaceId: sheet.workspaceId,
        source,
        campaignSheetId: sheet.id,
        sourceTabId: null,
        archivedAt: null,
      },
      { $set: { sourceTabId: sheet.sheetId } },
      { timestamps: false },
    )
  }
  await Lead.find({ source, archivedAt: null, sheetReceivedTime: { $exists: false } })
    .select('sheetFields leadReceivedOn')
    .lean<
      {
        _id: mongoose.Types.ObjectId
        leadReceivedOn?: string
        sheetFields?: { label: string; value: string }[]
      }[]
    >()
    .cursor()
    .eachAsync(
      async (rows) => {
        await Lead.bulkWrite(
          rows.map((row) => {
            const fields = row.sheetFields ?? []
            const timestamp =
              sheetLeadTimestamp(fields) ??
              ['day', 'month']
                .map((order) => sheetLeadTimestamp(fields, order as 'day' | 'month'))
                .find((value) => value?.date === row.leadReceivedOn)
            return {
              updateOne: {
                filter: { _id: row._id, sheetReceivedTime: { $exists: false } },
                update: {
                  $set: {
                    leadReceivedOn: row.leadReceivedOn ?? timestamp?.date ?? '',
                    sheetReceivedTime: timestamp?.time ?? '',
                  },
                },
                timestamps: false,
              },
            }
          }),
          { ordered: false },
        )
      },
      { batchSize: 250 },
    )
}

export async function isSheetAdmin(userId: string) {
  const addresses = sheetAdminEmails()
  return (
    addresses.length > 0 &&
    Boolean(await User.exists({ _id: userId, verified: true, email: { $in: addresses } }))
  )
}

function sheetLink(url: string) {
  try {
    return parseSheetLink(url)
  } catch {
    return failure(400, 'Paste a valid Google Sheets link.')
  }
}

async function archiveCampaignLeads(
  workspaceId: string,
  campaignSheetId: string,
  session: mongoose.ClientSession,
  tabs?: { removed: number[]; original?: number },
) {
  const filter = {
    workspaceId,
    campaignSheetId,
    archivedAt: null,
    ...(tabs && {
      $or: [
        { sourceTabId: { $in: tabs.removed } },
        ...(tabs.original !== undefined && tabs.removed.includes(tabs.original)
          ? [{ sourceTabId: null }]
          : []),
      ],
    }),
  }
  const leadIds = await Lead.distinct('_id', filter).session(session)
  await Lead.updateMany(filter, { $set: { archivedAt: new Date() } }, { session })
  await FollowUp.updateMany(
    { workspaceId, leadId: { $in: leadIds.map(String) }, status: 'pending' },
    { $set: { status: 'cancelled' } },
    { session },
  )
}

sheetCampaigns.get('/', async (req, res) => {
  const rows = await SheetConnection.find({
    workspaceId: req.workspaceId,
    ...(req.campaignSheetIds && { _id: { $in: req.campaignSheetIds } }),
  })
    .select(
      'kind campaignName tabName sheetId tabSelections lastSyncAt lastChangedAt lastChangeImported lastChangeUpdated',
    )
    .sort('createdAt')
    .lean()
  const rules = campaignTabRules(req.campaignTabs)
  res.json(
    rows.map(({ sheetId, tabSelections, ...row }) => {
      if (row.kind === 'meta') return { ...row, tabs: [] }
      const rule = rules.find((rule) => rule.campaignSheetId === String(row._id))
      const tabs = selectedTabs({ ...row, sheetId, tabSelections })
        .filter((tab) => !rule || rule.tabIds.includes(tab.sheetId))
        .map(({ sheetId, title }) => ({ sheetId, title }))
      return rule
        ? {
            _id: row._id,
            campaignName: row.campaignName,
            tabName: tabTitle(tabs),
            lastSyncAt: row.lastSyncAt,
            tabs,
          }
        : { ...row, tabs }
    }),
  )
})

sheetSources.post('/sync', async (req, res) => {
  if (req.role !== 'client') {
    manager(req)
    if (!(await isSheetAdmin(req.userId)))
      return failure(403, 'Google Sheets connections are managed by the agency.')
  }
  const { campaignSheetId } = z
    .object({
      campaignSheetId: z
        .string()
        .regex(/^[a-f0-9]{24}$/)
        .optional(),
    })
    .parse(req.body ?? {})
  const rows = await SheetConnection.find({
    workspaceId: req.workspaceId,
    ...sheetsOnly,
    ...(campaignSheetId && { _id: campaignSheetId }),
    ...(req.campaignSheetIds && { $and: [{ _id: { $in: req.campaignSheetIds } }] }),
  })
    .select('_id campaignName')
    .lean()
  if (!rows.length) return failure(404, 'No campaign sheet is connected here.')
  const sync = await syncSheetRows(rows, req.workspaceId, campaignTabRules(req.campaignTabs))
  res.json(sync)
})

sheetSources.use(async (req, _res, next) => {
  manager(req)
  if (!(await isSheetAdmin(req.userId)))
    return failure(403, 'Google Sheets connections are managed by the agency.')
  next()
})
sheetSources.get('/', async (req, res) => {
  const connections = await SheetConnection.find({ workspaceId: req.workspaceId, ...sheetsOnly })
    .select('-leaseUntil -legacyIds -importGeneration')
    .sort('createdAt')
    .lean()
  res.json({
    viewerEmail: env.GOOGLE_SHEETS_CLIENT_EMAIL || '',
    connections: connections.map(({ tabSelections, ...row }) => {
      const tabs = selectedTabs({ ...row, tabSelections })
      return {
        ...row,
        tabs: tabs.map(({ sheetId, title }) => ({ sheetId, title })),
        url:
          row.spreadsheetId && tabs.length
            ? sheetTabUrl(row.spreadsheetId, tabs[0].sheetId)
            : undefined,
      }
    }),
  })
})
const feedbackPath = '/:id/meta-feedback'
const feedbackInput = z
  .object({
    datasetId: providerId,
    authorizeCampaignFeedback: z.boolean().optional(),
    accessToken: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  })
  .strict()

sheetSources.get(feedbackPath, async (req, res) => {
  const workspaceId = req.workspaceId
  const campaignId = id.parse(req.params.id)
  const campaign = await SheetConnection.findOne({ workspaceId, _id: campaignId, ...sheetsOnly })
  if (!campaign) return failure(404, 'Campaign sheet not found.')
  const scope = sheetFeedbackDatasetScope(workspaceId)
  const datasets = await MetaDataset.find(scope)
    .select('datasetId tokenInvalidAt')
    .sort('datasetId')
  const active = datasets.find(
    (dataset) => String(dataset._id) === campaign.feedbackDatasetRecordId,
  )
  res.json({
    datasetId: active?.datasetId,
    tokenExpired: Boolean(active?.tokenInvalidAt),
    ...(campaign.feedbackAuthorizedAt && { campaignFeedbackAuthorized: true }),
    datasets: datasets.map(({ datasetId }) => datasetId),
  })
})

sheetSources.put(feedbackPath, async (req, res) => {
  if (!sheetFeedbackConfig.configured)
    return failure(503, 'Meta feedback is not configured on the server.')
  const { tokenCipher } = sheetFeedbackConfig
  const workspaceId = req.workspaceId
  const campaignId = id.parse(req.params.id)
  const { datasetId, accessToken, authorizeCampaignFeedback } = feedbackInput.parse(req.body)
  // CAPI write tokens can send events without access to read dataset metadata.
  await transaction(async (session) => {
    const campaign = { workspaceId, _id: campaignId, ...sheetsOnly }
    const current = await SheetConnection.findOne(campaign)
      .select('feedbackDatasetRecordId feedbackAuthorizedAt')
      .session(session)
    if (!current)
      return failure(404, 'Campaign sheet not found.')
    const scope = { ...sheetFeedbackDatasetScope(workspaceId), datasetId }
    const dataset = accessToken
      ? await MetaDataset.findOneAndUpdate(
          scope,
          {
            encryptedAccessToken: tokenCipher.encrypt(accessToken),
            tokenInvalidAt: null,
          },
          { new: true, upsert: true, session },
        )
      : await MetaDataset.findOne({
          ...scope,
          encryptedAccessToken: { $type: 'string' },
          tokenInvalidAt: null,
        }).session(session)
    if (!dataset) return failure(400, 'Enter a valid Events Manager access token for this dataset.')
    const feedbackDatasetRecordId = String(dataset._id)
    const clearAuthorization =
      authorizeCampaignFeedback !== true &&
      (authorizeCampaignFeedback === false || current.feedbackDatasetRecordId !== feedbackDatasetRecordId)
    await SheetConnection.updateOne(
      campaign,
      {
        $set: {
          feedbackDatasetRecordId,
          ...(authorizeCampaignFeedback === true && {
            feedbackAuthorizedAt: current.feedbackAuthorizedAt ?? new Date(),
          }),
        },
        ...(clearAuthorization && { $unset: { feedbackAuthorizedAt: 1 } }),
      },
      { session },
    )
    if (accessToken)
      await LeadEvent.updateMany(
        {
          workspaceId,
          datasetRecordId: feedbackDatasetRecordId,
          type: sheetConversionType,
          status: 'pending',
          errorClass: 'token_expired',
        },
        { $set: { nextAttemptAt: new Date() } },
        { session },
      )
  })
  publish(workspaceId)
  res.json({ saved: true })
})

sheetSources.delete(feedbackPath, async (req, res) => {
  const result = await SheetConnection.updateOne(
    {
      workspaceId: req.workspaceId,
      _id: id.parse(req.params.id),
      ...sheetsOnly,
    },
    { $unset: { feedbackDatasetRecordId: 1, feedbackAuthorizedAt: 1 } },
  )
  if (!result.matchedCount) return failure(404, 'Campaign sheet not found.')
  publish(req.workspaceId)
  res.json({ saved: true })
})

sheetSources.post('/tabs', async (req, res) => {
  const { url } = z.object({ url: z.string().trim().min(1).max(1000) }).parse(req.body)
  const { spreadsheetId, sheetId } = sheetLink(url)
  const tabs = await listSheetTabs(spreadsheetId)
  res.json({
    preferredSheetId: sheetId,
    tabs: tabs.map((tab) => ({
      sheetId: tab.sheetId,
      title: tab.title,
      url: sheetTabUrl(spreadsheetId, tab.sheetId),
    })),
  })
})
sheetSources.post('/', async (req, res) => {
  const { url, campaignName, importNow } = z
    .object({
      url: z.string().trim().min(1).max(1000),
      campaignName: z.string().trim().min(1).max(160).optional(),
      importNow: z.boolean().optional(),
    })
    .parse(req.body)
  const parsed = sheetLink(url)
  const tab = await resolveSheet(parsed.spreadsheetId, parsed.sheetId)
  const connection = {
    workspaceId: req.workspaceId,
    spreadsheetId: parsed.spreadsheetId,
    sheetId: tab.sheetId,
    campaignName: campaignName || tab.title,
  }
  if (await SheetConnection.exists(connection))
    return failure(409, 'This campaign already uses this tab.')
  const data = await readSheet(parsed.spreadsheetId, tab)
  const settings = { ...connection, tabName: tab.title }
  const batchId = randomUUID()
  const row = importNow
    ? await transaction(async (session) => {
        const now = new Date()
        const [created] = await SheetConnection.create(
          [
            {
              ...settings,
              lastAttemptAt: now,
              lastSyncAt: now,
              lastImported: data.leads.length,
              skipped: data.skipped,
            },
          ],
          { session },
        )
        const counts = await writeSheetLeads(created, tab, data.leads, now, session, batchId)
        if (counts.imported)
          await created.updateOne(changeSummary({ ...counts, skipped: data.skipped }, now), {
            session,
          })
        return created
      })
    : await SheetConnection.create(settings)
  if (importNow) {
    publish(req.workspaceId)
    await releaseLeadDigests(batchId)
  }
  res.status(201).json({ id: row.id })
})

function tabTitle(tabs: SelectedTab[]) {
  if (!tabs.length) return 'No tabs assigned'
  return tabs.length === 1 ? tabs[0].title : tabs[0].title + ' +' + (tabs.length - 1)
}

function unlocked() {
  return [{ leaseUntil: null }, { leaseUntil: { $lte: new Date() } }]
}

sheetSources.patch('/:id/tabs', async (req, res) => {
  const campaignSheetId = id.parse(req.params.id)
  const { sheetIds, revision } = z
    .object({
      sheetIds: z.array(z.number().int().nonnegative()).min(1).max(500),
      revision: id.nullable(),
    })
    .parse(req.body)
  const current = await SheetConnection.findOne({
    _id: campaignSheetId,
    workspaceId: req.workspaceId,
    ...sheetsOnly,
  })
  if (!current?.spreadsheetId) return failure(404, 'Campaign sheet not found.')
  if ((current.tabRevision ?? null) !== revision)
    return failure(409, 'These tabs changed. Refresh the campaign and try again.')
  const available = await listSheetTabs(current.spreadsheetId)
  const previous = selectedTabs(current)
  const selected = new Set(sheetIds)
  const next: SelectedTab[] = []
  const added: TabData[] = []
  for (const sheetId of selected) {
    const existing = previous.find((tab) => tab.sheetId === sheetId)
    const tab = available.find((item) => item.sheetId === sheetId)
    if (existing) {
      next.push({ ...existing, title: tab?.title ?? existing.title })
    } else {
      if (!tab) return failure(422, 'One of the selected tabs no longer exists.')
      const entry = {
        sheetId,
        title: tab.title,
        generation: new mongoose.Types.ObjectId().toString(),
      }
      next.push(entry)
      added.push({ entry, ...(await readSheet(current.spreadsheetId, tab)) })
    }
  }
  const removed = previous.filter((tab) => !selected.has(tab.sheetId)).map((tab) => tab.sheetId)
  const now = new Date()
  const batchId = randomUUID()
  const totals = await transaction(async (session) => {
    const row = await SheetConnection.findOneAndUpdate(
      {
        _id: current._id,
        tabRevision: revision,
        importGeneration: current.importGeneration ?? null,
        $or: unlocked(),
      },
      {
        $set: {
          tabSelections: next,
          tabRevision: new mongoose.Types.ObjectId().toString(),
          tabName: tabTitle(next),
        },
      },
      { new: true, session },
    )
    if (!row) return failure(409, 'The campaign changed or is syncing. Refresh and try again.')
    if (removed.length) {
      await removeTabGrants(req.workspaceId, campaignSheetId, session, removed)
      await archiveCampaignLeads(req.workspaceId, campaignSheetId, session, {
        removed,
        original: current.sheetId,
      })
    }
    const result: ImportResult = { imported: 0, updated: 0, skipped: 0 }
    for (const { entry, leads, skipped } of added) {
      const counts = await writeSheetLeads(row, entry, leads, now, session, batchId)
      result.imported += counts.imported
      result.updated += counts.updated
      result.skipped += skipped
    }
    if (added.length) {
      await row.updateOne(
        {
          $set: {
            lastSyncAt: now,
            lastImported: result.imported,
            skipped: result.skipped,
            ...changeSummary(result, now),
          },
        },
        { session },
      )
    }
    return result
  })
  publish(req.workspaceId)
  if (added.length) await releaseLeadDigests(batchId)
  res.json(importResponse(totals))
})

sheetSources.patch('/:id', async (req, res) => {
  const campaignSheetId = id.parse(req.params.id)
  const { url } = z.object({ url: z.string().trim().min(1).max(1000) }).parse(req.body)
  const current = await SheetConnection.findOne({
    _id: campaignSheetId,
    workspaceId: req.workspaceId,
    ...sheetsOnly,
  })
  if (!current) return failure(404, 'Campaign sheet not found.')
  const { spreadsheetId, sheetId } = sheetLink(url)
  const tab = await resolveSheet(spreadsheetId, sheetId)
  if (
    current.spreadsheetId === spreadsheetId &&
    selectedTabs(current).some(({ sheetId }) => sheetId === tab.sheetId)
  )
    return failure(400, 'Choose a different Google Sheets tab.')
  const data = await readSheet(spreadsheetId, tab)
  const now = new Date()
  const importGeneration = new mongoose.Types.ObjectId().toString()
  const batchId = randomUUID()
  const result = await transaction(async (session) => {
    const row = await SheetConnection.findOneAndUpdate(
      {
        _id: current._id,
        workspaceId: req.workspaceId,
        importGeneration: current.importGeneration ?? null,
        tabRevision: current.tabRevision ?? null,
        $or: [{ leaseUntil: null }, { leaseUntil: { $lte: new Date() } }],
      },
      {
        $set: {
          spreadsheetId,
          sheetId: tab.sheetId,
          tabName: tab.title,
          importGeneration,
          tabRevision: importGeneration,
          lastAttemptAt: now,
          lastSyncAt: now,
          lastImported: data.leads.length,
          skipped: data.skipped,
        },
        $unset: {
          error: 1,
          legacyIds: 1,
          leaseUntil: 1,
          tabSelections: 1,
          feedbackDatasetRecordId: 1,
          feedbackAuthorizedAt: 1,
        },
      },
      { new: true, session },
    )
    if (!row)
      return failure(409, 'The campaign changed or is currently syncing. Refresh and try again.')
    await archiveCampaignLeads(req.workspaceId, campaignSheetId, session)
    if (row.spreadsheetId !== current.spreadsheetId || row.sheetId !== current.sheetId)
      await removeTabGrants(req.workspaceId, campaignSheetId, session)
    const counts = {
      ...(await writeSheetLeads(row, tab, data.leads, now, session, batchId)),
      skipped: data.skipped,
    }
    if (counts.imported) await row.updateOne(changeSummary(counts, now), { session })
    return counts
  })
  publish(req.workspaceId)
  await releaseLeadDigests(batchId)
  res.json(importResponse(result))
})

sheetSources.delete('/:id', async (req, res) => {
  const campaignSheetId = id.parse(req.params.id)
  await transaction(async (session) => {
    const row = await SheetConnection.findOneAndDelete(
      {
        _id: campaignSheetId,
        workspaceId: req.workspaceId,
        ...sheetsOnly,
        $or: [{ leaseUntil: null }, { leaseUntil: { $lte: new Date() } }],
      },
      { session },
    )
    if (!row)
      return failure(409, 'The sheet was removed or is currently syncing. Refresh and try again.')
    await archiveCampaignLeads(req.workspaceId, campaignSheetId, session)
    await Member.updateMany(
      { workspaceId: req.workspaceId, campaignSheetIds: campaignSheetId },
      { $pull: { campaignSheetIds: campaignSheetId, campaignTabs: { campaignSheetId } } },
      { session },
    )
  })
  publish(req.workspaceId)
  res.json({ ok: true })
})
async function removeTabGrants(
  workspaceId: string,
  campaignSheetId: string,
  session: mongoose.ClientSession,
  removed?: number[],
) {
  await Member.updateMany(
    { workspaceId, 'campaignTabs.campaignSheetId': campaignSheetId },
    removed
      ? { $pull: { 'campaignTabs.$[rule].tabIds': { $in: removed } } }
      : { $set: { 'campaignTabs.$[rule].tabIds': [] } },
    { session, arrayFilters: [{ 'rule.campaignSheetId': campaignSheetId }] },
  )
}

async function syncSheetRows(
  rows: { _id: mongoose.Types.ObjectId; campaignName?: string }[],
  workspaceId: string,
  rules: ReturnType<typeof campaignTabRules>,
) {
  const batchId = randomUUID()
  const totals: ImportResult = { imported: 0, updated: 0, skipped: 0 }
  const issues: string[] = []
  for (const row of rows) {
    try {
      const id = String(row._id)
      const result = await importSheet(
        workspaceId,
        id,
        undefined,
        batchId,
        rules.find((rule) => rule.campaignSheetId === id)?.tabIds,
      )
      totals.imported += result.imported
      totals.updated += result.updated
      totals.skipped += result.skipped
    } catch (error) {
      const campaign = row.campaignName || 'Google Sheets'
      if (error instanceof Error && 'status' in error && error.status === 409) {
        issues.push(campaign + ' is already syncing.')
      } else {
        issues.push(campaign + ' could not sync. Check its connection in the Admin panel.')
      }
    }
  }
  await releaseLeadDigests(batchId)
  return { ...importResponse(totals), ...(issues.length > 0 && { issues }) }
}

export async function syncDueSheets(
  onError: (message: string) => void,
  due = new Date(Date.now() - sheetSyncInterval),
) {
  const batchId = randomUUID()
  try {
    for await (const row of SheetConnection.find({
      ...sheetsOnly,
      $or: [{ lastAttemptAt: null }, { lastAttemptAt: { $lte: due } }],
    })
      .select('workspaceId')
      .sort('lastAttemptAt')
      .cursor()) {
      try {
        await importSheet(row.workspaceId, row.id, due, batchId)
      } catch (error) {
        if (!(error instanceof Error && 'status' in error && error.status === 409))
          onError('Google Sheets sync failed for connection ' + row.id)
      }
      await setTimeout(2500)
    }
  } finally {
    await releaseLeadDigests(batchId)
  }
}

export async function importSheet(
  workspaceId: string,
  campaignSheetId: string,
  due?: Date,
  batchId?: string,
  visibleTabIds?: number[],
) {
  const now = new Date()
  const alertBatchId = batchId ?? randomUUID()
  const leaseUntil = new Date(now.getTime() + 10 * 60_000)
  const row = await SheetConnection.findOneAndUpdate(
    {
      _id: campaignSheetId,
      workspaceId,
      ...sheetsOnly,
      $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }],
      ...(due && { $and: [{ $or: [{ lastAttemptAt: null }, { lastAttemptAt: { $lte: due } }] }] }),
    },
    { $set: { leaseUntil, lastAttemptAt: now } },
    { new: true },
  )
  if (!row) return failure(409, 'Connect a sheet or wait for the current sync to finish.')
  const lease = { _id: row._id, leaseUntil }
  try {
    const available = await listSheetTabs(row.spreadsheetId!)
    const selected = selectedTabs(row)
    const sheets: TabData[] = []
    if (!selected.length) return failure(422, 'Choose a tab for this campaign.')
    for (const entry of selected) {
      const tab = available.find((item) => item.sheetId === entry.sheetId)
      if (!tab) return failure(422, 'A selected tab no longer exists. Update the campaign tabs.')
      sheets.push({
        entry: { ...entry, title: tab.title },
        ...(await readSheet(row.spreadsheetId!, tab)),
      })
    }
    const totals = await transaction(async (session) => {
      const result = await SheetConnection.updateOne(
        lease,
        { $unset: { leaseUntil: 1 } },
        { session },
      )
      if (!result.matchedCount) return failure(409, 'The sheet connection changed. Retry the sync.')
      const counts: ImportResult = { imported: 0, updated: 0, skipped: 0 }
      const visible: ImportResult = { imported: 0, updated: 0, skipped: 0 }
      for (const { entry, leads, skipped } of sheets) {
        const result = await writeSheetLeads(row, entry, leads, now, session, alertBatchId)
        counts.imported += result.imported
        counts.updated += result.updated
        counts.skipped += skipped
        if (!visibleTabIds || visibleTabIds.includes(entry.sheetId)) {
          visible.imported += result.imported
          visible.updated += result.updated
          visible.skipped += skipped
        }
      }
      const tabs = sheets.map(({ entry }) => entry)
      await SheetConnection.updateOne(
        { _id: row._id },
        {
          $set: {
            lastSyncAt: new Date(),
            tabName: tabTitle(tabs),
            ...(row.tabSelections && { tabSelections: tabs }),
            lastImported: counts.imported,
            skipped: counts.skipped,
            ...changeSummary(counts, now),
          },
          $unset: { error: 1 },
        },
        { session },
      )
      return visible
    })
    publish(workspaceId)
    if (!batchId) await releaseLeadDigests(alertBatchId)
    return totals
  } catch (error) {
    const known = error instanceof Error && 'status' in error
    await SheetConnection.updateOne(lease, {
      $set: {
        error: known ? error.message : 'Sync failed. Retry or check the backend configuration.',
      },
      $unset: { leaseUntil: 1 },
    })
    throw error
  }
}

async function writeSheetLeads(
  row: Connection,
  tab: SelectedTab,
  leads: Awaited<ReturnType<typeof readSheet>>['leads'],
  now: Date,
  session: mongoose.ClientSession,
  batchId?: string,
) {
  const prefix =
    row.legacyIds && !tab.generation
      ? ''
      : [row.id, tab.generation || row.importGeneration].filter(Boolean).join(':') + ':'
  let imported = 0
  let updated = 0
  for (let offset = 0; offset < leads.length; offset += 500) {
    const batch = leads.slice(offset, offset + 500)
    const result = await writeImportedLeads(
      batch.map((lead) => ({
        updateOne: {
          filter: {
            workspaceId: row.workspaceId,
            source,
            campaignSheetId: row.id,
            externalId: prefix + lead.externalId,
          },
          update: {
            $set: {
              sheetFields: lead.sheetFields,
              ...(/^\d{15,17}$/.test(lead.externalId) && { sheetMetaLeadId: lead.externalId }),
              leadReceivedOn: lead.leadReceivedOn ?? '',
              sheetReceivedTime: lead.sheetReceivedTime ?? '',
            },
            $setOnInsert: {
              name: lead.name,
              phone: lead.phone,
              email: lead.email,
              company: lead.company,
              campaign: lead.campaign,
              campaignSheetName: row.campaignName || row.tabName,
              sourceTabId: tab.sheetId,
              status: 'New',
              consent: 'unknown',
              createdAt: now,
              updatedAt: now,
            },
          },
          upsert: true,
          timestamps: false,
        },
      })),
      {
        workspaceId: row.workspaceId,
        campaignId: row.id,
        tabId: tab.sheetId,
        campaign: row.campaignName || 'Google Sheets',
        tab: tab.title,
        batchId,
        names: batch.map((lead) => lead.name),
      },
      session,
    )
    imported += result.upsertedCount
    updated += result.modifiedCount
  }
  return { imported, updated }
}
