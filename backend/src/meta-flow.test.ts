import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import mysql from 'mysql2/promise'
import pino from 'pino'

test(
  'Meta OAuth, management, signed delivery, token health and migration',
  { skip: !process.env.TEST_MYSQL_URL },
  async () => {
    const redirect = 'http://localhost:3000/meta'
    Object.assign(process.env, {
      ACCESS_SECRET: 'meta-flow-test-only',
      CREDENTIAL_KEY: Buffer.alloc(32, 1).toString('base64'),
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64'),
      META_APP_SECRET: 'synthetic-app-secret',
      META_APP_ID: '123',
      META_GRAPH_VERSION: 'v23.0',
      META_WEBHOOK_VERIFY_TOKEN: 'synthetic-verify-secret',
      META_FRONTEND_REDIRECT_URL: redirect,
      META_OAUTH_REDIRECT_URI: 'http://localhost:4000/api/v1/meta/oauth/callback',
      META_AUTO_SYNC: 'true',
      GOOGLE_SHEETS_ADMIN_EMAILS: 'admin@example.test',
      NODE_ENV: 'production',
    })
    const { app, log } = await import('./app.js')
    const { processEvent } = await import('./incoming.js')
    const streamKey = pino.symbols.streamSym
    const logger = log as unknown as Record<symbol, { write: (line: string) => void }>
    const originalStream = logger[streamKey]
    const logs: string[] = []
    logger[streamKey] = {
      write: (line) => {
        logs.push(line)
      },
    }
    const { connectDatabase, disconnectDatabase } = await import('./database.js')
    const {
      models,
      User,
      Member,
      Session,
      Workspace,
      MetaOAuthState,
      MetaConnection,
      MetaPage,
      MetaLeadForm,
      SheetConnection,
      WebhookEvent,
      Notification,
      Lead,
      FacebookPage,
    } = await import('./models.js')
    const { accessToken } = await import('./runtime.js')
    const { encodeMetaState, decodeMetaState, requiredScopes } = await import('./facebook-oauth.js')
    const { checkDueMetaTokens } = await import('./meta-health.js')
    const { migrateMetaCredentials, readFacebookCredential } = await import('./meta-credentials.js')
    const { seal } = await import('./security.js')
    const { metaConfig } = await import('./meta-config.js')
    assert.ok(metaConfig.configured)
    const db = new URL(process.env.TEST_MYSQL_URL!)
    const admin = await mysql.createConnection(db.href)
    const schema = 'meta_flow_' + Date.now()
    const server = createServer(app)
    const http = globalThis.fetch
    try {
      await admin.query('CREATE DATABASE ' + schema)
      db.pathname = '/' + schema
      await connectDatabase(models, db.href)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      assert.ok(address && typeof address !== 'string')
      const origin = 'http://127.0.0.1:' + address.port + '/api/v1'
      const workspace = String((await Workspace.create({ name: 'CRM workspace' }))._id)
      const foreignWorkspace = String((await Workspace.create({ name: 'Foreign' }))._id)
      async function account(
        email: string,
        role: string,
        workspaceId = workspace,
        campaignSheetIds?: string[],
      ) {
        const userId = String((await User.create({ email, verified: true }))._id)
        const member = await Member.create({ workspaceId, userId, role, campaignSheetIds })
        const session = await Session.create({
          userId,
          digest: email,
          expiresAt: new Date(Date.now() + 600_000),
        })
        return {
          workspaceId,
          userId,
          memberId: String(member._id),
          cookie: 'access=' + accessToken(userId, String(session._id)),
        }
      }
      const owner = await account('admin@example.test', 'owner')
      const campaign = String(
        (
          await SheetConnection.create({
            workspaceId: workspace,
            spreadsheetId: 'test',
            sheetId: 1,
            campaignName: 'Allowed',
          })
        )._id,
      )
      const restrictedCampaign = String(
        (
          await SheetConnection.create({
            workspaceId: workspace,
            spreadsheetId: 'test',
            sheetId: 2,
            campaignName: 'Restricted',
          })
        )._id,
      )
      const clientA = await account('a@example.test', 'client', workspace, [campaign])
      const clientB = await account('b@example.test', 'client')
      const foreign = await account('foreign@example.test', 'owner', foreignWorkspace)
      const graphCalls: { path: string; method: string; body: unknown }[] = []
      let scopes = requiredScopes.slice(1)
      let health = { is_valid: true, expires_at: Math.floor(Date.now() / 1000) + 30 * 86_400 }
      let failSubscribe = false
      let adAccountAttempts = 0
      const short = 'synthetic-short-token'
      const long = 'synthetic-long-token'
      const pageToken = 'synthetic-page-token'
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input))
        assert.equal(url.origin, 'https://graph.facebook.com')
        const path = url.pathname.replace('/v23.0/', '')
        const method = init?.method ?? 'GET'
        graphCalls.push({ path, method, body: init?.body })
        const json = (value: unknown) => Response.json(value)
        if (path === 'oauth/access_token') {
          return json(
            url.searchParams.has('fb_exchange_token')
              ? { access_token: long, expires_in: 60 * 86_400 }
              : { access_token: short },
          )
        }
        if (path === 'me/permissions' && method === 'GET')
          return json({ data: scopes.map((permission) => ({ permission, status: 'granted' })) })
        if (path === 'me') return json({ id: '456' })
        if (path === 'me/accounts')
          return json({ data: [{ id: '10', name: 'Page', access_token: pageToken }] })
        if (path === 'me/adaccounts') {
          adAccountAttempts++
          if (adAccountAttempts === 1)
            return Response.json(
              { error: { code: 4 } },
              { status: 429, headers: { 'x-app-usage': '{"call_count":90}' } },
            )
          return json({ data: [{ id: 'act_30', name: 'Ad account' }] })
        }
        if (path === '10/leadgen_forms') {
          if (url.searchParams.get('after') === '2')
            return json({ data: [{ id: '21', name: 'Second form' }] })
          return json({
            data: [{ id: '20', name: 'First form' }],
            paging: { next: 'https://example.invalid', cursors: { after: '2' } },
          })
        }
        if (path === 'debug_token') {
          assert.equal(url.searchParams.get('input_token'), long)
          return json({ data: { ...health, user_id: '456', app_id: '123' } })
        }
        if (path === '20/leads') return json({ data: [{ id: '101' }] })
        if (path === '100' || path === '101')
          return json({ field_data: [{ name: 'full_name', values: ['Synthetic lead'] }] })
        if (path === '10/subscribed_apps' && failSubscribe)
          return Response.json({ error: { code: 10, message: pageToken } }, { status: 403 })
        if (path === 'me/permissions' && method === 'DELETE')
          return Response.json({ error: { code: 190, message: long } }, { status: 400 })
        if (path === '10/subscribed_apps') return json({ success: true })
        throw new Error('Unexpected Graph path')
      }

      async function request(path: string, account: typeof owner, method = 'GET', body?: object) {
        const response = await http(origin + path, {
          method,
          redirect: 'manual',
          headers: {
            cookie: account.cookie,
            'x-workspace-id': account.workspaceId,
            ...(body && { 'content-type': 'application/json', origin: 'http://localhost:3000' }),
          },
          body: body && JSON.stringify(body),
        })
        const wire = (await response.clone().text()) + JSON.stringify([...response.headers])
        for (const token of [short, long, pageToken, 'synthetic-app-secret'])
          assert.ok(!wire.includes(token))
        return response
      }
      async function start(account: typeof owner, clientId?: string) {
        const result = await request(
          '/meta/oauth/start' + (clientId ? '?clientId=' + clientId : ''),
          account,
        )
        assert.equal(result.status, 200)
        return new URL((await result.json()).url).searchParams.get('state')!
      }
      async function callback(state: string, account = owner) {
        const response = await request(
          '/meta/oauth/callback?code=synthetic-code&state=' + encodeURIComponent(state),
          account,
        )
        assert.equal(response.status, 302)
        const url = new URL(response.headers.get('location')!)
        assert.equal(url.origin + url.pathname, redirect)
        assert.deepEqual([...url.searchParams.keys()], ['status'])
        return url.searchParams.get('status')
      }

      const state = await start(owner, clientA.memberId)
      const parsed = decodeMetaState(state)!
      assert.equal(parsed.clientId, clientA.memberId)
      assert.equal(await callback('x' + state), 'invalid_state')
      assert.equal(
        await callback(encodeMetaState({ ...parsed, expiresAt: Date.now() - 1 })),
        'invalid_state',
      )
      assert.equal(await callback(state, clientB), 'invalid_state')
      assert.equal(graphCalls.length, 0)
      assert.equal(await callback(state), 'missing_scopes')
      assert.equal(await callback(state), 'invalid_state')
      assert.equal(
        await MetaOAuthState.countDocuments({ workspaceId: workspace, usedAt: { $ne: null } }),
        1,
      )
      const result = await request('/meta/oauth/result?clientId=' + clientA.memberId, owner)
      assert.deepEqual(await result.json(), { missingScopes: requiredScopes.slice(0, 1) })
      assert.equal(
        (await request('/meta/oauth/start?clientId=' + clientA.memberId, clientB)).status,
        403,
      )

      scopes = [...requiredScopes]
      const success = await start(owner, clientA.memberId)
      assert.deepEqual((await Promise.all([callback(success), callback(success)])).sort(), [
        'connected',
        'invalid_state',
      ])
      assert.equal(adAccountAttempts, 2)
      const canonical = await MetaConnection.findOne({ workspaceId: workspace }).select(
        '+encryptedUserToken',
      )
      assert.ok(canonical?.encryptedUserToken?.startsWith('v1.'))
      assert.equal(metaConfig.tokenCipher.decrypt(canonical!.encryptedUserToken!), long)
      const [{ _id: connection }] = await (await request('/meta/connections', clientA)).json()
      const root = '/meta/connections/' + connection
      assert.deepEqual(await (await request('/meta/connections', clientB)).json(), [])
      assert.deepEqual(await (await request('/meta/connections', foreign)).json(), [])
      for (const account of [clientB, foreign]) {
        for (const path of ['/pages', '/forms', '/ad-accounts'])
          assert.equal((await request(root + path, account)).status, 404)
        assert.equal((await request(root, account, 'DELETE')).status, 404)
      }
      const [page] = await (await request(root + '/pages', clientA)).json()
      const [form, second] = await (await request(root + '/forms', clientA)).json()
      assert.equal(second.formId, '21')
      assert.equal(
        (await (await request(root + '/ad-accounts', clientA)).json())[0].adAccountId,
        'act_30',
      )
      assert.equal(
        (
          await request(root + '/forms/' + form._id, clientB, 'PATCH', {
            campaignConnectionId: campaign,
          })
        ).status,
        404,
      )
      assert.equal(
        (
          await request(root + '/forms/' + form._id, clientA, 'PATCH', {
            campaignConnectionId: restrictedCampaign,
          })
        ).status,
        404,
      )
      const foreignCampaign = await SheetConnection.create({
        workspaceId: foreignWorkspace,
        spreadsheetId: 'test',
        sheetId: 3,
        campaignName: 'Foreign',
      })
      assert.equal(
        (
          await request(root + '/forms/' + form._id, owner, 'PATCH', {
            campaignConnectionId: String(foreignCampaign._id),
          })
        ).status,
        404,
      )
      assert.equal(
        (
          await request(root + '/forms/' + form._id, clientA, 'PATCH', {
            enabled: true,
            campaignConnectionId: campaign,
          })
        ).status,
        200,
      )
      failSubscribe = true
      assert.equal(
        (await request(root + '/pages/' + page._id, clientA, 'PATCH', { enabled: true })).status,
        502,
      )
      assert.ok(logs.some((line) => line.includes('Request failed')))
      assert.ok(
        logs.every((line) =>
          [short, long, pageToken, 'synthetic-app-secret'].every(
            (secret) => !line.includes(secret),
          ),
        ),
      )
      failSubscribe = false
      assert.equal(
        (await request(root + '/pages/' + page._id, clientA, 'PATCH', { enabled: true })).status,
        200,
      )
      assert.ok(
        graphCalls.some(
          (call) => call.method === 'POST' && call.body === '{"subscribed_fields":"leadgen"}',
        ),
      )
      const webhookBody = JSON.stringify({
        object: 'page',
        entry: [
          {
            changes: [
              { field: 'leadgen', value: { leadgen_id: '100', form_id: '20', page_id: '10' } },
            ],
          },
        ],
      })
      const signature =
        'sha256=' +
        createHmac('sha256', process.env.META_APP_SECRET!).update(webhookBody).digest('hex')
      assert.equal(
        (
          await http(origin + '/webhooks/facebook', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
            body: webhookBody,
          })
        ).status,
        200,
      )
      const event = await WebhookEvent.findOne({
        workspaceId: workspace,
        eventKey: workspace + ':100',
      })
      assert.ok(event)
      await processEvent(String(event._id))
      const imported = await Lead.findOne({ workspaceId: workspace, metaLeadId: '100' })
      assert.equal(imported?.campaignSheetId, campaign)
      assert.equal(imported?.metaClientId, clientA.memberId)
      assert.equal((await request('/leads/' + imported?._id, clientB)).status, 404)

      assert.equal((await request(root + '/sync', clientB, 'POST')).status, 404)
      assert.equal((await request(root + '/sync', clientA, 'POST')).status, 202)
      const syncEvent = await WebhookEvent.findOne({
        workspaceId: workspace,
        provider: 'facebook-sync',
      })
      await processEvent(String(syncEvent?._id))
      const historicalEvent = await WebhookEvent.findOne({
        workspaceId: workspace,
        eventKey: workspace + ':101',
      })
      assert.ok(historicalEvent)
      await processEvent(String(historicalEvent._id))
      assert.equal(
        (await Lead.findOne({ workspaceId: workspace, metaLeadId: '101' }))?.consent,
        'unknown',
      )

      const expectHealth = async (value: string) => {
        await MetaConnection.updateOne({ _id: connection }, { nextHealthCheckAt: new Date(0) })
        await checkDueMetaTokens(() => assert.fail('Health check failed'))
        assert.equal((await MetaConnection.findById(connection))?.health, value)
      }
      await expectHealth('valid')
      health.expires_at = Math.floor(Date.now() / 1000) + 2 * 86_400
      await expectHealth('expiring')
      health = { ...health, is_valid: false }
      await expectHealth('invalid')
      assert.equal(
        await Notification.countDocuments({ workspaceId: workspace, userId: owner.userId }),
        1,
      )
      const disconnected = await request(root, clientA, 'DELETE')
      assert.equal(disconnected.status, 200)
      assert.deepEqual(await disconnected.json(), { ok: true, cleanupPending: true })
      assert.equal(await MetaConnection.countDocuments({ workspaceId: workspace }), 0)
      assert.equal(await MetaPage.countDocuments({ workspaceId: workspace }), 0)
      assert.equal(await MetaLeadForm.countDocuments({ workspaceId: workspace }), 0)
      assert.equal(await Lead.countDocuments({ workspaceId: workspace }), 2)
      for (const path of ['10/subscribed_apps', 'me/permissions'])
        assert.ok(graphCalls.some((call) => call.path === path && call.method === 'DELETE'))

      const credential = seal(pageToken)
      const legacy = await FacebookPage.create({
        workspaceId: workspace,
        externalId: '99',
        credential,
      })
      assert.deepEqual(await migrateMetaCredentials(), {
        eligible: 1,
        migrated: 0,
        skipped: 0,
        failed: 0,
      })
      assert.equal(
        (await FacebookPage.findById(legacy._id).select('+credential'))?.credential,
        credential,
      )
      assert.deepEqual(await migrateMetaCredentials(true), {
        eligible: 1,
        migrated: 1,
        skipped: 0,
        failed: 0,
      })
      const migrated = (await FacebookPage.findById(legacy._id).select('+credential'))?.credential
      assert.ok(migrated?.startsWith('v1.'))
      assert.equal(readFacebookCredential(migrated!), pageToken)
      assert.deepEqual(await migrateMetaCredentials(true), {
        eligible: 0,
        migrated: 0,
        skipped: 1,
        failed: 0,
      })
    } finally {
      globalThis.fetch = http
      logger[streamKey] = originalStream
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
      await disconnectDatabase()
      await admin.query('DROP DATABASE IF EXISTS ' + schema)
      await admin.end()
    }
  },
)
