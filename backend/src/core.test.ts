import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import nodemailer from 'nodemailer'
import { createHmac, generateKeyPairSync } from 'node:crypto'
import { createServer } from 'node:http'
import mysql from 'mysql2/promise'
import { connectDatabase, disconnectDatabase } from './database.js'
import { app } from './app.js'
import { metaConfig } from './meta-config.js'
import {
  models,
  Lead,
  LeadDigest,
  FollowUp,
  Member,
  User,
  SheetConnection,
  Automation,
  Execution,
  FacebookPage,
  FacebookForm,
  Integration,
  Message,
  WebhookEvent,
  Workspace,
} from './models.js'
import { canApplyStatus, normalizeLead, processEvent } from './incoming.js'
import {
  messagingError,
  passwordHash,
  validPassword,
  validSignature,
  seal,
  unseal,
} from './security.js'
import { variablesIn } from './messaging.js'
import { deliver } from './worker.js'
import { prepareSheetConnections, syncDueSheets } from './sheet-sources.js'
import { parseSheetRows, sheetAnswerFields } from './google-sheets.js'
import { leadDigestContent } from './lead-digest-email.js'
import { flushLeadDigests, registerLeadDigestDispatcher } from './lead-notifications.js'
import { batchProgress } from './runtime.js'
import { leadResponse } from './lead-response.js'

test('advances the client lead queue only after the whole current batch is updated', () => {
  const rows = Array.from({ length: 42 }, (_, index) => ({
    _id: String(index + 1),
    status: 'New',
    statusUpdatedAt: undefined as Date | undefined,
  }))
  assert.deepEqual(batchProgress(rows).counts, { pending: 20, updated: 0, locked: 22 })
  for (const lead of rows.slice(0, 19)) lead.status = 'Interested'
  assert.deepEqual(batchProgress(rows).counts, { pending: 1, updated: 19, locked: 22 })
  assert.ok(batchProgress(rows).lockedIds.has('21'))
  rows[19].statusUpdatedAt = new Date()
  assert.deepEqual(batchProgress(rows).counts, { pending: 20, updated: 20, locked: 2 })
  assert.ok(!batchProgress(rows).lockedIds.has('21'))
  assert.ok(batchProgress(rows).lockedIds.has('41'))
  for (const lead of rows.slice(20, 40)) lead.status = 'Lost'
  assert.deepEqual(batchProgress(rows).counts, { pending: 2, updated: 40, locked: 0 })
})

test('keeps Sheet form answers and hides Meta export metadata from clients', () => {
  const answer = { label: 'Preferred location', value: 'South' }
  const hindiAnswer = { label: 'आपकी_प्रॉपर्टी_कहां_स्थित_है?', value: 'अन्य_शहर' }
  const platform = { label: 'platform', value: 'fb' }
  const fullName = { label: 'Full name', value: 'Sheet test lead' }
  const whatsapp = { label: 'whatsapp_number', value: '+12025550123' }
  assert.deepEqual(
    sheetAnswerFields([
      { label: 'id', value: 'l:10000000000000009' },
      { label: ' Campaign ID ', value: 'c:10000000000000007' },
      { label: 'Ad Set ID', value: 'as:10000000000000008' },
      { label: 'Campaign name', value: 'Internal Meta campaign' },
      { label: 'Created time', value: '2024-11-21T23:31:00-05:00' },
      platform,
      fullName,
      whatsapp,
      answer,
      hindiAnswer,
    ]),
    [platform, fullName, whatsapp, answer, hindiAnswer],
  )
})

test('identifies the lead platform from an existing Sheet row without exposing raw fields in lists', () => {
  const row = {
    _id: '123',
    source: 'Google Sheets',
    sheetFields: [{ label: ' Platform ', value: ' FB ' }],
  }
  for (const role of ['owner', 'client'] as const) {
    assert.deepEqual(leadResponse({ role }, row, undefined, false), {
      _id: '123',
      source: 'Google Sheets',
      sourcePlatform: 'Facebook',
      ...(role === 'client' && { campaign: undefined }),
    })
  }
})

test('reads the calendar date shown on the lead row using the sheet locale', () => {
  const values = [
    ['Lead ID', 'Full name', 'Created time'],
    ['1', 'Offset lead', '2024-11-21T23:31:00-05:00'],
    ['2', 'Formatted lead', '06/11/2024 13:45:00'],
    ['3', 'Invalid date', '31/02/2024'],
    ['4', 'Missing date', ''],
  ]
  assert.deepEqual(
    parseSheetRows(values, 'en_IN').leads.map((lead) => lead.leadReceivedOn),
    ['2024-11-21', '2024-11-06', null, null],
  )
  assert.equal(parseSheetRows(values, 'en_US').leads[1].leadReceivedOn, '2024-06-11')
  assert.deepEqual(
    parseSheetRows(values, 'en_IN').leads.map((lead) => lead.sheetReceivedTime),
    ['23:31:00-05:00', '13:45:00', undefined, undefined],
  )
})

test('renders lead summaries with campaign totals, mobile styles and an inline hero', async () => {
  const rows = Array.from({ length: 22 }, (_, index) => ({
    id: 'lead-' + index,
    campaign: index < 15 ? 'Delhi & NCR' : 'Metro',
    tab: 'New leads',
    name: index === 0 ? '<Client>' : 'Lead ' + index,
    received: '2026-12-03 10:30',
  }))
  const email = leadDigestContent('workspace', 'batch', rows)
  assert.equal(email.subject, '22 new leads across 2 campaigns')
  assert.match(email.text, /Delhi & NCR · 15/)
  assert.match(email.text, /Metro · 7/)
  assert.match(email.html, /Delhi &amp; NCR/)
  assert.match(email.html, /Showing 20 of 22/)
  assert.match(email.html, /@media only screen and \(max-width:580px\)/)
  assert.match(email.html, new RegExp('cid:' + email.attachments[0].cid))
  assert.match(email.html, /&lt;Client&gt;/)
  assert.doesNotMatch(email.html, /<Client>/)
  assert.equal((email.html.match(/>View Lead</g) ?? []).length, 20)
  assert.match(email.html, /batch=batch/)
  assert.match(email.html, /view=Support/)
  const transport = nodemailer.createTransport({ streamTransport: true, buffer: true })
  const message = await transport.sendMail({
    from: 'crm@example.test',
    to: 'client@example.test',
    ...email,
  })
  const mime = String(message.message)
  assert.match(mime, /multipart\/related/)
  assert.ok(mime.includes('Content-ID: <' + email.attachments[0].cid + '>'))
  assert.match(mime, /Content-Disposition: inline/)
})

test('checks signed bytes and rejects tampered webhook bodies', () => {
  const raw = Buffer.from('{"object":"page"}')
  const key = 'synthetic-key'
  const signature = 'sha256=' + createHmac('sha256', key).update(raw).digest('hex')
  assert.equal(validSignature(raw, signature, key), true)
  assert.equal(validSignature(Buffer.concat([raw, Buffer.from(' ')]), signature, key), false)
  assert.equal(validSignature(raw, '', key), false)
})
test('checks opt-out, template consent and the exact customer service boundary', () => {
  const now = Date.now()
  assert.ok(messagingError('opted_out', new Date(now), true, now))
  assert.ok(messagingError('unknown', new Date(now), true, now))
  assert.equal(messagingError('granted', undefined, true, now), undefined)
  assert.equal(messagingError('unknown', new Date(now - 86399999), false, now), undefined)
  assert.ok(messagingError('unknown', new Date(now - 86400000), false, now))
})
test('normalizes provider leads without inferring consent', () => {
  const answers = {
    first_name: ['Mira'],
    last_name: ['Patel'],
    phone_number: ['+1 (202) 555-0136'],
    question: ['A custom answer'],
  }
  const lead = normalizeLead(answers, '123')
  assert.equal(lead.name, 'Mira Patel')
  assert.equal(lead.phone, '+12025550136')
  assert.deepEqual(lead.answers, answers)
  assert.equal(normalizeLead({ phone_number: ['02012345'] }, '123').phone, undefined)
})
test('does not move message receipts backwards', () => {
  assert.equal(canApplyStatus('read', 'delivered'), false)
  assert.equal(canApplyStatus('delivered', 'failed'), false)
  assert.equal(canApplyStatus('unknown', 'sent'), true)
  assert.equal(canApplyStatus('failed', 'read'), true)
})
test('hashes password and encrypts credentials with authenticated encryption', () => {
  const password = 'synthetic-password-123'
  assert.equal(validPassword(password, passwordHash(password)), true)
  assert.equal(validPassword('unrelated-password', passwordHash(password)), false)
  process.env.CREDENTIAL_KEY = Buffer.alloc(32, 42).toString('base64')
  assert.equal(unseal(seal('synthetic-credential')), 'synthetic-credential')
})
test('reads and sorts numbered template variables', () => {
  assert.deepEqual(variablesIn('Hi {{2}}, {{1}} and {{2}}'), [1, 2])
  assert.deepEqual(variablesIn('Hi customer'), [])
})
test('verifies webhook subscriptions and rejects invalid signatures over HTTP', async () => {
  process.env.META_WEBHOOK_TOKEN = 'test-verify'
  process.env.META_APP_SECRET = 'test-secret'
  const server = createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const endpoint = 'http://127.0.0.1:' + address.port + '/api/v1/webhooks/facebook'
  try {
    const verified = await fetch(
      endpoint + '?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=123',
    )
    assert.equal(verified.status, 200)
    assert.equal(await verified.text(), '123')
    const rejected = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'invalid' },
      body: '{"object":"page","entry":[]}',
    })
    assert.equal(rejected.status, 401)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
