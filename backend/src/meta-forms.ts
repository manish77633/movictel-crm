import { z } from 'zod'
import type { ClientSession } from 'mongoose'
import { transaction } from './database.js'
import { graphList } from './graph.js'
import { metaConfig } from './meta-config.js'
import { MetaConnection, MetaLeadForm, MetaPage, SheetConnection, Workspace } from './models.js'
import { publish } from './runtime.js'
import { providerId } from './validation.js'

const formList = z.array(z.object({ id: providerId, name: z.string().max(512).optional() }))

export async function enableMetaPageAutoImport(
  page: { _id: unknown; workspaceId: string; name?: string; pageId?: string },
  session: ClientSession,
) {
  const [campaign] = await SheetConnection.create(
    [
      {
        workspaceId: page.workspaceId,
        campaignName: (page.name || 'Facebook Page ' + page.pageId).slice(0, 160),
        kind: 'meta',
      },
    ],
    { session },
  )
  const campaignId = String(campaign._id)
  await MetaPage.updateOne(
    { workspaceId: page.workspaceId, _id: page._id },
    { defaultCampaignId: campaignId },
    { session },
  )
  await MetaLeadForm.updateMany(
    { workspaceId: page.workspaceId, pageId: String(page._id), campaignConnectionId: null },
    { enabled: true, campaignConnectionId: campaignId },
    { session },
  )
  return campaignId
}

export async function discoverMetaForms(workspaceId: string, pageId: string) {
  if (!metaConfig.configured) return
  const scope = { workspaceId, _id: pageId, webhookSubscribed: true }
  const page = await MetaPage.findOne(scope).select('+encryptedPageToken').lean()
  if (
    !page?.defaultCampaignId ||
    !page.encryptedPageToken ||
    !(await Workspace.exists({ _id: workspaceId, archivedAt: null })) ||
    !(await MetaConnection.exists({ workspaceId, _id: page.connectionId, status: 'active' }))
  )
    return

  const token = metaConfig.tokenCipher.decrypt(page.encryptedPageToken)
  const forms = formList.parse(await graphList(page.pageId + '/leadgen_forms', token, 'id,name'))
  const formScope = { workspaceId, pageId }
  await transaction(async (session) => {
    if (
      !(await MetaPage.exists({
        ...scope,
        encryptedPageToken: page.encryptedPageToken,
        defaultCampaignId: page.defaultCampaignId,
      }).session(session)) ||
      !(await SheetConnection.exists({
        workspaceId,
        _id: page.defaultCampaignId,
        kind: 'meta',
      }).session(session))
    )
      return

    for (const form of forms)
      await MetaLeadForm.updateOne(
        { ...formScope, formId: form.id },
        {
          $set: { ...(form.name && { name: form.name }), providerInactive: false },
          $setOnInsert: { enabled: true, campaignConnectionId: page.defaultCampaignId },
        },
        { upsert: true, session },
      )
    await MetaLeadForm.updateMany(
      { ...formScope, formId: { $nin: forms.map((form) => form.id) } },
      { providerInactive: true },
      { session },
    )
  })
  publish(workspaceId)
}

export async function discoverDueMetaForms(onFailure: (pageId: string) => void, now: Date) {
  const due = {
    webhookSubscribed: true,
    defaultCampaignId: { $type: 'string' },
    $or: [{ nextFormDiscoveryAt: null }, { nextFormDiscoveryAt: { $lte: now } }],
  }
  const pages = await MetaPage.find(due).sort('nextFormDiscoveryAt').limit(25).lean()
  for (const page of pages) {
    const pageId = String(page._id)
    const claimed = await MetaPage.findOneAndUpdate(
      { ...due, _id: pageId, workspaceId: page.workspaceId },
      { nextFormDiscoveryAt: new Date(now.getTime() + 5 * 60_000) },
    )
    if (!claimed) continue
    try {
      await discoverMetaForms(page.workspaceId, pageId)
    } catch {
      onFailure(pageId)
    }
  }
}
