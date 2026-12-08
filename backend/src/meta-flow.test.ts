import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { test } from 'node:test'
import mysql, { type RowDataPacket } from 'mysql2/promise'
import pino from 'pino'

test(
  'Meta OAuth, management, signed delivery, token health and migration',
  { skip: !process.env.TEST_MYSQL_URL },
  async (t) => {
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
    const { connectDatabase, disconnectDatabase, pruneExpiredRecords } =
      await import('./database.js')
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
      FacebookForm,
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
        clientTeamOwnerId?: string,
      ) {
        const userId = String((await User.create({ email, verified: true }))._id)
        const member = await Member.create({
          workspaceId,
          userId,
          role,
          campaignSheetIds,
          clientTeamOwnerId,
        })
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
      const coOwner = await account('coowner@example.test', 'owner')
      await account('workspace-admin@example.test', 'admin')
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
      await account('teammate@example.test', 'client', workspace, undefined, clientA.memberId)
      const foreign = await account('foreign@example.test', 'owner', foreignWorkspace)
      const graphCalls: { path: string; method: string; body: unknown }[] = []
      let scopes = requiredScopes.slice(1)
      let health = { is_valid: true, expires_at: Math.floor(Date.now() / 1000) + 30 * 86_400 }
      let failSubscribe = false
      let adAccountAttempts = 0
      const short = 'synthetic-short-token'
      const long = 'synthetic-long-token'
      const pageToken = 'synthetic-page-token'
      const secrets = new Set([
        short,
        long,
        pageToken,
        process.env.META_APP_SECRET!,
        process.env.META_WEBHOOK_VERIFY_TOKEN!,
        process.env.TOKEN_ENCRYPTION_KEY!,
        process.env.CREDENTIAL_KEY!,
      ])
      const checkedResponses = new Map<string, string[]>()
      function assertNoCredentials(wire: string) {
        for (const secret of secrets)
          assert.ok(!wire.includes(secret), 'Credential value in response or log')
        assert.doesNotMatch(
          wire,
          /\b(?:access_token|fb_exchange_token|input_token|client_secret|encryptedUserToken|encryptedPageToken|credential)\b/i,
        )
        assert.doesNotMatch(
          wire,
          /\bv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}\b/,
        )
        assert.doesNotMatch(wire, /\bEAA[A-Za-z0-9_-]{24,}\b/)
      }
      async function inspectResponse(response: Response, method: string, path: string) {
        const wire = JSON.stringify({
          body: await response.clone().text(),
          headers: [...response.headers],
        })
        assertNoCredentials(wire)
        const route = method + ' ' + path.split('?')[0].replace(/\b[a-f0-9]{24}\b/g, ':id')
        checkedResponses.set(route, [...(checkedResponses.get(route) ?? []), wire])
        return response
      }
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
        return inspectResponse(response, method, path)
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
      secrets.add(canonical!.encryptedUserToken!)
      const [{ _id: connection }] = await (await request('/meta/connections', clientA)).json()
      const root = '/meta/connections/' + connection
      await t.test(
        'Connection and asset lists and disconnect isolate clients and workspaces',
        async () => {
          for (const account of [clientB, foreign]) {
            assert.deepEqual(await (await request('/meta/connections', account)).json(), [])
            for (const path of ['/pages', '/forms', '/ad-accounts'])
              assert.equal((await request(root + path, account)).status, 404)
            assert.equal((await request(root, account, 'DELETE')).status, 404)
          }
          assert.ok(await MetaConnection.exists({ _id: connection }))
        },
      )
      const [page] = await (await request(root + '/pages', clientA)).json()
      const [form, second] = await (await request(root + '/forms', clientA)).json()
      const encryptedPage = await MetaPage.findById(page._id).select('+encryptedPageToken').lean()
      assert.ok(encryptedPage?.encryptedPageToken)
      secrets.add(encryptedPage.encryptedPageToken)
      await t.test(
        'Page and form enable and disable reject stolen connection and asset IDs',
        async () => {
          const b = await MetaConnection.create({
            workspaceId: workspace,
            clientId: clientB.memberId,
            fbUserId: '789',
            encryptedUserToken: metaConfig.tokenCipher.encrypt(long),
            createdBy: clientB.userId,
          })
          const callsBefore = graphCalls.length
          for (const [account, path] of [
            [clientB, root],
            [foreign, root],
            [clientB, '/meta/connections/' + b._id],
          ] as const) {
            for (const enabled of [true, false]) {
              assert.equal(
                (await request(path + '/pages/' + page._id, account, 'PATCH', { enabled })).status,
                404,
              )
              assert.equal(
                (await request(path + '/forms/' + form._id, account, 'PATCH', { enabled })).status,
                404,
              )
            }
          }
          assert.equal(graphCalls.length, callsBefore)
          assert.equal((await MetaPage.findById(page._id))?.webhookSubscribed, false)
          assert.equal((await MetaLeadForm.findById(form._id))?.enabled, false)
          await MetaConnection.deleteOne({ _id: b._id })
        },
      )
      await t.test(
        'Duplicate Page OAuth returns a status-only conflict without tenant identifiers',
        async () => {
          const foreignState = await start(foreign)
          const response = await request(
            '/meta/oauth/callback?code=synthetic-code&state=' + encodeURIComponent(foreignState),
            foreign,
          )
          assert.equal(response.status, 302)
          assert.equal(response.headers.get('location'), redirect + '?status=page_in_use')
          const wire = (await response.text()) + JSON.stringify([...response.headers])
          for (const name of [
            workspace,
            clientA.memberId,
            connection,
            'CRM workspace',
            'a@example.test',
          ])
            assert.ok(!wire.includes(name))
          assert.equal(await MetaConnection.countDocuments({ workspaceId: foreignWorkspace }), 0)
        },
      )
      assert.equal(second.formId, '21')
      assert.equal(
        (await (await request(root + '/ad-accounts', clientA)).json())[0].adAccountId,
        'act_30',
      )
      await t.test(
        'Form mapping rejects a foreign tenant and either kind of unauthorized campaign',
        async () => {
          for (const account of [clientB, foreign]) {
            const rejected = await request(root + '/forms/' + form._id, account, 'PATCH', {
              campaignConnectionId: campaign,
            })
            assert.equal(rejected.status, 404)
            assert.deepEqual(await rejected.json(), { error: 'Connection not found.' })
          }
          const foreignCampaign = await SheetConnection.create({
            workspaceId: foreignWorkspace,
            spreadsheetId: 'test',
            sheetId: 3,
            campaignName: 'Foreign',
          })
          for (const [account, campaignId] of [
            [clientA, restrictedCampaign],
            [owner, String(foreignCampaign._id)],
          ] as const) {
            const rejected = await request(root + '/forms/' + form._id, account, 'PATCH', {
              campaignConnectionId: campaignId,
            })
            assert.equal(rejected.status, 404)
            assert.deepEqual(await rejected.json(), { error: 'Campaign not found.' })
            assert.equal((await MetaLeadForm.findById(form._id))?.campaignConnectionId, undefined)
          }
          const allowed = await request(root + '/forms/' + form._id, clientA, 'PATCH', {
            enabled: true,
            campaignConnectionId: campaign,
          })
          assert.equal(allowed.status, 200)
          assert.equal((await MetaLeadForm.findById(form._id))?.campaignConnectionId, campaign)
        },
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
      const verification = await request(
        '/webhooks/facebook?hub.mode=subscribe&hub.challenge=123&hub.verify_token=' +
          encodeURIComponent(process.env.META_WEBHOOK_VERIFY_TOKEN!),
        owner,
      )
      assert.equal(await verification.text(), '123')
      const delivery = await http(origin + '/webhooks/facebook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
        body: webhookBody,
      })
      assert.equal((await inspectResponse(delivery, 'POST', '/webhooks/facebook')).status, 200)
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

      await t.test('Historical sync rejects other tenants before queuing an import', async () => {
        for (const account of [clientB, foreign])
          assert.equal((await request(root + '/sync', account, 'POST')).status, 404)
        assert.equal(await WebhookEvent.countDocuments({ provider: 'facebook-sync' }), 0)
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
      })
      await t.test('Token health transitions notify only the workspace owners once', async () => {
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
        const notifications = await Notification.find({}).select('userId workspaceId').lean()
        assert.deepEqual(
          notifications.map(({ userId }) => userId).sort(),
          [owner.userId, coOwner.userId].sort(),
        )
        assert.ok(notifications.every((item) => item.workspaceId === workspace))
      })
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
      secrets.add(credential)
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
      secrets.add(migrated!)
      assert.deepEqual(await migrateMetaCredentials(true), {
        eligible: 0,
        migrated: 0,
        skipped: 1,
        failed: 0,
      })

      await t.test('Legacy Meta and WhatsApp routes are gated in production', async () => {
        for (const [method, path] of [
          ['GET', '/meta/facebook/callback'],
          ['GET', '/integrations'],
          ['GET', '/integrations/logs'],
          ['GET', '/integrations/facebook/status'],
          ['GET', '/integrations/whatsapp/status'],
          ['POST', '/integrations/facebook/connect'],
          ['GET', '/integrations/facebook/pages'],
          ['GET', '/integrations/facebook/forms'],
          ['POST', '/integrations/facebook/forms'],
          ['POST', '/integrations/facebook/sync'],
          ['POST', '/integrations/facebook/disconnect'],
          ['POST', '/integrations/whatsapp/connect'],
          ['POST', '/integrations/whatsapp/disconnect'],
          ['GET', '/webhooks/whatsapp'],
          ['POST', '/webhooks/whatsapp'],
          ['GET', '/conversations'],
          ['POST', '/conversations'],
          ['GET', '/conversations/' + connection],
          ['PATCH', '/conversations/' + connection],
          ['GET', '/conversations/' + connection + '/messages'],
          ['POST', '/conversations/' + connection + '/messages'],
          ['GET', '/conversations/' + connection + '/media/1'],
          ['GET', '/templates'],
          ['POST', '/templates'],
          ['PATCH', '/templates/' + connection],
          ['POST', '/templates/' + connection + '/submit'],
          ['POST', '/templates/sync'],
          ['GET', '/automations'],
          ['POST', '/automations'],
          ['PATCH', '/automations/' + connection],
          ['DELETE', '/automations/' + connection],
          ['GET', '/automations/' + connection + '/executions'],
        ]) {
          assert.equal((await request(path, owner, method)).status, 404, method + ' ' + path)
        }

        await FacebookForm.create({
          workspaceId: workspace,
          pageId: '99',
          externalId: '90',
          selected: true,
        })
        const legacyBody = JSON.stringify({
          object: 'page',
          entry: [
            {
              changes: [
                { field: 'leadgen', value: { page_id: '99', form_id: '90', leadgen_id: '102' } },
              ],
            },
          ],
        })
        const legacySignature =
          'sha256=' +
          createHmac('sha256', process.env.META_APP_SECRET!).update(legacyBody).digest('hex')
        const response = await http(origin + '/webhooks/facebook', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-hub-signature-256': legacySignature },
          body: legacyBody,
        })
        assert.equal((await inspectResponse(response, 'POST', '/webhooks/facebook')).status, 200)
        assert.equal(
          await WebhookEvent.exists({ workspaceId: workspace, eventKey: workspace + ':102' }),
          null,
        )
      })

      await t.test(
        'All production Meta endpoint headers, bodies and captured Pino logs omit credentials',
        async () => {
          assert.equal((await request('/integrations/meta/status', owner)).status, 200)
          for (const route of [
            'GET /integrations/meta/status',
            'GET /meta/oauth/start',
            'GET /meta/oauth/callback',
            'GET /meta/oauth/result',
            'GET /meta/connections',
            'GET /meta/connections/:id/pages',
            'GET /meta/connections/:id/forms',
            'GET /meta/connections/:id/ad-accounts',
            'PATCH /meta/connections/:id/pages/:id',
            'PATCH /meta/connections/:id/forms/:id',
            'POST /meta/connections/:id/sync',
            'DELETE /meta/connections/:id',
            'GET /webhooks/facebook',
            'POST /webhooks/facebook',
          ])
            assert.ok(checkedResponses.has(route), route)
          for (const responses of checkedResponses.values())
            for (const wire of responses) assertNoCredentials(wire)
          assert.ok(logs.some((line) => line.includes('Request failed')))
          for (const log of logs) assertNoCredentials(log)
        },
      )

      await t.test(
        'OAuth state pruning removes expired used and unused rows and keeps fresh rows',
        async () => {
          const rows = await MetaOAuthState.create([
            { workspaceId: workspace, nonce: 'expired-unused', expiresAt: new Date(0) },
            {
              workspaceId: workspace,
              nonce: 'expired-used',
              expiresAt: new Date(0),
              usedAt: new Date(0),
            },
            {
              workspaceId: workspace,
              nonce: 'fresh-unused',
              expiresAt: new Date(Date.now() + 60_000),
            },
          ])
          const rowIds = rows.map((row) => String(row._id)).sort()
          const rawIds = async () => {
            const [stored] = await admin.query<(RowDataPacket & { id: string })[]>(
              'SELECT id FROM ' +
                schema +
                '.crm_' +
                MetaOAuthState.collection.name +
                ' WHERE id IN (?) ORDER BY id',
              [rowIds],
            )
            return stored.map(({ id }) => id)
          }
          assert.deepEqual(await rawIds(), rowIds)
          await pruneExpiredRecords()
          assert.deepEqual(await rawIds(), [String(rows[2]._id)])
        },
      )

      await t.test('OAuth callback is rate-limited before contacting Meta', async () => {
        const previousCalls = graphCalls.length
        let limited: Response | undefined
        for (let attempt = 0; attempt <= 20; attempt++) {
          const response = await request('/meta/oauth/callback?state=invalid', owner)
          if (response.status === 429) {
            limited = response
            break
          }
          assert.equal(response.status, 302)
        }
        assert.ok(limited)
        assert.ok(limited.headers.get('retry-after'))
        assert.deepEqual(await limited.json(), {
          error: 'Too many Meta authorization callbacks. Try again shortly.',
        })
        assert.equal(graphCalls.length, previousCalls)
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