test(
  'registration, sessions, lead isolation, duplicate IDs and automation cancellation',
  { skip: !process.env.TEST_MYSQL_URL },
  async (t) => {
    const dbName = 'relay_test_' + Date.now()
    process.env.ACCESS_SECRET = 'synthetic-test-secret-only'
    process.env.LOCAL_SKIP_EMAIL = 'true'
    const databaseUrl = new URL(process.env.TEST_MYSQL_URL!)
    const databaseAdmin = await mysql.createConnection(databaseUrl.toString())
    await databaseAdmin.query('CREATE DATABASE ' + dbName)
    databaseUrl.pathname = '/' + dbName
    await connectDatabase(models, databaseUrl.toString())
    await prepareSheetConnections()
    const server = createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const origin = 'http://127.0.0.1:' + address.port + '/api/v1'
    async function request(
      path: string,
      options: {
        method?: string
        body?: unknown
        cookies?: string
        workspace?: string
        previewEdit?: boolean
        sessionSlot?: string
      } = {},
    ) {
      return fetch(origin + path, {
        method: options.method,
        headers: {
          ...(options.body !== undefined && { 'content-type': 'application/json' }),
          ...(options.cookies && { cookie: options.cookies }),
          ...(options.workspace && { 'x-workspace-id': options.workspace }),
          ...(options.previewEdit && { 'x-client-preview-edit': '1' }),
          ...(options.sessionSlot && { 'x-crm-session': options.sessionSlot }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
    }
    const cookieFrom = (headers: Headers) =>
      headers
        .getSetCookie()
        .map((cookie) => cookie.split(';')[0])
        .join('; ')
    async function register(label: string) {
      const body = {
        name: label,
        business: label + ' business',
        email: label.toLowerCase() + '@example.test',
        password: 'synthetic-test-password',
      }
      const result = await request('/auth/register', { method: 'POST', body })
      assert.equal(result.status, 201)
      const loggedIn = await request('/auth/login', { method: 'POST', body })
      assert.equal(loggedIn.status, 200)
      const cookies = cookieFrom(loggedIn.headers)
      const listed = await request('/workspaces', { cookies })
      const { rows, user } = await listed.json()
      return { cookies, workspace: rows[0]._id, userId: user._id }
    }
    try {
      const first = await register('First'),
        second = await register('Second')
      const metaStatus = await request('/integrations/meta/status', first)
      assert.equal(metaStatus.status, metaConfig.configured ? 200 : 503)
      if (!metaConfig.configured) {
        for (const path of [
          '/meta/oauth/start',
          '/meta/oauth/callback',
          '/meta/oauth/result',
          '/meta/connections',
        ]) {
          const response = await request(path, first)
          assert.equal(response.status, 503)
          assert.deepEqual(await response.json(), {
            configured: false,
            error: 'Meta Lead Ads is not configured.',
          })
        }
      }
      assert.deepEqual(
        await metaStatus.json(),
        metaConfig.configured
          ? { configured: true }
          : { configured: false, error: 'Meta Lead Ads is not configured.' },
      )
      assert.equal(
        (await request('/integrations/meta/status', { ...second, workspace: first.workspace }))
          .status,
        403,
      )
      const created = await request('/leads', {
        ...first,
        method: 'POST',
        body: { name: 'Synthetic lead', phone: '+12025550134' },
      })
      assert.equal(created.status, 201)
      const row = await created.json()
      assert.equal((await request('/leads/' + row._id, second)).status, 404)
      assert.equal((await request('/leads', { ...second, workspace: first.workspace })).status, 403)
      await Member.create({ workspaceId: first.workspace, userId: second.userId, role: 'agent' })
      assert.equal(
        (await request('/integrations/meta/status', { ...second, workspace: first.workspace }))
          .status,
        403,
      )
      assert.equal(
        (await request('/leads/' + row._id, { ...second, workspace: first.workspace })).status,
        404,
      )
      assert.equal(
        (
          await request('/leads/' + row._id + '/assign', {
            ...first,
            method: 'POST',
            body: { userId: second.userId },
          })
        ).status,
        200,
      )
      assert.equal(
        (await request('/leads/' + row._id, { ...second, workspace: first.workspace })).status,
        200,
      )
      const third = await register('Third')
      const legacySheet = await SheetConnection.create({
        workspaceId: third.workspace,
        spreadsheetId: 'legacy-sheet',
        sheetId: 1,
        tabName: 'Existing campaign',
        lastAttemptAt: new Date(),
      })
      const legacyLead = await Lead.create({
        workspaceId: third.workspace,
        source: 'Google Sheets',
        externalId: 'legacy-id',
        name: 'Existing lead',
        status: 'Interested',
        sheetFields: [{ label: 'Lead Date', value: '2024-11-20' }],
      })
      await prepareSheetConnections()
      const migrated = await Lead.findById(legacyLead.id).lean()
      assert.equal(migrated?.campaignSheetId, legacySheet.id)
      assert.equal(migrated?.externalId, 'legacy-id')
      assert.equal(migrated?.status, 'Interested')
      assert.equal(migrated?.leadReceivedOn, '2024-11-20')
      await Member.create({ workspaceId: first.workspace, userId: third.userId, role: 'client' })
      await Member.create({ workspaceId: second.workspace, userId: first.userId, role: 'admin' })
      const client = { ...third, workspace: first.workspace }
      const sheets = '/integrations/google-sheets'
      const sheetLink = { url: 'https://docs.google.com/spreadsheets/d/synthetic-sheet/edit#gid=9' }
      process.env.GOOGLE_SHEETS_ADMIN_EMAILS = 'first@example.test'
      const clientAccount = {
        action: 'create',
        email: 'managed-client@example.test',
        name: 'Managed client',
        password: 'synthetic-client-password',
        phone: '+91 98765 43210',
        notificationEmails: [
          'Extra@example.test',
          'extra@example.test',
          'managed-client@example.test',
        ],
      }
      const createClient = { method: 'POST', body: clientAccount }
      assert.equal((await request('/team/clients', { ...client, ...createClient })).status, 403)
      assert.equal((await request('/team/clients', { ...first, ...createClient })).status, 201)
      const signedIn = await request('/auth/login', createClient)
      assert.equal(signedIn.status, 200)
      const managed = { cookies: cookieFrom(signedIn.headers) }
      assert.equal(
        (await request('/leads', { ...managed, workspace: first.workspace })).status,
        200,
      )
      assert.equal(
        (await request('/leads', { ...managed, workspace: second.workspace })).status,
        403,
      )
      const otherWorkspace = { ...first, workspace: second.workspace }
      assert.equal(
        (
          await request('/team/clients', {
            ...otherWorkspace,
            method: 'POST',
            body: { action: 'grant', email: clientAccount.email },
          })
        ).status,
        201,
      )
      assert.equal(
        (await request('/leads', { ...managed, workspace: second.workspace })).status,
        200,
      )
      const managedUser = await User.findOne({ email: clientAccount.email })
      assert.ok(managedUser)
      const managedInFirst = await Member.findOne({
        workspaceId: first.workspace,
        userId: managedUser.id,
      })
      assert.ok(managedInFirst)
      const adminSlot = 'a'.repeat(32)
      const clientSlot = 'b'.repeat(32)
      const loginAdminTab = await request('/auth/login', {
        method: 'POST',
        sessionSlot: adminSlot,
        body: { email: 'first@example.test', password: 'synthetic-test-password' },
      })
      const loginClientTab = await request('/auth/login', {
        ...createClient,
        sessionSlot: clientSlot,
      })
      assert.equal(loginAdminTab.headers.get('x-crm-session-started'), '1')
      assert.equal(loginClientTab.headers.get('x-crm-session-started'), '1')
      const adminTabCookies = cookieFrom(loginAdminTab.headers)
      assert.match(adminTabCookies, new RegExp('access_' + adminSlot + '='))
      const clientTabCookies = cookieFrom(loginClientTab.headers)
      assert.match(clientTabCookies, new RegExp('access_' + clientSlot + '='))
      const sharedBrowser = {
        cookies: [adminTabCookies, clientTabCookies, first.cookies].join('; '),
      }
      const adminTab = { ...sharedBrowser, sessionSlot: adminSlot, workspace: first.workspace }
      const clientTab = { ...sharedBrowser, sessionSlot: clientSlot, workspace: first.workspace }
      assert.equal((await (await request('/workspaces', adminTab)).json()).user._id, first.userId)
      assert.equal(
        (await (await request('/workspaces', clientTab)).json()).user._id,
        managedUser.id,
      )
      assert.equal(
        (await request('/workspaces', { ...sharedBrowser, sessionSlot: 'c'.repeat(32) })).status,
        401,
      )
      assert.equal(
        (await request('/workspaces', { ...sharedBrowser, sessionSlot: 'invalid' })).status,
        401,
      )
      const previewPath = '/client-preview/' + managedInFirst.id + '/workspaces'
      assert.equal((await (await request(previewPath, adminTab)).json()).user._id, managedUser.id)
      assert.equal((await (await request('/workspaces', adminTab)).json()).user._id, first.userId)
      assert.equal((await request(previewPath, clientTab)).status, 403)
      const rotatedClient = await request('/auth/refresh', { ...clientTab, method: 'POST' })
      assert.equal(rotatedClient.status, 200)
      const rotatedCookie = cookieFrom(rotatedClient.headers)
      const clientAfterRefresh = {
        ...clientTab,
        cookies: [adminTabCookies, rotatedCookie].join('; '),
      }
      assert.equal(
        (await (await request('/workspaces', clientAfterRefresh)).json()).user._id,
        managedUser.id,
      )
      assert.equal(
        (await request('/auth/logout', { ...clientAfterRefresh, method: 'POST' })).status,
        200,
      )
      assert.equal((await request('/workspaces', clientAfterRefresh)).status, 401)
      assert.equal((await (await request('/workspaces', adminTab)).json()).user._id, first.userId)

      const managedMembership = await Member.findOne({
        userId: managedUser?.id,
        workspaceId: second.workspace,
      })
      assert.ok(managedMembership)
      assert.equal(
        (await request('/team/' + managedMembership.id, { ...otherWorkspace, method: 'DELETE' }))
          .status,
        200,
      )
      assert.equal(
        (await request('/leads', { ...managed, workspace: second.workspace })).status,
        403,
      )
      process.env.GOOGLE_SHEETS_CLIENT_EMAIL = 'synthetic@example.test'
      process.env.GOOGLE_SHEETS_PRIVATE_KEY = generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
        publicKeyEncoding: { format: 'pem', type: 'spki' },
      }).privateKey
      const networkFetch = globalThis.fetch
      let sheetName = 'Sheet test lead'
      let appended = false
      let rotationRows: string[][] = []
      let accessTestRows = false
      let secondSpreadsheet: string | undefined
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input))
        if (url.hostname === 'oauth2.googleapis.com')
          return Response.json({ access_token: 'synthetic', expires_in: 3600 })
        if (url.hostname !== 'sheets.googleapis.com') return networkFetch(input, init)
        if (url.pathname.includes('/values/')) {
          assert.match(decodeURIComponent(url.pathname), /\/values\/'(Leads|Second tab)'$/)
          return Response.json({
            values: [
              ['id', 'full_name', 'phone_number', 'Preferred location', 'Created time', 'campaign_id'],
              [
                'l:10000000000000009',
                sheetName,
                'p:+1 (202) 555-0123',
                'South',
                '21/11/2024 23:31:00',
                'c:10000000000000007',
              ],
              ...(appended && url.pathname.includes('/synthetic-sheet/')
                ? [['new-lead', 'New sheet row', '+12025550125', 'North']]
                : []),
              ...(url.pathname.includes('/replacement/') &&
              !decodeURIComponent(url.pathname).includes('Second tab')
                ? rotationRows
                : []),
              ...(accessTestRows &&
              url.pathname.includes('/replacement/') &&
              decodeURIComponent(url.pathname).includes('Second tab')
                ? [['private-tab', 'Private tab test lead', '', '', '26/11/2024 11:11:11']]
                : []),
              ...(accessTestRows &&
              secondSpreadsheet &&
              url.pathname.includes('/' + secondSpreadsheet + '/')
                ? [['second-campaign', 'Second campaign test lead', '', '', '26/11/2024 11:12:11']]
                : []),
            ],
          })
        }
        return Response.json({
          properties: { locale: 'en_IN' },
          sheets: [
            { properties: { sheetId: 9, title: 'Leads', index: 0 } },
            { properties: { sheetId: 10, title: 'Second tab', index: 1 } },
          ],
        })
      }
      try {
        const tabLookup = {
          method: 'POST',
          body: { url: sheetLink.url.replace('gid=9', 'gid=10') },
        }
        assert.equal((await request(sheets + '/tabs', { ...client, ...tabLookup })).status, 403)
        const tabs = await request(sheets + '/tabs', { ...first, ...tabLookup })
        assert.equal(tabs.status, 200)
        assert.deepEqual(await tabs.json(), {
          preferredSheetId: 10,
          tabs: [
            { sheetId: 9, title: 'Leads', url: sheetLink.url },
            { sheetId: 10, title: 'Second tab', url: tabLookup.body.url },
          ],
        })
        assert.equal(
          (await request(sheets, { ...second, method: 'POST', body: sheetLink })).status,
          403,
        )
        assert.equal(
          (await request(sheets, { ...client, method: 'POST', body: sheetLink })).status,
          403,
        )
        assert.equal(
          (await request(sheets, { ...first, method: 'POST', body: sheetLink })).status,
          201,
        )
        assert.equal(
          (
            await request(sheets, {
              ...first,
              method: 'POST',
              body: sheetLink,
            })
          ).status,
          409,
        )
        const firstSync = await request(sheets + '/sync', { ...first, method: 'POST' })
        assert.equal(firstSync.status, 200)
        assert.deepEqual(await firstSync.json(), { imported: 1, skipped: 0 })
        const result = await request('/leads?source=Google%20Sheets', client)
        const { rows } = await result.json()
        assert.equal(rows.length, 1)
        assert.equal(rows[0].phone, '+12025550123')
        assert.equal(rows[0].externalId, undefined)
        assert.equal(rows[0].sheetMetaLeadId, undefined)
        const importedSheetLead = await Lead.findById(rows[0]._id)
        assert.equal(importedSheetLead?.sheetMetaLeadId, '10000000000000009')
        assert.equal(importedSheetLead?.metaLeadId, undefined)
        assert.equal(importedSheetLead?.sheetFeedbackConsent, undefined)
        const historical = await request(
          '/dashboard/overview?source=Google%20Sheets&from=2024-11-21T00:00:00.000Z&to=2024-11-21T23:59:59.999Z',
          client,
        )
        assert.equal(historical.status, 200)
        assert.deepEqual((await historical.json()).dates, [{ _id: '2024-11-21', count: 1 }])
        const importRange = await request('/dashboard/overview?source=Google%20Sheets', client)
        assert.deepEqual((await importRange.json()).dates, [])
        const allDates = await request(
          '/dashboard/overview?allDates=1&source=Google%20Sheets',
          client,
        )
        const allReport = await allDates.json()
        assert.deepEqual(allReport.dates, [{ _id: '2024-11-21', count: 1 }])
        assert.equal(allReport.recent.length, 1)
        assert.equal(allReport.recent[0].sheetMetaLeadId, undefined)
        const settings = await (await request(sheets, first)).json()
        assert.equal(settings.connections[0].url, sheetLink.url)
        const path = '/leads/' + rows[0]._id
        const clientDetail = await request(path, client)
        assert.equal(clientDetail.status, 200)
        const clientLead = (await clientDetail.json()).row
        assert.equal(clientLead.phone, '+12025550123')
        assert.equal(clientLead.externalId, undefined)
        assert.equal(clientLead.sheetMetaLeadId, undefined)
        assert.deepEqual(clientLead.sheetFields.map((field: { label: string }) => field.label), [
          'full_name',
          'phone_number',
          'Preferred location',
        ])
        const adminDetail = await request(path, first)
        assert.equal(adminDetail.status, 200)
        const adminLead = (await adminDetail.json()).row
        assert.equal(adminLead.sheetMetaLeadId, '10000000000000009')
        assert.ok(adminLead.sheetFields.some(({ label }: { label: string }) => label === 'id'))
        assert.ok(
          adminLead.sheetFields.some(({ label }: { label: string }) => label === 'campaign_id'),
        )
        assert.equal((await request(path, second)).status, 404)
        assert.equal(
          (
            await request(path, {
              ...third,
              workspace: second.workspace,
              method: 'PATCH',
              body: { name: 'Denied' },
            })
          ).status,
          403,
        )
        const changed = await request(path + '/status', {
          ...client,
          method: 'PATCH',
          body: { status: 'Interested' },
        })
        assert.equal(changed.status, 200)
        const changedLead = await changed.json()
        assert.equal(changedLead.status, 'Interested')
        assert.equal(changedLead.sheetMetaLeadId, undefined)
        assert.deepEqual(changedLead.sheetFields, clientLead.sheetFields)
        assert.equal(
          (
            await request(path + '/notes', {
              ...client,
              method: 'POST',
              body: { text: 'Client note' },
            })
          ).status,
          201,
        )
        const task = {
          leadId: rows[0]._id,
          description: 'Client callback',
          dueAt: new Date(Date.now() + 3600_000).toISOString(),
        }
        assert.equal(
          (await request('/followups', { ...client, method: 'POST', body: task })).status,
          201,
        )
        assert.equal(
          (await request('/followups', { ...second, method: 'POST', body: task })).status,
          404,
        )
        sheetName = 'Changed in Google Sheets'
        const retry = await request(sheets + '/sync', { ...first, method: 'POST' })
        assert.deepEqual(await retry.json(), { imported: 0, updated: 1, skipped: 0 })
        const stored = await (await request(path, first)).json()
        assert.equal(stored.row.status, 'Interested')
        assert.equal(stored.row.name, 'Sheet test lead')
        assert.equal(stored.notes[0].text, 'Client note')
        assert.ok(
          stored.row.sheetFields.some(
            (field: { label: string; value: string }) =>
              field.label === 'Preferred location' && field.value === 'South',
          ),
        )

        for (const campaignName of ['Second campaign', 'Third campaign']) {
          const url =
            campaignName === 'Second campaign'
              ? sheetLink.url.replace('gid=9', 'gid=10')
              : sheetLink.url
          assert.equal(
            (
              await request(sheets, {
                ...first,
                method: 'POST',
                body: { url, campaignName, importNow: campaignName === 'Second campaign' },
              })
            ).status,
            201,
          )
        }
        const list = await (await request('/campaign-sheets', client)).json()
        assert.equal(list.length, 3)
        const duplicate = await (
          await request('/dashboard/overview?allDates=1&campaignSheetId=' + list[1]._id, client)
        ).json()
        assert.equal(duplicate.recent[0].campaignSheetName, 'Second campaign')
        const initialAlert = await (
          await request('/notifications?category=new-leads', client)
        ).json()
        assert.equal(
          initialAlert.rows.filter(
            (alert: { leadId?: string }) => alert.leadId === duplicate.recent[0]._id,
          ).length,
          1,
        )
        const initialDigest = await LeadDigest.findOne({
          workspaceId: first.workspace,
          userId: client.userId,
          leadIds: duplicate.recent[0]._id,
          status: 'pending',
        })
        assert.ok(initialDigest?.availableAt && initialDigest.availableAt <= new Date())
        assert.deepEqual(duplicate.dates, [{ _id: '2024-11-21', count: 1 }])
        assert.ok(list.every((entry: { spreadsheetId?: string }) => !entry.spreadsheetId))
        assert.equal((await (await request('/campaign-sheets', second)).json()).length, 0)
        const imported = await request(sheets + '/sync', { ...client, method: 'POST' })
        assert.deepEqual(await imported.json(), { imported: 1, skipped: 0 })
        const combined = await (await request('/leads?source=Google%20Sheets', client)).json()
        assert.equal(combined.total, 3)
        assert.equal(
          new Set(combined.rows.map((lead: { campaignSheetId: string }) => lead.campaignSheetId))
            .size,
          3,
        )
        const filtered = await (
          await request('/dashboard/overview?allDates=1&campaignSheetId=' + list[1]._id, client)
        ).json()
        assert.equal(filtered.recent.length, 1)
        assert.equal(filtered.recent[0].campaignSheetName, 'Second campaign')

        appended = true
        await SheetConnection.updateOne(
          { _id: list[0]._id },
          { lastAttemptAt: new Date(Date.now() - 30_000) },
        )
        await syncDueSheets((message) => assert.fail(message))
        const notYetDue = await (
          await request('/leads?campaignSheetId=' + list[0]._id, client)
        ).json()
        assert.equal(notYetDue.total, 1)
        await SheetConnection.updateOne(
          { _id: list[0]._id },
          { lastAttemptAt: new Date(Date.now() - 61_000) },
        )
        await syncDueSheets((message) => assert.fail(message))
        const refreshed = await (
          await request('/leads?campaignSheetId=' + list[0]._id, client)
        ).json()
        assert.equal(refreshed.total, 2)
        assert.ok(refreshed.rows.some((lead: { name: string }) => lead.name === 'New sheet row'))

        const firstClient = await Member.findOne({
          userId: third.userId,
          workspaceId: first.workspace,
        })
        const secondClient = await Member.findOne({
          userId: managedUser!.id,
          workspaceId: first.workspace,
        })
        assert.ok(firstClient && secondClient)
        const setCampaigns = (memberId: string, campaignSheetIds: string[] | null) =>
          request('/team/clients/' + memberId, {
            ...first,
            method: 'PATCH',
            body: { campaignSheetIds },
          })
        assert.equal((await setCampaigns(firstClient.id, [legacySheet.id])).status, 400)
        assert.equal((await setCampaigns(firstClient.id, [list[0]._id, list[1]._id])).status, 200)
        assert.equal((await setCampaigns(secondClient.id, [list[2]._id])).status, 200)
        const profilePath = '/team/clients/' + secondClient.id + '/account'
        const savedProfile = await request(profilePath, first)
        assert.equal(savedProfile.status, 200)
        assert.deepEqual(await savedProfile.json(), {
          name: clientAccount.name,
          email: clientAccount.email,
          phone: '+919876543210',
          notificationEmails: ['extra@example.test'],
        })
        assert.equal((await request(profilePath, client)).status, 403)
        assert.equal(
          (await request('/team/clients/' + firstClient.id + '/account', first)).status,
          403,
        )
        assert.equal(
          (
            await request('/auth/login', {
              method: 'POST',
              body: { email: 'extra@example.test', password: clientAccount.password },
            })
          ).status,
          401,
        )
        const editProfile = (body: Record<string, unknown>) =>
          request(profilePath, { ...first, method: 'PATCH', body })
        assert.equal((await editProfile({ email: 'second@example.test' })).status, 409)
        assert.equal((await editProfile({ notificationEmails: ['invalid'] })).status, 400)
        const retainedLead = await Lead.findOne({
          campaignSheetId: list[2]._id,
          archivedAt: null,
        }).lean()
        assert.ok(retainedLead)
        assert.equal((await editProfile({ name: 'Corrected client name' })).status, 200)
        assert.equal((await request('/workspaces', managed)).status, 200)
        const newCredentials = {
          email: 'corrected@example.test',
          password: 'new-synthetic-password',
        }
        assert.equal(
          (
            await editProfile({
              ...newCredentials,
              phone: '9876543211',
              notificationEmails: ['notify-new@example.test'],
            })
          ).status,
          200,
        )
        assert.equal((await request('/workspaces', managed)).status, 401)
        assert.equal((await request('/auth/login', createClient)).status, 401)
        const updatedLogin = await request('/auth/login', { method: 'POST', body: newCredentials })
        assert.equal(updatedLogin.status, 200)
        managed.cookies = cookieFrom(updatedLogin.headers)
        const updatedProfile = await (await request(profilePath, first)).json()
        assert.deepEqual(updatedProfile, {
          name: 'Corrected client name',
          email: newCredentials.email,
          phone: '9876543211',
          notificationEmails: ['notify-new@example.test'],
        })
        assert.equal(
          (await (await request('/workspaces', managed)).json()).user._id,
          managedUser!.id,
        )
        assert.deepEqual((await Member.findById(secondClient.id))?.campaignSheetIds, [list[2]._id])
        assert.deepEqual(await Lead.findById(retainedLead._id).lean(), retainedLead)

        assert.equal((await (await request('/campaign-sheets', client)).json()).length, 2)
        const replacementUrl = 'https://docs.google.com/spreadsheets/d/replacement/edit#gid=9'
        const replace = (url: string) =>
          request(sheets + '/' + list[0]._id, { ...first, method: 'PATCH', body: { url } })
        assert.equal((await replace(replacementUrl.replace('gid=9', 'gid=99'))).status, 422)
        assert.equal((await request(path, client)).status, 200)
        sheetName = 'Replacement lead with the same Lead ID'
        const replacement = await replace(replacementUrl)
        assert.equal(replacement.status, 200)
        assert.deepEqual(await replacement.json(), { imported: 1, skipped: 0 })
        assert.equal((await request(path, client)).status, 404)
        assert.ok((await Lead.findById(rows[0]._id))?.archivedAt)
        assert.equal((await FollowUp.findOne({ leadId: rows[0]._id }))?.status, 'cancelled')
        const replaced = await (
          await request('/leads?campaignSheetId=' + list[0]._id, client)
        ).json()
        assert.equal(replaced.total, 1)
        assert.equal(replaced.rows[0].name, sheetName)
        const secondCampaign = await (
          await request('/leads?campaignSheetId=' + list[1]._id, client)
        ).json()
        assert.equal(secondCampaign.total, 1)
        const replacementSync = await request(sheets + '/sync', {
          ...client,
          method: 'POST',
          body: { campaignSheetId: list[0]._id },
        })
        assert.deepEqual(await replacementSync.json(), { imported: 0, skipped: 0 })
        const otherClient = { ...managed, workspace: first.workspace }
        assert.equal((await (await request('/campaign-sheets', otherClient)).json()).length, 1)
        const firstPreview = '/client-preview/' + firstClient.id
        const secondPreview = '/client-preview/' + secondClient.id
        assert.equal((await request(firstPreview + '/workspaces', client)).status, 403)
        assert.equal((await request(firstPreview + '/leads', otherClient)).status, 403)
        assert.equal(
          (await request(firstPreview + '/leads', { ...first, workspace: second.workspace }))
            .status,
          404,
        )
        const profile = await (await request(firstPreview + '/workspaces', first)).json()
        assert.equal(profile.user._id, client.userId)
        assert.equal(profile.canAdministerSheets, false)
        assert.equal(profile.rows[0].role, 'client')
        const leadTotals = await Promise.all(
          [firstPreview, secondPreview, ''].map(async (prefix) => {
            const response = await request(prefix + '/leads?source=Google%20Sheets', first)
            assert.equal(response.status, 200)
            return (await response.json()).total
          }),
        )
        assert.deepEqual(leadTotals, [2, 1, 3])
        const previewNote = { method: 'POST', body: { text: 'Admin preview note' } }
        const replacementLead = '/leads/' + replaced.rows[0]._id
        assert.equal(
          (await request(firstPreview + replacementLead + '/notes', { ...first, ...previewNote }))
            .status,
          403,
        )
        assert.equal(
          (
            await request(secondPreview + replacementLead + '/notes', {
              ...first,
              ...previewNote,
              previewEdit: true,
            })
          ).status,
          404,
        )
        const addedNote = await request(firstPreview + replacementLead + '/notes', {
          ...first,
          ...previewNote,
          previewEdit: true,
        })
        assert.equal(addedNote.status, 201)
        assert.equal((await addedNote.json()).authorId, first.userId)
        const edited = await request(firstPreview + replacementLead, {
          ...first,
          method: 'PATCH',
          body: { name: 'Edited from client dashboard' },
          previewEdit: true,
        })
        assert.equal(edited.status, 200)
        assert.equal(
          (await (await request(replacementLead, client)).json()).row.name,
          'Edited from client dashboard',
        )
        const readConnection = async () => {
          const settings = await (await request(sheets, first)).json()
          return settings.connections.find((row: { _id: string }) => row._id === list[0]._id)
        }
        const updateTabs = (sheetIds: number[], revision: string, actor = first) =>
          request(sheets + '/' + list[0]._id + '/tabs', {
            ...actor,
            method: 'PATCH',
            body: { sheetIds, revision },
          })
        const single = await readConnection()
        assert.equal((await updateTabs([9, 10], single.tabRevision, client)).status, 403)
        const addedTab = await updateTabs([9, 10], single.tabRevision)
        assert.equal(addedTab.status, 200)
        assert.deepEqual(await addedTab.json(), { imported: 1, skipped: 0 })
        const both = await readConnection()
        assert.deepEqual(
          both.tabs.map((tab: { sheetId: number }) => tab.sheetId),
          [9, 10],
        )
        const bothTabs = await (
          await request('/leads?campaignSheetId=' + list[0]._id, client)
        ).json()
        assert.equal(bothTabs.total, 2)
        assert.equal((await request(replacementLead, client)).status, 200)
        sheetName = 'Updated sheet field on both selected tabs'
        const multiSync = await request(sheets + '/sync', {
          ...client,
          method: 'POST',
          body: { campaignSheetId: list[0]._id },
        })
        assert.deepEqual(await multiSync.json(), { imported: 0, updated: 2, skipped: 0 })
        assert.equal((await readConnection()).lastChangeUpdated, 2)
        assert.equal((await updateTabs([10], single.tabRevision)).status, 409)
        const reselection = await updateTabs([9], both.tabRevision)
        assert.equal(reselection.status, 200)
        assert.deepEqual(await reselection.json(), { imported: 0, skipped: 0 })
        assert.equal((await request(replacementLead, client)).status, 200)
        assert.equal(
          (await (await request('/leads?campaignSheetId=' + list[0]._id, client)).json()).total,
          1,
        )

        const teamMembers: string[] = []
        const teammateSessions: { workspace: string; cookies: string }[] = []
        for (const suffix of ['one', 'two']) {
          const body = {
            name: 'Teammate ' + suffix,
            email: 'teammate-' + suffix + '@example.test',
            password: 'synthetic-team-password',
          }
          assert.equal(
            (await request('/team/members', { ...client, method: 'POST', body })).status,
            201,
          )
          const login = await request('/auth/login', { method: 'POST', body })
          assert.equal(login.status, 200)
          const teammate = { workspace: first.workspace, cookies: cookieFrom(login.headers) }
          const profile = await (await request('/workspaces', teammate)).json()
          assert.equal(profile.rows[0].teamMember, true)
          assert.equal(profile.rows[0].campaignRestricted, true)
          assert.equal(
            (await request('/team/members', { ...teammate, method: 'POST', body })).status,
            403,
          )
          assert.equal((await (await request('/campaign-sheets', teammate)).json()).length, 2)
          assert.equal((await request(replacementLead, teammate)).status, 200)
          teamMembers.push(profile.user._id)
          teammateSessions.push(teammate)
        }
        rotationRows = ['one', 'two', 'three'].map((entry) => [
          'rotation-' + entry,
          'Rotation lead ' + entry,
          '',
          '',
          '25/11/2024 14:23:16',
        ])
        const syncRotation = () =>
          request(sheets + '/sync', {
            ...client,
            method: 'POST',
            body: { campaignSheetId: list[0]._id },
          })
        assert.deepEqual(await (await syncRotation()).json(), { imported: 3, skipped: 0 })
        assert.deepEqual(await (await syncRotation()).json(), { imported: 0, skipped: 0 })
        const assigned = await Lead.find({
          workspaceId: first.workspace,
          campaignSheetId: list[0]._id,
          name: /^Rotation lead/,
        })
        const assignments = new Map(assigned.map((lead) => [lead.name, lead.assignedTo]))
        assert.equal(assignments.get('Rotation lead one'), teamMembers[0])
        assert.equal(assignments.get('Rotation lead two'), teamMembers[1])
        assert.equal(assignments.get('Rotation lead three'), teamMembers[0])
        assert.ok(assigned.every((lead) => lead.sheetReceivedTime === '14:23:16'))

        const tabState = await readConnection()
        assert.equal((await updateTabs([9, 10], tabState.tabRevision)).status, 200)
        const tabGrant = await request('/team/clients/' + firstClient.id, {
          ...first,
          method: 'PATCH',
          body: {
            campaignSheetIds: [list[0]._id, list[1]._id],
            campaignTabs: [{ campaignSheetId: list[0]._id, tabIds: [9] }],
          },
        })
        assert.equal(tabGrant.status, 200)
        await Member.updateOne({ _id: firstClient._id }, { leadEmailEnabled: false })
        assert.deepEqual(await (await request('/notification-settings', client)).json(), {
          leadEmailEnabled: true,
        })
        const teammateMember = await Member.findOne({
          workspaceId: first.workspace,
          userId: teamMembers[0],
        })
        assert.ok(teammateMember)
        const preferencesPath = '/team/members/' + teammateMember.id + '/notifications'
        const enableTeamEmails = { method: 'PATCH', body: { leadEmailEnabled: true } }
        assert.equal(
          (await request(preferencesPath, { ...teammateSessions[0], ...enableTeamEmails })).status,
          403,
        )
        assert.equal(
          (await request(preferencesPath, { ...otherClient, ...enableTeamEmails })).status,
          404,
        )
        assert.equal(
          (await request(preferencesPath, { ...client, ...enableTeamEmails })).status,
          200,
        )
        assert.deepEqual(
          await (await request('/notification-settings', teammateSessions[0])).json(),
          { leadEmailEnabled: true },
        )
        assert.deepEqual(
          await (await request('/notification-settings', teammateSessions[1])).json(),
          { leadEmailEnabled: false },
        )
        const earlierDigest = await LeadDigest.findOne({
          workspaceId: first.workspace,
          userId: client.userId,
          leadIds: assigned[0].id,
        })
        assert.ok(earlierDigest)
        assert.equal(
          await LeadDigest.countDocuments({
            workspaceId: first.workspace,
            batchId: earlierDigest.batchId,
            userId: { $in: teamMembers },
          }),
          0,
        )
        await LeadDigest.updateMany(
          { workspaceId: first.workspace, status: 'pending' },
          { status: 'skipped' },
        )
        const privateTabList = await (await request('/campaign-sheets', client)).json()
        assert.deepEqual(
          privateTabList.find((sheet: { _id: string }) => sheet._id === list[0]._id).tabs,
          [{ sheetId: 9, title: 'Leads' }],
        )
        const secondSheet = await SheetConnection.findById(list[1]._id)
        assert.ok(secondSheet?.spreadsheetId)
        secondSpreadsheet = secondSheet.spreadsheetId
        appended = false
        accessTestRows = true
        rotationRows.push(
          ...Array.from({ length: 10 }, (_, index) => [
            'batch-lead-' + index,
            'Batch lead ' + index,
            '',
            '',
            '26/11/2024 13:45:00',
          ]),
        )
        const batchSync = () => request(sheets + '/sync', { ...client, method: 'POST' })
        let digestWakeups = 0
        registerLeadDigestDispatcher(() => {
          digestWakeups++
        })
        try {
          assert.equal((await (await batchSync()).json()).imported, 11)
          assert.equal(digestWakeups, 1)
        } finally {
          registerLeadDigestDispatcher()
        }
        const batchLeads = await Lead.find({ workspaceId: first.workspace, name: /^Batch lead/ })
        assert.equal(batchLeads.length, 10)
        for (const userId of teamMembers)
          assert.equal(batchLeads.filter((lead) => lead.assignedTo === userId).length, 5)
        const privateLead = await Lead.findOne({
          workspaceId: first.workspace,
          name: 'Private tab test lead',
        })
        assert.ok(privateLead)
        assert.equal((await request('/leads/' + privateLead.id, client)).status, 404)
        assert.equal((await request('/leads/' + privateLead.id, teammateSessions[0])).status, 404)
        assert.equal((await request('/leads/' + privateLead.id, first)).status, 200)

        const digests = await LeadDigest.find({
          workspaceId: first.workspace,
          leadIds: { $in: batchLeads.map((lead) => lead.id) },
        })
        assert.equal(digests.length, 2)
        const ownerDigest = digests.find((digest) => digest.userId === client.userId)
        const teammateDigest = digests.find((digest) => digest.userId === teamMembers[0])
        assert.ok(ownerDigest && teammateDigest)
        assert.equal(ownerDigest.batchId, teammateDigest.batchId)
        assert.equal(ownerDigest.leadIds?.length, 11)
        assert.ok([5, 6].includes(teammateDigest.leadIds?.length ?? 0))
        assert.ok(ownerDigest.availableAt && ownerDigest.availableAt.getTime() <= Date.now())
        const batchPath = '/leads?batch=' + ownerDigest.batchId
        assert.equal((await (await request(batchPath, client)).json()).total, 11)
        const notifications = async (user: { workspace: string; cookies: string } = client) =>
          await (await request('/notifications', user)).json()
        const inbox = await notifications()
        const newAlerts = inbox.rows.filter(
          (alert: { batchId: string }) => alert.batchId === ownerDigest.batchId,
        )
        assert.equal(newAlerts.length, 11)
        const firstUnread = inbox.unread
        assert.ok(firstUnread > 1)
        const readOne = await request('/notifications/' + newAlerts[0]._id, {
          ...client,
          method: 'PATCH',
          body: { read: true },
        })
        assert.equal(readOne.status, 200)
        const updatedInbox = await notifications()
        assert.equal(updatedInbox.unread, firstUnread - 1)
        assert.equal(
          updatedInbox.rows.find((item: { _id: string }) => item._id === newAlerts[1]._id).read,
          false,
        )
        const readPage = await (
          await request('/notifications?status=read&category=new-leads&limit=1&page=9', client)
        ).json()
        assert.equal(readPage.page, 1)
        assert.equal(readPage.unread, firstUnread - 1)
        assert.equal(readPage.rows[0]._id, newAlerts[0]._id)
        const searched = await (
          await request('/notifications?q=Batch%20lead&limit=5', client)
        ).json()
        assert.equal(searched.total, 10)
        assert.equal(searched.rows.length, 5)

        assert.equal(
          (await notifications(teammateSessions[0])).rows.filter(
            (alert: { batchId: string }) => alert.batchId === ownerDigest.batchId,
          ).length,
          teammateDigest.leadIds?.length,
        )
        assert.equal(
          (await request('/notifications/read-all', { ...client, method: 'PATCH' })).status,
          200,
        )
        assert.equal((await notifications()).unread, 0)
        const selected = newAlerts.slice(0, 2).map((alert: { _id: string }) => alert._id)
        assert.equal(
          (
            await request('/notifications/' + selected[0], {
              ...client,
              method: 'PATCH',
              body: { read: false },
            })
          ).status,
          200,
        )
        assert.equal((await notifications()).unread, 1)
        const deleteSelected = (user: (typeof teammateSessions)[number] | typeof client) =>
          request('/notifications', {
            ...user,
            method: 'DELETE',
            body: { ids: selected },
          })
        assert.equal((await deleteSelected(teammateSessions[0])).status, 200)
        assert.equal((await notifications()).unread, 1)
        assert.equal((await deleteSelected(client)).status, 200)
        const afterDelete = await notifications()
        assert.equal(afterDelete.total, inbox.total - 2)
        assert.equal(afterDelete.unread, 0)
        assert.equal((await (await request(batchPath, client)).json()).total, 11)
        const digestCount = await LeadDigest.countDocuments({ workspaceId: first.workspace })
        assert.equal((await (await batchSync()).json()).imported, 0)
        assert.equal(await LeadDigest.countDocuments({ workspaceId: first.workspace }), digestCount)
        assert.equal((await notifications()).total, afterDelete.total)

        await User.updateOne(
          { _id: third.userId },
          {
            notificationEmails: ['extra-one@example.test', 'extra-two@example.test'],
          },
        )
        const sent: { to: string; subject: string; html: string }[] = []
        let deferred = false
        const transport = mock.method(nodemailer, 'createTransport', () => ({
          sendMail: async (mail: (typeof sent)[number]) => {
            if (mail.to === 'extra-two@example.test' && !deferred) {
              deferred = true
              throw Object.assign(new Error('Synthetic temporary SMTP refusal'), {
                responseCode: 450,
              })
            }
            sent.push(mail)
          },
        }))
        const testSmtp = {
          SMTP_HOST: 'smtp.example.test',
          SMTP_FROM: 'crm@example.test',
          SMTP_USER: 'synthetic-user',
          SMTP_PASSWORD: 'synthetic-secret',
        }
        const savedSmtp = new Map(Object.keys(testSmtp).map((key) => [key, process.env[key]]))
        try {
          Object.assign(process.env, testSmtp)
          const failures: string[] = []
          await flushLeadDigests((message) => failures.push(message))
          assert.equal(failures.length, 1)
          assert.equal(sent.length, 3)
          await LeadDigest.updateOne({ _id: ownerDigest._id }, { availableAt: new Date(0) })
          await flushLeadDigests((message) => assert.fail(message))
          await flushLeadDigests((message) => assert.fail(message))
          assert.deepEqual(sent.map((mail) => mail.to).sort(), [
            'extra-one@example.test',
            'extra-two@example.test',
            'teammate-one@example.test',
            'third@example.test',
          ])
          for (const email of sent.filter((mail) => mail.to.startsWith('extra-'))) {
            assert.equal(email.subject, '11 new leads across 2 campaigns')
            assert.doesNotMatch(email.html, /Private tab test lead/)
          }
          const ownerEmail = sent.find((mail) => mail.to === 'third@example.test')
          assert.ok(ownerEmail)
          assert.equal(ownerEmail.subject, '11 new leads across 2 campaigns')
          assert.doesNotMatch(ownerEmail.html, /Private tab test lead/)
          const teamEmail = sent.find((mail) => mail.to === 'teammate-one@example.test')
          assert.ok(teamEmail)
          assert.match(teamEmail.subject, /^[56] new leads/)
          assert.equal(await LeadDigest.countDocuments({ status: 'sent' }), 2)
        } finally {
          transport.mock.restore()
          for (const [key, value] of savedSmtp) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
          }
        }

        const tabsBeforeRevoke = await readConnection()
        assert.equal((await updateTabs([10], tabsBeforeRevoke.tabRevision)).status, 200)
        const afterTabRemoval = await (await request('/campaign-sheets', client)).json()
        assert.deepEqual(
          afterTabRemoval.find((sheet: { _id: string }) => sheet._id === list[0]._id).tabs,
          [],
        )
        const tabsBeforeRestore = await readConnection()
        assert.equal((await updateTabs([9, 10], tabsBeforeRestore.tabRevision)).status, 200)
        const afterTabRestore = await (await request('/campaign-sheets', client)).json()
        assert.deepEqual(
          afterTabRestore.find((sheet: { _id: string }) => sheet._id === list[0]._id).tabs,
          [],
        )

        const support = '/support/' + firstClient.id + '/messages'
        const issue = { method: 'POST', body: { text: 'Need help with my campaign sheet' } }
        assert.equal((await request(support, otherClient)).status, 404)
        assert.equal((await request(support, { ...otherClient, ...issue })).status, 404)
        assert.equal((await request(firstPreview + support, first)).status, 404)
        assert.equal((await request(support, { ...client, ...issue })).status, 201)
        const pending = await (await request('/support', first)).json()
        assert.equal(pending.rows.length, 1)
        assert.equal(pending.rows[0].clientId, firstClient.id)
        assert.equal(pending.rows[0].needsReply, true)
        assert.equal(
          (
            await request(support, {
              ...first,
              method: 'POST',
              body: { text: 'I can check that for you.' },
            })
          ).status,
          201,
        )
        const replied = await (await request('/support', first)).json()
        assert.equal(replied.rows[0].needsReply, false)
        const chat = await (await request(support, client)).json()
        assert.deepEqual(
          chat.rows.map((row: { sender: string }) => row.sender),
          ['client', 'admin'],
        )
        const earlier = await (
          await request(support + '?before=' + chat.rows[1]._id, client)
        ).json()
        assert.deepEqual(
          earlier.rows.map((row: { sender: string }) => row.sender),
          ['client'],
        )
        assert.equal(
          (await (await request('/leads?campaignSheetId=' + list[0]._id, otherClient)).json())
            .total,
          0,
        )
        assert.equal((await request(path, otherClient)).status, 404)
        assert.equal((await request('/followups', otherClient)).status, 200)
        assert.equal(
          (
            await request(sheets + '/sync', {
              ...otherClient,
              method: 'POST',
              body: { campaignSheetId: list[0]._id },
            })
          ).status,
          404,
        )
        assert.equal(
          (await request(sheets + '/' + list[2]._id, { ...otherClient, method: 'DELETE' })).status,
          403,
        )
        assert.equal(
          (await request(sheets + '/' + list[2]._id, { ...first, method: 'DELETE' })).status,
          200,
        )
        assert.equal((await (await request('/leads', otherClient)).json()).total, 0)
        assert.equal((await (await request('/campaign-sheets', otherClient)).json()).length, 0)
        const emptiedPreview = await request(secondPreview + '/leads', first)
        assert.equal(emptiedPreview.status, 200)
        assert.equal((await emptiedPreview.json()).total, 0)
        assert.equal(
          (
            await request('/team/clients/' + firstClient.id + '/account', {
              ...first,
              method: 'DELETE',
            })
          ).status,
          403,
        )
        assert.equal(
          (
            await request('/team/clients/' + secondClient.id + '/account', {
              ...first,
              method: 'DELETE',
            })
          ).status,
          200,
        )
        assert.equal((await request('/workspaces', managed)).status, 401)
        assert.equal((await request(secondPreview + '/workspaces', first)).status, 404)
        assert.equal((await setCampaigns(firstClient.id, null)).status, 200)

        const createdWorkspace = await request('/workspaces', {
          ...first,
          method: 'POST',
          body: { name: 'Delete test' },
        })
        assert.equal(createdWorkspace.status, 201)
        const workspace = (await createdWorkspace.json())._id
        assert.equal(
          (await request('/workspaces/' + workspace, { ...first, workspace, method: 'DELETE' }))
            .status,
          200,
        )
        assert.equal((await request('/leads', { ...first, workspace })).status, 403)
      } finally {
        globalThis.fetch = networkFetch
      }

      const rule = await Automation.create({
        workspaceId: first.workspace,
        trigger: 'lead.status',
        name: 'Reminder',
        action: 'notification',
        enabled: true,
        delay: 30,
      })
      assert.equal(
        (
          await request('/leads/' + row._id + '/status', {
            ...first,
            method: 'PATCH',
            body: { status: 'Interested' },
          })
        ).status,
        200,
      )
      assert.equal(
        await Execution.countDocuments({
          workspaceId: first.workspace,
          automationId: String(rule._id),
          status: 'pending',
        }),
        1,
      )
      assert.equal(
        (
          await request('/automations/' + rule._id, {
            ...first,
            method: 'PATCH',
            body: { enabled: false },
          })
        ).status,
        200,
      )
      assert.equal(
        await Execution.countDocuments({
          workspaceId: first.workspace,
          automationId: String(rule._id),
          status: 'cancelled',
        }),
        1,
      )
      const imported = {
        workspaceId: first.workspace,
        source: 'Facebook',
        externalId: '123',
        name: 'Imported',
      }
      await Lead.create(imported)
      await assert.rejects(() => Lead.create(imported), { code: 11000 })
      await FacebookPage.create({
        workspaceId: first.workspace,
        externalId: '300',
        credential: seal('synthetic-provider-token'),
      })
      await FacebookForm.create({
        workspaceId: first.workspace,
        pageId: '300',
        externalId: '400',
        selected: true,
      })
      await Integration.create({ workspaceId: first.workspace, provider: 'facebook' })
      await Integration.create({
        workspaceId: first.workspace,
        provider: 'whatsapp',
        accountId: '500',
        phoneId: '600',
        credential: seal('synthetic-whatsapp-token'),
      })
      process.env.META_GRAPH_VERSION = 'v27.0'
      async function webhook(provider: string, body: unknown) {
        const bytes = JSON.stringify(body)
        const signature =
          'sha256=' + createHmac('sha256', process.env.META_APP_SECRET!).update(bytes).digest('hex')
        return fetch(origin + '/webhooks/' + provider, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
          body: bytes,
        })
      }
      const event = {
        object: 'page',
        entry: [
          {
            changes: [
              { field: 'leadgen', value: { page_id: '300', form_id: '400', leadgen_id: '700' } },
            ],
          },
        ],
      }
      assert.equal((await webhook('facebook', event)).status, 200)
      assert.equal((await webhook('facebook', event)).status, 200)
      const events = await WebhookEvent.find({ provider: 'facebook', workspaceId: first.workspace })
      assert.equal(events.length, 1)
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (input) => {
        assert.equal(new URL(String(input)).hostname, 'graph.facebook.com')
        return Response.json({
          platform: 'ig',
          field_data: [
            { name: 'full_name', values: ['Meta test lead'] },
            { name: 'phone_number', values: ['+12025550155'] },
          ],
        })
      }
      try {
        await processEvent(String(events[0]._id))
        await processEvent(String(events[0]._id))
      } finally {
        globalThis.fetch = originalFetch
      }
      const importedLead = await Lead.findOne({ workspaceId: first.workspace, externalId: '700' })
      assert.equal(importedLead?.source, 'Instagram')
      assert.equal(importedLead?.consent, 'unknown')
      const inbound = {
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: '600' },
                  messages: [
                    {
                      id: 'wamid.synthetic',
                      from: '12025550155',
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: 'text',
                      text: { body: 'Hello' },
                    },
                  ],
                },
              },
            ],
          },
        ],
      }
      assert.equal((await webhook('whatsapp', inbound)).status, 200)
      assert.equal((await webhook('whatsapp', inbound)).status, 200)
      const receipt = await WebhookEvent.findOne({
        workspaceId: first.workspace,
        provider: 'whatsapp',
      })
      assert.ok(receipt)
      await processEvent(String(receipt._id))
      const inbox = await request('/conversations', first)
      const [conversation] = await inbox.json()
      assert.equal(conversation.unread, 1)
      assert.equal(conversation.lastMessage, 'Hello')
      assert.equal(
        await Message.countDocuments({ workspaceId: first.workspace, direction: 'inbound' }),
        1,
      )
      const send = await request('/conversations/' + conversation._id + '/messages', {
        ...first,
        method: 'POST',
        body: { requestId: '2141159d-3902-46a8-9635-7245c5037781', text: 'Hello from Relay' },
      })
      assert.equal(send.status, 202)
      const sent = await send.json()
      assert.equal(sent.status, 'queued')
      let sends = 0
      globalThis.fetch = async (input, options) => {
        assert.ok(String(input).endsWith('/600/messages'))
        assert.equal(JSON.parse(String(options?.body)).biz_opaque_callback_data, sent._id)
        sends++
        return Response.json({ messages: [{ id: 'wamid.outbound-test' }] })
      }
      try {
        await deliver(sent._id)
        await deliver(sent._id)
      } finally {
        globalThis.fetch = originalFetch
      }
      assert.equal(sends, 1)
      assert.equal((await Message.findById(sent._id))?.status, 'sent')
      const update = {
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: '600' },
                  statuses: [
                    {
                      id: 'wamid.outbound-test',
                      status: 'read',
                      timestamp: String(Math.floor(Date.now() / 1000)),
                    },
                  ],
                },
              },
            ],
          },
        ],
      }
      assert.equal((await webhook('whatsapp', update)).status, 200)
      const statusEvent = await WebhookEvent.findOne({
        workspaceId: first.workspace,
        status: 'pending',
        provider: 'whatsapp',
      })
      assert.ok(statusEvent)
      await processEvent(String(statusEvent._id))
      assert.equal((await Message.findById(sent._id))?.status, 'read')

      await t.test('client batch locks protect lead details until the first 20 are updated', async () => {
        const workspace = String((await Workspace.create({ name: 'Lead batches' }))._id)
        const clientMember = await Member.create({ workspaceId: workspace, userId: third.userId, role: 'client' })
        await Member.create({ workspaceId: workspace, userId: first.userId, role: 'owner' })
        const clientSession = { ...third, workspace }
        const adminSession = { ...first, workspace }
        const leads = await Lead.insertMany(
          Array.from({ length: 42 }, (_, index) => ({
            workspaceId: workspace,
            name: 'Batch lead ' + (index + 1),
            email: 'lead-' + index + '@example.test',
            source: 'Google Sheets',
            status: 'New',
            createdAt: new Date(Date.UTC(2025, 0, 1, 0, index)),
            sheetFields: [{ label: 'Preferred location', value: 'South' }],
          })),
        )
        const next = '/leads/' + leads[20].id
        const list = await (await request('/leads?limit=100', clientSession)).json()
        assert.deepEqual(list.progress, { pending: 20, updated: 0, locked: 22 })
        assert.equal(list.rows.filter((row: { locked?: boolean }) => row.locked).length, 22)
        assert.ok(!JSON.stringify(list).includes('lead-20@example.test'))
        assert.equal((await request(next, clientSession)).status, 423)
        assert.equal((await request(next, adminSession)).status, 200)
        assert.equal(
          (await request(next + '/status', {
            ...clientSession, method: 'PATCH', body: { status: 'Interested' },
          })).status,
          423,
        )
        const exportBefore = await (await request('/leads/export', clientSession)).text()
        assert.ok(!exportBefore.includes('lead-20@example.test'))
        for (const lead of leads.slice(0, 20)) {
          assert.equal(
            (await request('/leads/' + lead.id + '/status', {
              ...clientSession, method: 'PATCH', body: { status: 'Contacted' },
            })).status,
            200,
          )
        }
        const detail = await (await request(next, clientSession)).json()
        assert.equal(detail.row.email, 'lead-20@example.test')
        assert.deepEqual(detail.row.sheetFields, [{ label: 'Preferred location', value: 'South' }])
        assert.equal((await request('/leads/' + leads[40].id, clientSession)).status, 423)
        const progress = await (await request('/team/lead-progress', adminSession)).json()
        assert.deepEqual(progress[clientMember.id], { pending: 20, updated: 20, locked: 2 })
      })

      await t.test('Legacy Meta integration responses omit provider credentials', async () => {
        process.env.META_APP_ID ||= '123'
        const facebook = await FacebookPage.findOne({ workspaceId: first.workspace }).select(
          '+credential',
        )
        const whatsapp = await Integration.findOne({
          workspaceId: first.workspace,
          provider: 'whatsapp',
        }).select('+credential')
        assert.ok(facebook?.credential && whatsapp?.credential)
        const secrets = [
          facebook.credential,
          whatsapp.credential,
          'synthetic-provider-token',
          'synthetic-whatsapp-token',
          'synthetic-legacy-oauth-token',
          process.env.META_APP_SECRET!,
        ]
        const http = globalThis.fetch
        globalThis.fetch = async (input) => {
          const target = new URL(String(input))
          assert.equal(target.origin, 'https://graph.facebook.com')
          if (target.pathname.endsWith('/leadgen_forms'))
            return Response.json({ data: [{ id: '400', name: 'Test form' }] })
          if (target.pathname.endsWith('/oauth/access_token'))
            return Response.json({ access_token: 'synthetic-legacy-oauth-token' })
          if (target.pathname.endsWith('/phone_numbers'))
            return Response.json({ data: [{ id: '600', display_phone_number: '+12025550100' }] })
          if (target.pathname.endsWith('/subscribed_apps')) return Response.json({ success: true })
          throw new Error('Unexpected Graph request')
        }
        async function check(path: string, method = 'GET', body?: object) {
          const response = await http(origin + path, {
            method,
            redirect: 'manual',
            headers: {
              cookie: first.cookies,
              'x-workspace-id': first.workspace,
              ...(body && { 'content-type': 'application/json' }),
            },
            body: body && JSON.stringify(body),
          })
          const wire = (await response.text()) + JSON.stringify([...response.headers])
          for (const secret of secrets)
            assert.ok(!wire.includes(secret), 'Legacy response contains a credential')
          assert.doesNotMatch(
            wire,
            /\b(?:credential|access_token|client_secret|encryptedUserToken|encryptedPageToken)\b/i,
          )
          return response.status
        }
        try {
          for (const path of [
            '/integrations',
            '/integrations/logs',
            '/integrations/facebook/status',
            '/integrations/whatsapp/status',
            '/integrations/facebook/pages',
            '/integrations/facebook/forms?pageId=300',
          ])
            assert.equal(await check(path), 200, path)
          const legacyCallback = await check('/meta/facebook/callback?state=invalid')
          assert.equal(legacyCallback, metaConfig.configured ? 302 : 503)
          const legacyConnect = await check('/integrations/facebook/connect', 'POST')
          assert.equal(
            legacyConnect,
            metaConfig.configured && process.env.PUBLIC_API_ORIGIN ? 200 : 503,
          )
          assert.equal(
            await check('/integrations/facebook/forms', 'POST', {
              pageId: '300',
              formIds: ['400'],
            }),
            200,
          )
          assert.equal(await check('/integrations/facebook/sync', 'POST'), 202)
          assert.equal(
            await check('/integrations/whatsapp/connect', 'POST', {
              code: 'synthetic-code',
              accountId: '500',
              phoneId: '600',
            }),
            200,
          )
          assert.equal(await check('/integrations/facebook/disconnect', 'POST'), 200)
          assert.equal(await check('/integrations/whatsapp/disconnect', 'POST'), 200)
        } finally {
          globalThis.fetch = http
        }
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await disconnectDatabase()
      await databaseAdmin.query('DROP DATABASE ' + dbName)
      await databaseAdmin.end()
    }
  },
)
