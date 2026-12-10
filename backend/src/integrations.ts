import { Router } from 'express'
import { z } from 'zod'
import { env, required } from './config.js'
import { seal } from './security.js'
import {
  FacebookForm,
  FacebookPage,
  Integration,
  MetaConnection,
  MetaLeadForm,
  MetaPage,
  Template,
  WebhookEvent,
} from './models.js'
import { failure, manager, publish } from './runtime.js'
import { providerId } from './validation.js'
import { graph, graphList, tokenResult } from './graph.js'
import { facebookConnect, facebookReady, metaSettings } from './facebook-oauth.js'
import { isSheetAdmin } from './sheet-sources.js'
import { registerEvent } from './webhooks.js'
import { disconnectMeta, subscribeMetaPage, withMetaLease } from './meta-management.js'
import { transaction } from './database.js'
import { readFacebookCredential } from './meta-credentials.js'
export const integrations = Router()
integrations.use('/facebook', facebookConnect)
integrations.get('/', async (req, res) => {
  res.json({
    rows: await Integration.find({ workspaceId: req.workspaceId }).lean(),
    googleSheetsAdmin:
      (req.role === 'admin' || req.role === 'owner') && (await isSheetAdmin(req.userId)),
    facebookReady: facebookReady(),
    whatsappAppId: env.META_APP_ID || '',
    whatsappConfigId: env.META_WHATSAPP_CONFIG_ID || '',
    graphVersion: env.META_GRAPH_VERSION || '',
    mediaEnabled: Boolean(env.MEDIA_ORIGIN),
    testNumberEnabled:
      env.NODE_ENV !== 'production' &&
      Boolean(env.META_TEST_TOKEN && env.META_TEST_PHONE_ID && env.META_TEST_WABA_ID),
  })
})
integrations.get('/:provider/status', async (req, res) => {
  const provider = z.enum(['facebook', 'whatsapp']).parse(req.params.provider)
  res.json({ row: await Integration.findOne({ workspaceId: req.workspaceId, provider }) })
})
integrations.get('/logs', async (req, res) => {
  manager(req)
  res.json(
    await WebhookEvent.find({ workspaceId: req.workspaceId })
      .select('provider status createdAt')
      .sort('-createdAt')
      .limit(30),
  )
})
integrations.get('/facebook/pages', async (req, res) => {
  manager(req)
  const workspaceId = req.workspaceId
  const [legacy, pages] = await Promise.all([
    FacebookPage.find({ workspaceId }).sort('name').lean(),
    workspaceMetaPages(workspaceId),
  ])
  res.json([
    ...legacy,
    ...pages.map((page) => ({ _id: page._id, externalId: page.pageId, name: page.name })),
  ])
})
async function workspaceMetaPages(workspaceId: string, pageId?: string) {
  const ids = await MetaConnection.distinct('_id', { workspaceId, clientId: null })
  return MetaPage.find({
    workspaceId,
    connectionId: { $in: ids.map(String) },
    ...(pageId && { pageId }),
  }).lean()
}

export async function pageToken(workspaceId: string, pageId: string, metaPageId?: string) {
  if (metaPageId) {
    const page = await MetaPage.findOne({ workspaceId, pageId, _id: metaPageId }).select(
      '+encryptedPageToken',
    )
    if (page?.encryptedPageToken) return metaSettings().tokenCipher.decrypt(page.encryptedPageToken)
    return failure(404, 'Connect the Facebook Page first.')
  }
  const page = await FacebookPage.findOne({ workspaceId, externalId: pageId }).select('+credential')
  if (!page?.credential || !(await Integration.exists({ workspaceId, provider: 'facebook' })))
    return failure(404, 'Connect the Facebook Page first.')
  return readFacebookCredential(page.credential)
}
integrations.get('/facebook/forms', async (req, res) => {
  manager(req)
  const pageId = providerId.parse(req.query.pageId)
  const [page] = await workspaceMetaPages(req.workspaceId, pageId)
  if (page) {
    const rows = await MetaLeadForm.find({
      workspaceId: req.workspaceId,
      pageId: String(page._id),
    }).lean()
    res.json(
      rows.map((row) => ({ id: row.formId, name: row.name, selected: Boolean(row.enabled) })),
    )
    return
  }
  const rows = await graphList<{ id: string; name: string }>(
    pageId + '/leadgen_forms',
    await pageToken(req.workspaceId, pageId),
    'id,name',
  )
  const selected = await FacebookForm.distinct('externalId', {
    workspaceId: req.workspaceId,
    pageId,
    selected: true,
  })
  res.json(rows.map((row) => ({ ...row, selected: selected.includes(row.id) })))
})
integrations.post('/facebook/forms', async (req, res) => {
  manager(req)
  const { pageId, formIds } = z
    .object({ pageId: providerId, formIds: z.array(providerId).max(100) })
    .parse(req.body)
  const [page] = await workspaceMetaPages(req.workspaceId, pageId)
  if (page?.connectionId) {
    await withMetaLease(req.workspaceId, page.connectionId, async () => {
      const current = await MetaPage.findOne({
        workspaceId: req.workspaceId,
        _id: page._id,
      }).select('+encryptedPageToken')
      if (!current) return failure(404, 'Page not found.')
      const scope = { workspaceId: req.workspaceId, pageId: String(page._id) }
      const ids = await MetaLeadForm.distinct('formId', scope)
      if (formIds.some((formId) => !ids.includes(formId)))
        return failure(400, 'Select forms from the authorized Page.')
      const enabled = formIds.length > 0
      if (Boolean(current.webhookSubscribed) !== enabled) await subscribeMetaPage(current, enabled)
      await transaction(async (session) => {
        await MetaPage.updateOne(
          { workspaceId: req.workspaceId, _id: page._id },
          { webhookSubscribed: enabled },
          { session },
        )
        await MetaLeadForm.updateMany(scope, { enabled: false }, { session })
        await MetaLeadForm.updateMany(
          { ...scope, formId: { $in: formIds } },
          { enabled: true },
          { session },
        )
      })
    })
    res.json({ ok: true })
    return
  }
  const token = await pageToken(req.workspaceId, pageId)
  const forms = await graphList<{ id: string; name: string }>(
    pageId + '/leadgen_forms',
    token,
    'id,name',
  )
  if (formIds.some((id) => !forms.some((form) => form.id === id)))
    return failure(400, 'Select forms from the authorized Page.')
  if (await MetaPage.exists({ pageId })) return failure(409, 'This Page is already connected.')
  if (formIds.length)
    await graph(pageId + '/subscribed_apps', token, {}, { subscribed_fields: 'leadgen' })
  const scope = { workspaceId: req.workspaceId, pageId }
  for (const form of forms.filter((form) => formIds.includes(form.id)))
    await FacebookForm.updateOne(
      { ...scope, externalId: form.id },
      { name: form.name, selected: true },
      { upsert: true },
    )
  await FacebookForm.updateMany({ ...scope, externalId: { $nin: formIds } }, { selected: false })
  res.json({ ok: true })
})
integrations.post('/facebook/sync', async (req, res) => {
  manager(req)
  const forms = await FacebookForm.find({ workspaceId: req.workspaceId, selected: true })
  const pages = await workspaceMetaPages(req.workspaceId)
  if (
    !forms.length &&
    !(await MetaLeadForm.exists({
      workspaceId: req.workspaceId,
      pageId: { $in: pages.map((page) => String(page._id)) },
      enabled: true,
    }))
  )
    return failure(400, 'Select at least one lead form.')
  const eventKey = req.workspaceId + ':sync:' + Date.now()
  await registerEvent(req.workspaceId, 'facebook-sync', eventKey, {})
  res.status(202).json({ queued: true })
})
export async function syncFacebook(
  workspaceId: string,
  connectionId?: string,
  range?: { from: string; to: string },
  metaPageFilter?: string,
) {
  const forms = connectionId ? [] : await FacebookForm.find({ workspaceId, selected: true })
  const pages = connectionId
    ? await MetaPage.find({
        workspaceId,
        connectionId,
        ...(metaPageFilter && { _id: metaPageFilter }),
      }).lean()
    : await workspaceMetaPages(workspaceId)
  const canonical = await MetaLeadForm.find({
    workspaceId,
    pageId: { $in: pages.map((page) => String(page._id)) },
    enabled: true,
    providerInactive: { $ne: true },
    campaignConnectionId: { $type: 'string' },
  }).lean()
  const sources = [
    ...forms.map((form) => ({
      pageId: form.pageId,
      formId: form.externalId,
      metaPageId: undefined,
    })),
    ...canonical.map((form) => ({
      pageId: pages.find((page) => String(page._id) === form.pageId)?.pageId,
      formId: form.formId,
      metaPageId: form.pageId,
    })),
  ]
  for (const { pageId, formId, metaPageId } of sources) {
    if (!pageId || !formId) continue
    const leads = await graphList<{ id: string; created_time?: string }>(
      formId + '/leads',
      await pageToken(workspaceId, pageId, metaPageId),
      range ? 'id,created_time' : 'id',
    )
    const selected = range
      ? leads.filter((lead) => {
          const created = Date.parse(lead.created_time ?? '')
          return created >= Date.parse(range.from) && created <= Date.parse(range.to)
        })
      : leads
    for (const lead of selected)
      await registerEvent(workspaceId, 'facebook', workspaceId + ':' + lead.id, {
        pageId,
        formId,
        leadId: providerId.parse(lead.id),
        historical: true,
        ...(metaPageId && { metaPageId }),
      })
  }
  await Integration.updateOne({ workspaceId, provider: 'facebook' }, { lastSyncAt: new Date() })
}
async function linkWhatsapp(
  workspaceId: string,
  accountId: string,
  phoneId: string,
  token: string,
  pin?: string,
) {
  const phones = await graphList<{ id: string; display_phone_number: string }>(
    accountId + '/phone_numbers',
    token,
    'id,display_phone_number',
  )
  const phone = phones.find((row) => row.id === phoneId)
  if (!phone) return failure(400, 'This phone number does not belong to the authorized account.')
  const reserved = await Integration.findOne({ provider: 'whatsapp', phoneId }).lean()
  if (reserved && reserved.workspaceId !== workspaceId)
    return failure(409, 'This phone number is already connected.')
  if (pin) await graph(phoneId + '/register', token, {}, { messaging_product: 'whatsapp', pin })
  await graph(accountId + '/subscribed_apps', token, {}, {})
  const existing = await Integration.findOne({ workspaceId, provider: 'whatsapp' }).lean()
  if (existing && existing.accountId !== accountId)
    await Template.updateMany(
      { workspaceId, externalId: { $type: 'string' } },
      { $set: { status: 'draft' }, $unset: { externalId: 1 } },
    )
  await Integration.updateOne(
    { workspaceId, provider: 'whatsapp' },
    { accountId, phoneId, label: phone.display_phone_number, credential: seal(token) },
    { upsert: true },
  )
  publish(workspaceId)
}
integrations.post('/whatsapp/connect', async (req, res) => {
  manager(req)
  if (req.body.test === true && env.NODE_ENV !== 'production') {
    await linkWhatsapp(
      req.workspaceId,
      providerId.parse(required('META_TEST_WABA_ID')),
      providerId.parse(required('META_TEST_PHONE_ID')),
      required('META_TEST_TOKEN'),
    )
  } else {
    const input = z
      .object({
        code: z.string().min(1).max(4000),
        accountId: providerId,
        phoneId: providerId,
        pin: z
          .string()
          .regex(/^\d{6}$/)
          .optional(),
      })
      .parse(req.body)
    const result = tokenResult.parse(
      await graph('oauth/access_token', undefined, {
        client_id: required('META_APP_ID'),
        client_secret: required('META_APP_SECRET'),
        code: input.code,
      }),
    )
    await linkWhatsapp(
      req.workspaceId,
      input.accountId,
      input.phoneId,
      result.access_token,
      input.pin,
    )
  }
  res.json({ ok: true })
})
integrations.post('/:provider/disconnect', async (req, res) => {
  manager(req)
  const provider = z.enum(['facebook', 'whatsapp']).parse(req.params.provider)
  let cleanupPending = false
  if (provider === 'facebook') {
    const connections = await MetaConnection.distinct('_id', {
      workspaceId: req.workspaceId,
      clientId: null,
    })
    for (const connectionId of connections)
      cleanupPending =
        (await disconnectMeta(req.workspaceId, String(connectionId), req.userId)) || cleanupPending
    const legacyIds = await FacebookForm.distinct('pageId', {
      workspaceId: req.workspaceId,
      selected: true,
    })
    for (const pageId of legacyIds) {
      if (!pageId) continue
      try {
        await graph(
          pageId + '/subscribed_apps',
          await pageToken(req.workspaceId, pageId),
          {},
          undefined,
          'DELETE',
        )
      } catch {
        cleanupPending = true
      }
    }
    await FacebookForm.updateMany({ workspaceId: req.workspaceId }, { selected: false })
    await FacebookPage.deleteMany({ workspaceId: req.workspaceId })
  } else
    await Template.updateMany(
      { workspaceId: req.workspaceId, externalId: { $type: 'string' } },
      { $set: { status: 'draft' }, $unset: { externalId: 1 } },
    )
  await Integration.deleteOne({ workspaceId: req.workspaceId, provider })
  publish(req.workspaceId)
  res.json({ ok: true, ...(provider === 'facebook' && { cleanupPending }) })
})
