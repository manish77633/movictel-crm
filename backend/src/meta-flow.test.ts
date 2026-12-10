import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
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
      FRONTEND_ORIGIN: 'http://localhost:3000',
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
    const { drainMetaEvents, processEvent } = await import('./incoming.js')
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
      MetaPendingConnection,
      MetaConnection,
      MetaAudit,
      MetaPage,
      MetaLeadForm,
      SheetConnection,
      WebhookEvent,
      Notification,
      LeadDigest,
      Lead,
      Note,
      FacebookPage,
      FacebookForm,
    } = await import('./models.js')
    const { accessToken, registerSockets } = await import('./runtime.js')
    const { encodeMetaState, decodeMetaState, requiredScopes } = await import('./facebook-oauth.js')
    const { metaPollInterval, syncDueMetaForms } = await import('./meta-poll.js')
    const { processMetaDelivery, importMetaLead } = await import('./meta-intake.js')
    const { registerMetaDispatch, setMetaWorkerConnected } = await import('./meta-dispatch.js')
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
      const teammate = await account(
        'teammate@example.test',
        'client',
        workspace,
        undefined,
        clientA.memberId,
      )
      const foreign = await account('foreign@example.test', 'owner', foreignWorkspace)
      const graphCalls: { path: string; method: string; body: unknown }[] = []
      let scopes = requiredScopes.slice(1)
      let health = { is_valid: true, expires_at: Math.floor(Date.now() / 1000) + 30 * 86_400 }
      let failSubscribe = false
      let otherPageFailure: 'transient' | 'invalid' | 'subscription' | 'database' = 'transient'
      let adAccountAttempts = 0
      let pollMode: 'off' | 'overlap' | 'failed' | 'recovery' = 'off'
      let refreshed = false
      let unavailableLeadFetches = 0
      const pollQueries: URLSearchParams[] = []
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
        const route =
          method +
          ' ' +
          path
            .split('?')[0]
            .replace(/\/oauth\/selections\/[A-Za-z0-9_-]{43}/, '/oauth/selections/:selectionId')
            .replace(/\b[a-f0-9]{24}\b/g, ':id')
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
        if (path === 'me/accounts') {
          assert.equal(url.searchParams.get('fields'), 'id,name')
          return json({
            data: [
              { id: '10', name: 'Page' },
              { id: '11', name: 'Page B' },
              { id: '12', name: 'Restricted Page' },
              { id: '13', name: 'Other Page' },
            ],
          })
        }
        if (['10', '11', '12', '13'].includes(path))
          return json({ id: path, name: 'Page', access_token: pageToken })
        if (path === '13/leadgen_forms') {
          if (otherPageFailure === 'transient') return json({ error: { is_transient: true } })
          if (otherPageFailure === 'invalid') return json({ data: [{ id: 'not-a-meta-id' }] })
          return json({ data: [{ id: '24', name: 'Other Page form' }] })
        }
        if (path === '13/subscribed_apps') return json({ success: otherPageFailure === 'database' })
        if (path === '12/leadgen_forms')
          return Response.json({ error: { code: 200 } }, { status: 403 })
        if (path === '11/leadgen_forms')
          return json({
            data: [
              { id: '22', name: 'Page B form 1' },
              { id: '23', name: 'Page B form 2' },
            ],
          })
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
        if (['820', '821', '822', '823'].includes(path)) {
          return json({
            id: path,
            form_id: path.slice(1),
            created_time: new Date().toISOString(),
            field_data: [{ name: 'full_name', values: ['Tenant isolation test lead'] }],
          })
        }
        if (path === 'debug_token') {
          assert.equal(url.searchParams.get('input_token'), long)
          return json({ data: { ...health, user_id: '456', app_id: '123' } })
        }
        if (path === '20/leads') {
          if (pollMode === 'off') return json({ data: [{ id: '101' }] })
          pollQueries.push(url.searchParams)
          if (pollMode === 'recovery') return json({ data: [{ id: '908' }] })
          if (pollMode === 'failed') return json({ data: [{ id: '105' }] })
          return url.searchParams.has('after')
            ? json({ data: [{ id: '101' }] })
            : json({
                data: [{ id: '100' }],
                paging: { next: 'https://example.invalid', cursors: { after: 'next' } },
              })
        }
        if (path === '907' && unavailableLeadFetches++ < 4)
          return Response.json({ error: { code: 100, error_subcode: 33 } }, { status: 404 })
        if (['905', '906', '907', '908', '909', '910'].includes(path))
          return json({
            id: path,
            form_id: '20',
            created_time: new Date(Date.now() - 1000).toISOString(),
            field_data: [{ name: 'full_name', values: ['Latency test lead'] }],
          })
        if (path === '104')
          return Response.json({ error: { code: 190, message: pageToken } }, { status: 400 })
        if (path === '105') return json({ field_data: [{ name: 'invalid response' }] })
        if (path === '100' || path === '101' || path === '110')
          return json({
            id: path,
            form_id: '20',
            campaign_name: 'Provider campaign',
            ad_id: path === '101' ? null : '40',
            adset_name: 'Provider ad set',
            platform: 'fb',
            field_data: [
              {
                name: 'full_name',
                values: [refreshed ? 'Provider changed name' : 'Synthetic lead'],
              },
              { name: 'custom_question', values: [refreshed ? 'Latest answer' : 'First answer'] },
            ],
          })
        if (path === '10/subscribed_apps' && failSubscribe)
          return Response.json({ error: { code: 10, message: pageToken } }, { status: 403 })
        if (path === 'me/permissions' && method === 'DELETE')
          return Response.json({ error: { code: 190, message: long } }, { status: 400 })
        if (['10/subscribed_apps', '11/subscribed_apps'].includes(path))
          return json({ success: true })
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
      let selectionId: string | null = null
      async function callback(state: string, account = owner) {
        const response = await request(
          '/meta/oauth/callback?code=synthetic-code&state=' + encodeURIComponent(state),
          account,
        )
        assert.equal(response.status, 302)
        const url = new URL(response.headers.get('location')!)
        assert.equal(url.origin + url.pathname, redirect)
        if (url.searchParams.get('status') === 'select_pages') {
          assert.deepEqual([...url.searchParams.keys()], ['status', 'selectionId'])
          selectionId = url.searchParams.get('selectionId')
          assert.match(selectionId!, /^[A-Za-z0-9_-]{43}$/)
        } else assert.deepEqual([...url.searchParams.keys()], ['status'])
        return url.searchParams.get('status')
      }

      await t.test(
        'Expired pending Page selections are rejected and pruned from MariaDB',
        async () => {
          const expired = await MetaPendingConnection.create({
            workspaceId: workspace,
            userId: owner.userId,
            clientId: null,
            selectionId: 'e'.repeat(43),
            pages: [],
            expiresAt: new Date(Date.now() - 1000),
          })
          const receipt = '/meta/oauth/selections/' + expired.selectionId
          assert.equal((await request(receipt, owner)).status, 404)
          assert.equal((await request(receipt, owner, 'POST', { pageIds: ['10'] })).status, 404)
          await pruneExpiredRecords()
          assert.equal(await MetaPendingConnection.findById(expired._id), null)
        },
      )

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
      const success = await start(clientA)
      assert.deepEqual(
        (await Promise.all([callback(success, clientA), callback(success, clientA)])).sort(),
        ['invalid_state', 'select_pages'],
      )
      const pending = '/meta/oauth/selections/' + selectionId
      await t.test(
        'Page selection rejects foreign, unauthorized, and undiscovered Pages without storing tokens',
        async () => {
          assert.equal(await MetaPage.countDocuments({ workspaceId: workspace }), 0)
          assert.ok(!graphCalls.some(({ path }) => path.endsWith('/leadgen_forms')))
          const list = await request(pending, owner)
          assert.equal(list.status, 200)
          const body = await list.json()
          assert.equal(body.pages.length, 4)
          assert.ok(body.pages.every((page: object) => !('access_token' in page)))
          assert.equal((await request(pending, teammate, 'POST', { pageIds: ['10'] })).status, 403)
          assert.equal((await request(pending, owner, 'POST', { pageIds: ['999'] })).status, 400)
        },
      )
      await t.test('Pending selection rejects the wrong user in the same workspace', async () => {
        for (const account of [coOwner, clientB]) {
          assert.equal((await request(pending, account)).status, 404)
          assert.equal((await request(pending, account, 'POST', { pageIds: ['10'] })).status, 404)
        }
      })
      await t.test(
        'Pending selection rejects the same caller using the wrong workspace',
        async () => {
          await Member.create({
            userId: owner.userId,
            workspaceId: foreignWorkspace,
            role: 'owner',
          })
          const wrongScope = { ...owner, workspaceId: foreignWorkspace }
          assert.equal((await request(pending, wrongScope)).status, 404)
          assert.equal(
            (await request(pending, wrongScope, 'POST', { pageIds: ['10'] })).status,
            404,
          )
        },
      )
      await t.test(
        'Pending selection stores only encrypted user credentials and Page names and IDs',
        async () => {
          const receipt = await MetaPendingConnection.findOne({ selectionId })
            .select('+encryptedUserToken')
            .lean()
          assert.ok(receipt)
          assert.equal(metaConfig.tokenCipher.decrypt(receipt.encryptedUserToken!), long)
          secrets.add(receipt.encryptedUserToken!)
          assert.deepEqual(receipt.pages, [
            { id: '10', name: 'Page' },
            { id: '11', name: 'Page B' },
            { id: '12', name: 'Restricted Page' },
            { id: '13', name: 'Other Page' },
          ])
          assert.ok(!JSON.stringify(receipt).includes(pageToken))
          assert.equal(await MetaPage.countDocuments({}), 0)
        },
      )
      await t.test(
        'Confirm rejects injected workspaceId and clientId and preserves the bound selection',
        async () => {
          const injected = await request(pending, owner, 'POST', {
            pageIds: ['10'],
            workspaceId: foreignWorkspace,
            clientId: clientB.memberId,
          })
          assert.equal(injected.status, 400)
          const receipt = await MetaPendingConnection.findOne({ selectionId })
          assert.equal(receipt?.workspaceId, workspace)
          assert.equal(receipt?.clientId, clientA.memberId)
          assert.ok(!receipt.usedAt)
        },
      )
      await t.test(
        'Parallel confirms claim once, subscribe once and report the restricted Page name and fix',
        async () => {
          const confirms = await Promise.all([
            request(pending, owner, 'POST', { pageIds: ['10', '12'] }),
            request(pending, owner, 'POST', { pageIds: ['10', '12'] }),
          ])
          assert.deepEqual(confirms.map((response) => response.status).sort(), [200, 404])
          const confirm = confirms.find((response) => response.ok)!
          assert.equal(
            graphCalls.filter(
              ({ path, method }) => path === '10/subscribed_apps' && method === 'POST',
            ).length,
            1,
          )
          assert.deepEqual((await confirm.json()).results, [
            { id: '10', name: 'Page', status: 'saved' },
            {
              id: '12',
              name: 'Restricted Page',
              status: 'leads_access_missing',
              message: 'Check Leads Access in Meta and reconnect.',
            },
          ])
          assert.equal(await MetaPage.exists({ pageId: '12' }), null)
          assert.ok(!graphCalls.some(({ path }) => path === '12/subscribed_apps'))
          assert.deepEqual(await MetaPage.distinct('pageId', { workspaceId: workspace }), ['10'])
          assert.ok(
            await MetaConnection.exists({ workspaceId: workspace, clientId: clientA.memberId }),
          )
          assert.equal(await MetaConnection.exists({ workspaceId: foreignWorkspace }), null)
        },
      )
      await t.test(
        'Admin confirming a client pending selection is recorded as the audit actor',
        async () => {
          const record = await MetaAudit.findOne({
            action: 'page.select',
            workspaceId: workspace,
            target: '10',
          })
          assert.equal(record?.actorId, owner.userId)
          assert.notEqual(record?.actorId, clientA.userId)
        },
      )
      await t.test('Used pending selection cannot be replayed', async () => {
        assert.equal(await MetaPendingConnection.countDocuments({ selectionId }), 0)
        assert.equal((await request(pending, owner, 'POST', { pageIds: ['10'] })).status, 404)
      })
      await t.test('Unselected Pages are never fetched for tokens or persisted', async () => {
        assert.equal(await MetaPage.countDocuments({ pageId: { $in: ['11', '13'] } }), 0)
        assert.ok(!graphCalls.some(({ path }) => /^(11|13)(\/|$)/.test(path)))
      })
      assert.equal(adAccountAttempts, 2)
      await t.test(
        'Page confirmation distinguishes outages, malformed Graph data and unconfirmed subscriptions',
        async () => {
          const cases = [
            ['transient', 'transient'],
            ['invalid', 'provider_error'],
            ['subscription', 'subscription_failed'],
          ] as const
          for (const [mode, status] of cases) {
            otherPageFailure = mode
            const receipt = mode.padEnd(43, 'x')
            await MetaPendingConnection.create({
              selectionId: receipt,
              workspaceId: workspace,
              clientId: clientA.memberId,
              userId: owner.userId,
              fbUserId: '456',
              pages: [{ id: '13', name: 'Other Page' }],
              encryptedUserToken: metaConfig.tokenCipher.encrypt(long),
              scopes: requiredScopes,
              expiresAt: new Date(Date.now() + 60_000),
            })
            const response = await request('/meta/oauth/selections/' + receipt, owner, 'POST', {
              pageIds: ['13'],
            })
            assert.equal(response.status, 200)
            const { results } = await response.json()
            assert.equal(results[0].status, status)
            assert.equal(results[0].name, 'Other Page')
            assert.ok(results[0].message)
            assert.equal(await MetaPage.exists({ pageId: '13' }), null)
            assert.equal(await MetaLeadForm.exists({ formId: '24' }), null)
            assert.equal(await MetaPendingConnection.findOne({ selectionId: receipt }), null)
          }
        },
      )

      await t.test(
        'Rejected webhook subscription rolls back the new connection, Page, forms and audit writes',
        async () => {
          otherPageFailure = 'subscription'
          const receipt = 's'.repeat(43)
          await MetaPendingConnection.create({
            selectionId: receipt,
            workspaceId: foreignWorkspace,
            clientId: null,
            userId: foreign.userId,
            fbUserId: '9999',
            pages: [{ id: '13', name: 'Other Page' }],
            encryptedUserToken: metaConfig.tokenCipher.encrypt(long),
            scopes: requiredScopes,
            expiresAt: new Date(Date.now() + 60_000),
          })
          const before = graphCalls.length
          const response = await request('/meta/oauth/selections/' + receipt, foreign, 'POST', {
            pageIds: ['13'],
          })
          assert.equal(response.status, 200)
          assert.equal((await response.json()).results[0].status, 'subscription_failed')
          assert.deepEqual(
            graphCalls
              .slice(before)
              .filter(({ path }) => path === '13/subscribed_apps')
              .map(({ method }) => method),
            ['POST'],
          )
          assert.equal(
            await MetaConnection.exists({ workspaceId: foreignWorkspace, fbUserId: '9999' }),
            null,
          )
          assert.equal(await MetaPage.exists({ workspaceId: foreignWorkspace, pageId: '13' }), null)
          assert.equal(
            await MetaLeadForm.exists({ workspaceId: foreignWorkspace, formId: '24' }),
            null,
          )
          assert.equal(
            await MetaAudit.exists({ workspaceId: foreignWorkspace, target: '13' }),
            null,
          )
          assert.equal(await MetaPendingConnection.exists({ selectionId: receipt }), null)
        },
      )
      await t.test(
        'Database failure after webhook subscription rolls back the Page and unsubscribes',
        async () => {
          otherPageFailure = 'database'
          const path = '/meta/oauth/selections/' + 'd'.repeat(43)
          await MetaPendingConnection.create({
            selectionId: 'd'.repeat(43),
            workspaceId: workspace,
            clientId: clientA.memberId,
            userId: owner.userId,
            fbUserId: '456',
            pages: [{ id: '13', name: 'Other Page' }],
            encryptedUserToken: metaConfig.tokenCipher.encrypt(long),
            scopes: requiredScopes,
            expiresAt: new Date(Date.now() + 60_000),
          })
          const update = MetaPage.updateOne
          MetaPage.updateOne = (() => {
            throw new Error('Simulated database write failure')
          }) as typeof update
          const start = graphCalls.length
          try {
            assert.equal((await request(path, owner, 'POST', { pageIds: ['13'] })).status, 500)
          } finally {
            MetaPage.updateOne = update
          }
          assert.deepEqual(
            graphCalls
              .slice(start)
              .filter(({ path }) => path === '13/subscribed_apps')
              .map(({ method }) => method),
            ['POST', 'DELETE'],
          )
          assert.equal(await MetaPage.exists({ pageId: '13' }), null)
          assert.equal(await MetaLeadForm.exists({ formId: '24' }), null)
        },
      )
      await MetaPage.updateOne(
        { workspaceId: workspace, pageId: '10' },
        { webhookSubscribed: false },
      )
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
        'Shared agency login saves different Pages in separate workspaces without disclosing the holder',
        async (t) => {
          const foreignState = await start(foreign)
          assert.equal(await callback(foreignState, foreign), 'select_pages')
          const path = '/meta/oauth/selections/' + selectionId
          const list = await request(path, foreign)
          assert.equal(list.status, 200)
          const body = await list.json()
          assert.equal(body.pages.length, 4)
          await t.test(
            'Client owner sees unavailable without any holder tenant identifiers',
            async () => {
              const client = await account(
                'pending-client@example.test',
                'client',
                foreignWorkspace,
              )
              const clientReceipt = await MetaPendingConnection.create({
                workspaceId: foreignWorkspace,
                userId: client.userId,
                clientId: client.memberId,
                selectionId: 'p'.repeat(43),
                fbUserId: '456',
                pages: [{ id: '10', name: 'Page' }],
                expiresAt: new Date(Date.now() + 60_000),
              })
              const clientResponse = await request(
                '/meta/oauth/selections/' + clientReceipt.selectionId,
                client,
              )
              assert.equal(clientResponse.status, 200)
              const clientBody = await clientResponse.json()
              assert.deepEqual(
                clientBody.pages.find((row: { id: string }) => row.id === '10'),
                { id: '10', name: 'Page', status: 'unavailable' },
              )
              const wire = JSON.stringify(clientBody)
              for (const tenantId of [workspace, clientA.memberId, connection])
                assert.ok(!wire.includes(tenantId))
            },
          )
          assert.equal(
            (await request(path, foreign, 'POST', { pageIds: ['10', '11'] })).status,
            200,
          )
          assert.deepEqual(await MetaPage.distinct('pageId', { workspaceId: foreignWorkspace }), [
            '11',
          ])
          assert.deepEqual(await MetaPage.distinct('pageId', { workspaceId: workspace }), ['10'])
        },
      )
      await t.test(
        'Four mocked form leads route to their own campaigns and remain tenant-isolated',
        async () => {
          const aPage = await MetaPage.findOne({ workspaceId: workspace, pageId: '10' })
          const bPage = await MetaPage.findOne({ workspaceId: foreignWorkspace, pageId: '11' })
          const bCampaigns = []
          for (const sheetId of [1, 2]) {
            const row = await SheetConnection.create({
              workspaceId: foreignWorkspace,
              spreadsheetId: 'tenant-b-test',
              sheetId,
              campaignName: 'Tenant B ' + sheetId,
            })
            bCampaigns.push(String(row._id))
          }
          const bClient = await account(
            'tenant-b-client@example.test',
            'client',
            foreignWorkspace,
            bCampaigns,
          )
          await Member.updateOne(
            { _id: clientA.memberId },
            { campaignSheetIds: [campaign, restrictedCampaign] },
          )
          const routes = [
            { page: aPage!, formId: '20', campaignId: campaign, client: clientA, other: bClient },
            {
              page: aPage!,
              formId: '21',
              campaignId: restrictedCampaign,
              client: clientA,
              other: bClient,
            },
            {
              page: bPage!,
              formId: '22',
              campaignId: bCampaigns[0],
              client: bClient,
              other: clientA,
            },
            {
              page: bPage!,
              formId: '23',
              campaignId: bCampaigns[1],
              client: bClient,
              other: clientA,
            },
          ]
          for (const { page, formId, campaignId, client, other } of routes) {
            await MetaLeadForm.updateOne(
              { pageId: String(page._id), formId },
              { enabled: true, campaignConnectionId: campaignId },
            )
            const leadId = '8' + formId
            assert.equal(
              await importMetaLead(client.workspaceId, {
                pageId: page.pageId!,
                metaPageId: String(page._id),
                formId,
                leadId,
                historical: true,
              }),
              'processed',
            )
            const lead = await Lead.findOne({ workspaceId: client.workspaceId, metaLeadId: leadId })
            assert.equal(lead?.campaignSheetId, campaignId)
            assert.equal((await request('/leads/' + lead!._id, client)).status, 200)
            const foreignResponse = await request('/leads/' + lead!._id, other)
            assert.equal(foreignResponse.status, 404)
            await Lead.deleteOne({ _id: lead!._id })
            await MetaLeadForm.updateOne(
              { pageId: String(page._id), formId },
              { $set: { enabled: false }, $unset: { campaignConnectionId: 1 } },
            )
          }
          await Member.updateOne({ _id: clientA.memberId }, { campaignSheetIds: [campaign] })
          const overview = await request('/meta/overview', owner)
          assert.equal(overview.status, 200)
          assert.equal((await overview.json()).pages.length, 2)
          assert.equal((await request('/meta/overview', bClient)).status, 403)
        },
      )
      await t.test(
        'CRM admin explicitly moves a Page, disabling old mappings and retaining leads',
        async (t) => {
          const foreignPage = await MetaPage.findOne({
            workspaceId: foreignWorkspace,
            pageId: '11',
          })
          const oldForm = await MetaLeadForm.findOne({ pageId: String(foreignPage!._id) })
          await MetaLeadForm.updateOne(
            { _id: oldForm!._id },
            { enabled: true, campaignConnectionId: campaign },
          )
          const oldLead = await Lead.create({
            workspaceId: foreignWorkspace,
            source: 'Facebook',
            pageId: '11',
            name: 'Original tenant lead',
          })
          assert.equal(await callback(await start(owner, clientA.memberId)), 'select_pages')
          const path = '/meta/oauth/selections/' + selectionId
          const body = await (await request(path, owner)).json()
          await t.test(
            'CRM admin sees the holding workspace ID and name for a Page in use',
            async () => {
              const holder = body.pages.find((page: { id: string }) => page.id === '11')
              assert.equal(holder.workspaceId, foreignWorkspace)
              assert.equal(holder.workspaceName, (await Workspace.findById(foreignWorkspace))?.name)
            },
          )
          const from = graphCalls.length
          const confirmed = await request(path, owner, 'POST', {
            pageIds: ['11'],
            moves: { '11': foreignWorkspace },
          })
          assert.equal(confirmed.status, 200, await confirmed.clone().text())
          assert.equal((await confirmed.json()).results[0].status, 'saved')
          assert.deepEqual(
            graphCalls
              .slice(from)
              .filter((row) => row.path === '11/subscribed_apps')
              .map((row) => row.method),
            ['DELETE', 'POST'],
          )
          const moved = await MetaPage.findOne({ workspaceId: workspace, pageId: '11' })
          assert.ok(moved?.webhookSubscribed)
          assert.ok(moved.acceptLeadsFrom)
          assert.equal((await MetaLeadForm.findById(oldForm!._id))?.enabled, false)
          assert.equal((await Lead.findById(oldLead._id))?.workspaceId, foreignWorkspace)
          assert.ok(
            await MetaAudit.exists({
              workspaceId: workspace,
              action: 'page.move_in',
              target: '11',
            }),
          )
        },
      )
      await t.test(
        'Remove Page unsubscribes and deletes credentials while keeping historical leads',
        async () => {
          const moved = await MetaPage.findOne({ workspaceId: workspace, pageId: '11' })
          const lead = await Lead.create({
            workspaceId: workspace,
            source: 'Facebook',
            pageId: '11',
          })
          const response = await request(root + '/pages/' + moved!._id, clientA, 'DELETE', {})
          assert.equal(response.status, 204)
          assert.equal(await MetaPage.findById(moved!._id).select('+encryptedPageToken'), null)
          assert.ok(await Lead.exists({ _id: lead._id, workspaceId: workspace }))
          assert.ok(
            graphCalls.some(
              ({ path, method }) => path === '11/subscribed_apps' && method === 'DELETE',
            ),
          )
          await Lead.deleteOne({ _id: lead._id })
          const [{ _id: foreignConnection }] = await (
            await request('/meta/connections', foreign)
          ).json()
          assert.equal(
            (await request('/meta/connections/' + foreignConnection, foreign, 'DELETE', {})).status,
            200,
          )
        },
      )
      await t.test(
        'Page picker cancel, overview, and backfill enforce permissions and bounded dates',
        async (t) => {
          assert.equal(await callback(await start(owner, clientA.memberId)), 'select_pages')
          const path = '/meta/oauth/selections/' + selectionId
          const cases = [
            ['pending read', 'GET', path, undefined],
            ['pending confirm', 'POST', path, { pageIds: ['10'] }],
            ['pending cancel', 'DELETE', path, {}],
            ['Page remove', 'DELETE', root + '/pages/' + page._id, {}],
            ['Page move', 'POST', path, { pageIds: ['11'], moves: { '11': foreignWorkspace } }],
            ['admin overview and audit', 'GET', '/meta/overview', undefined],
            ['backfill', 'POST', root + '/backfill', {}],
          ] as const
          for (const [label, method, target, body] of cases) {
            await t.test('Teammate is denied ' + label, async () => {
              assert.ok([403, 404].includes((await request(target, teammate, method, body)).status))
            })
          }
          const from = new Date(Date.now() - 86400_000).toISOString()
          const to = new Date(Date.now() - 60_000).toISOString()
          assert.equal(
            (await request(root + '/backfill', teammate, 'POST', { from, to })).status,
            403,
          )
          assert.equal(
            (await request(root + '/backfill', clientA, 'POST', { from, to })).status,
            403,
          )
          assert.equal(
            (await request(root + '/backfill', owner, 'POST', { from: '2000-01-01T00:00:00Z', to }))
              .status,
            400,
          )
          const queued = await request(root + '/backfill', owner, 'POST', { from, to })
          assert.equal(queued.status, 202)
          await WebhookEvent.deleteMany({
            workspaceId: workspace,
            provider: 'facebook-sync',
            'payload.range.from': from,
          })
          assert.equal((await request(path, owner, 'DELETE', {})).status, 204)
          assert.equal((await request(path, owner)).status, 404)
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

      await t.test(
        'Promoted Meta lead appears in the client notification feed and queues one eligible digest',
        async () => {
          const legacy = await Lead.create({
            workspaceId: workspace,
            source: 'Facebook',
            externalId: '910',
            pageId: '10',
            formId: '20',
            name: 'Previously stored Meta lead',
          })
          try {
            for (let attempt = 0; attempt < 2; attempt++) {
              assert.equal(
                await importMetaLead(workspace, {
                  pageId: '10',
                  formId: '20',
                  leadId: '910',
                  metaPageId: String(page._id),
                }),
                'processed',
              )
            }
            const batchId = 'meta:' + workspace + ':910'
            const response = await request('/notifications?category=new-leads', clientA)
            assert.equal(response.status, 200)
            const { rows } = await response.json()
            assert.equal(
              rows.filter((row: { batchId?: string }) => row.batchId === batchId).length,
              1,
            )
            const forbidden = await (
              await request('/notifications?category=new-leads', clientB)
            ).json()
            assert.ok(!forbidden.rows.some((row: { batchId?: string }) => row.batchId === batchId))
            const digests = await LeadDigest.find({ workspaceId: workspace, batchId }).lean()
            assert.equal(digests.length, 1)
            assert.equal(digests[0].userId, clientA.userId)
            assert.deepEqual(digests[0].leadIds, [String(legacy._id)])
            assert.equal(digests[0].status, 'pending')
            assert.ok(digests[0].availableAt && digests[0].availableAt <= new Date())
          } finally {
            await Lead.deleteOne({ _id: legacy._id })
          }
        },
      )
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
      async function deliver(leadId: string, formId = '20', pageId = '10') {
        const body = JSON.stringify({
          object: 'page',
          entry: [
            {
              changes: [
                {
                  field: 'leadgen',
                  value: { leadgen_id: leadId, form_id: formId, page_id: pageId },
                },
              ],
            },
          ],
        })
        const signature =
          'sha256=' + createHmac('sha256', process.env.META_APP_SECRET!).update(body).digest('hex')
        return inspectResponse(
          await http(origin + '/webhooks/facebook', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
            body,
          }),
          'POST',
          '/webhooks/facebook',
        )
      }
      await t.test('Meta campaigns import leads without appearing in Google Sheets', async () => {
        const body = { campaignName: 'Direct Meta leads' }
        assert.equal((await request('/meta/campaigns', clientA, 'POST', body)).status, 403)
        const created = await request('/meta/campaigns', owner, 'POST', body)
        assert.equal(created.status, 201)
        const direct = await created.json()
        assert.equal(direct.kind, 'meta')
        assert.equal((await request('/meta/campaigns', owner, 'POST', body)).status, 409)
        const campaigns = await (await request('/campaign-sheets', owner)).json()
        assert.ok(campaigns.some((row: { _id: string }) => row._id === direct._id))
        const sheets = await (await request('/integrations/google-sheets', owner)).json()
        assert.ok(sheets.connections.some((row: { _id: string }) => row._id === campaign))
        assert.ok(!sheets.connections.some((row: { _id: string }) => row._id === direct._id))
        assert.equal(
          (
            await request('/integrations/google-sheets/sync', owner, 'POST', {
              campaignSheetId: direct._id,
            })
          ).status,
          404,
        )
        assert.equal(
          (
            await request(root + '/forms/' + form._id, owner, 'PATCH', {
              campaignConnectionId: direct._id,
            })
          ).status,
          200,
        )
        try {
          assert.equal((await deliver('110')).status, 200)
          const delivery = await WebhookEvent.findOne({
            workspaceId: workspace,
            eventKey: workspace + ':110',
          })
          assert.ok(delivery)
          await processEvent(String(delivery._id))
          const lead = await Lead.findOne({ workspaceId: workspace, metaLeadId: '110' })
          assert.equal(lead?.campaignSheetId, direct._id)
          assert.equal(lead?.campaignSheetName, body.campaignName)
        } finally {
          await request(root + '/forms/' + form._id, owner, 'PATCH', {
            campaignConnectionId: campaign,
          })
          await Lead.deleteOne({ workspaceId: workspace, metaLeadId: '110' })
        }
      })
      await t.test(
        'Blocked deliveries for known Pages retain retryable failure receipts without importing',
        async () => {
          for (const [leadId, formId] of [
            ['106', '999'],
            ['107', '21'],
          ])
            assert.equal((await deliver(leadId, formId)).status, 200)
          assert.equal((await deliver('109', '20', '999')).status, 200)
          await MetaLeadForm.updateOne({ _id: second._id }, { enabled: true })
          assert.equal((await deliver('108', '21')).status, 200)
          await MetaLeadForm.updateOne({ _id: second._id }, { enabled: false })
          for (const [leadId, reason] of [
            ['106', 'unknown_form'],
            ['107', 'disabled_form'],
            ['108', 'unmapped_form'],
          ]) {
            const blocked = await WebhookEvent.findOne({
              workspaceId: workspace,
              eventKey: workspace + ':' + leadId,
            })
            assert.equal(blocked?.status, 'failed')
            assert.equal(blocked?.errorClass, reason)
            assert.equal(await Lead.exists({ workspaceId: workspace, metaLeadId: leadId }), null)
          }
          assert.equal(await WebhookEvent.exists({ eventKey: workspace + ':109' }), null)
          for (const reason of ['unknown_page', 'unknown_form', 'disabled_form', 'unmapped_form'])
            assert.ok(logs.some((line) => line.includes(reason)))
        },
      )

      await t.test(
        'Webhook replay and paginated leased polling preserve CRM edits and dedupe alerts',
        async () => {
          assert.equal((await deliver('100')).status, 200)
          await drainMetaEvents()
          assert.equal(
            await WebhookEvent.countDocuments({
              workspaceId: workspace,
              eventKey: workspace + ':100',
            }),
            1,
          )
          await Lead.updateOne(
            { _id: imported!._id },
            { name: 'CRM edit', email: 'edit@example.test', status: 'Contacted' },
          )
          assert.equal(imported?.assignedTo, teammate.userId)
          await Note.create({
            workspaceId: workspace,
            leadId: String(imported?._id),
            authorId: clientA.userId,
            text: 'CRM note',
          })
          await Lead.updateOne({ _id: imported!._id }, { assignedTo: clientA.userId })
          const notifications = await Notification.find({ leadId: String(imported?._id) })
            .select('userId')
            .lean()
          assert.deepEqual(
            notifications.map(({ userId }) => userId).sort(),
            [clientA.userId, teammate.userId].sort(),
          )
          pollMode = 'overlap'
          refreshed = true
          const now = new Date()
          await Promise.all([
            syncDueMetaForms(() => assert.fail('Poll failed'), now),
            syncDueMetaForms(() => assert.fail('Poll failed'), now),
          ])
          assert.equal(pollQueries.length, 2)
          assert.equal(pollQueries[1].get('after'), 'next')
          assert.ok(pollQueries[0].get('filtering')?.includes('time_created'))
          assert.equal(
            (await MetaLeadForm.findById(form._id))?.lastPolledAt?.getTime(),
            now.getTime(),
          )
          const updated = await Lead.findById(imported!._id)
          assert.equal(updated?.name, 'CRM edit')
          assert.equal(updated?.email, 'edit@example.test')
          assert.equal(updated?.status, 'Contacted')
          assert.equal(updated?.assignedTo, clientA.userId)
          assert.ok(
            await Note.exists({
              workspaceId: workspace,
              leadId: String(imported?._id),
              text: 'CRM note',
            }),
          )
          assert.ok(JSON.stringify(updated?.sheetFields).includes('Latest answer'))
          assert.ok(JSON.stringify(updated?.sheetFields).includes('Provider ad set'))
          assert.equal(await Lead.countDocuments({ workspaceId: workspace, metaLeadId: '100' }), 1)
          assert.equal(await Notification.countDocuments({ leadId: String(imported?._id) }), 2)
        },
      )

      await t.test(
        'Durable webhook dispatch meets the mocked latency budget and sends only scoped badges',
        async (t) => {
          const rooms: string[] = []
          registerSockets({
            to: (room: string) => ({
              emit: (event: string) => {
                if (event === 'meta.lead.new') rooms.push(room)
              },
            }),
          } as unknown as Parameters<typeof registerSockets>[0])
          try {
            for (const [leadId, queued] of [
              ['905', false],
              ['906', true],
            ] as const) {
              setMetaWorkerConnected(queued)
              registerMetaDispatch(queued ? (id) => processEvent(id) : processMetaDelivery)
              const start = Date.now()
              assert.equal((await deliver(leadId)).status, 200)
              let saved = await Lead.findOne({ workspaceId: workspace, metaLeadId: leadId })
              while (!saved && Date.now() - start < 3000) {
                await new Promise((resolve) => setTimeout(resolve, 25))
                saved = await Lead.findOne({ workspaceId: workspace, metaLeadId: leadId })
              }
              assert.ok(saved, 'Lead missed its 3 second mocked delivery budget')
              t.diagnostic(
                (queued ? 'queue adapter' : 'in-process') +
                  ' webhook-to-visible: ' +
                  (Date.now() - start) +
                  ' ms',
              )
              const scopedHealth = await request(root + '/delivery-health', clientA)
              assert.equal(scopedHealth.status, 200)
              const metrics = await scopedHealth.json()
              assert.ok(metrics.count > 0 && metrics.p50Ms >= 0 && metrics.p95Ms >= metrics.p50Ms)
              assert.equal((await request(root + '/delivery-health', clientB)).status, 404)
              assert.equal((await request('/health/meta', clientA)).status, 403)
              const runtime = await request('/health/meta', owner)
              assert.equal(runtime.status, 200)
              assert.equal((await runtime.json()).workerEnabled, queued)
              assert.ok(saved.metaCreatedAt && saved.metaSavedAt && saved.metaWebhookReceivedAt)
              assert.equal(saved.metaIntakeSource, 'webhook')
              const until = Date.now() + 1000
              while (!rooms.includes(workspace + ':user:' + clientA.userId) && Date.now() < until)
                await new Promise((resolve) => setTimeout(resolve, 25))
              const count = rooms.length
              assert.ok(rooms.includes(workspace + ':user:' + clientA.userId))
              assert.ok(
                !rooms.some(
                  (room) => room.endsWith(clientB.userId) || room.startsWith(foreignWorkspace),
                ),
              )
              await deliver(leadId)
              await drainMetaEvents()
              assert.equal(
                await Lead.countDocuments({ workspaceId: workspace, metaLeadId: leadId }),
                1,
              )
              assert.equal(rooms.length, count)
              await Lead.deleteOne({ _id: saved._id })
              rooms.length = 0
            }
          } finally {
            registerMetaDispatch()
            setMetaWorkerConnected(false)
            registerSockets(undefined as unknown as Parameters<typeof registerSockets>[0])
          }
        },
      )
      await t.test(
        'Scanner recovers a signed webhook after the acknowledging receiver process is killed',
        async () => {
          const childSource = `
          import { createServer } from 'node:http'
          import * as application from ${JSON.stringify(new URL('./app.ts', import.meta.url).href)}
          import * as database from ${JSON.stringify(new URL('./database.ts', import.meta.url).href)}
          import * as collections from ${JSON.stringify(new URL('./models.ts', import.meta.url).href)}
          await (database.default ?? database).connectDatabase(
            (collections.default ?? collections).models, process.env.META_TEST_RECEIVER_DATABASE, false,
          )
          const receiver = createServer((application.default ?? application).app)
          receiver.listen(0, '127.0.0.1', () => process.send(receiver.address().port))
        `
          const child = spawn(
            process.execPath,
            ['--import', 'tsx', '--input-type=module', '-e', childSource],
            {
              env: { ...process.env, META_TEST_RECEIVER_DATABASE: db.href },
              stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            },
          )
          const exited = once(child, 'exit')
          // The child runs the HTTP app with no dispatcher or scanner, leaving the ACKed row pending.
          try {
            const [port] = await Promise.race([
              once(child, 'message', { signal: AbortSignal.timeout(15000) }),
              exited.then(([code]) => {
                throw new Error('Test receiver exited before listening: ' + code)
              }),
            ])
            assert.equal(typeof port, 'number')
            const body = JSON.stringify({
              object: 'page',
              entry: [
                {
                  changes: [
                    {
                      field: 'leadgen',
                      value: { page_id: '10', form_id: '20', leadgen_id: '909' },
                    },
                  ],
                },
              ],
            })
            const signature =
              'sha256=' +
              createHmac('sha256', process.env.META_APP_SECRET!).update(body).digest('hex')
            const response = await http('http://127.0.0.1:' + port + '/api/v1/webhooks/facebook', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
              body,
            })
            assert.equal(response.status, 200)
            await response.text()
            assert.equal(
              (await WebhookEvent.findOne({ eventKey: workspace + ':909' }))?.status,
              'pending',
            )
            assert.equal(await Lead.exists({ workspaceId: workspace, metaLeadId: '909' }), null)
          } finally {
            child.kill('SIGKILL')
            await exited
          }
          // Recover from the same MariaDB queue in this independent process.
          await drainMetaEvents()
          await drainMetaEvents()
          assert.equal(
            (await WebhookEvent.findOne({ eventKey: workspace + ':909' }))?.status,
            'processed',
          )
          assert.equal(await Lead.countDocuments({ workspaceId: workspace, metaLeadId: '909' }), 1)
          await Lead.deleteOne({ workspaceId: workspace, metaLeadId: '909' })
        },
      )
      await t.test(
        'Lead not yet visible in Graph retries at 2, 5, 15 and 60 seconds and then imports',
        async () => {
          assert.equal((await deliver('907')).status, 200)
          const event = await WebhookEvent.findOne({ eventKey: workspace + ':907' })
          const eventId = String(event!._id)
          let now = new Date()
          for (const interval of [2000, 5000, 15000, 60000]) {
            await processMetaDelivery(eventId, now)
            const row = await WebhookEvent.findById(eventId)
            assert.equal(row?.errorClass, 'not_found')
            assert.equal(row?.nextAttemptAt?.getTime(), now.getTime() + interval)
            now = row!.nextAttemptAt!
          }
          await processMetaDelivery(eventId, now)
          assert.equal((await WebhookEvent.findById(eventId))?.status, 'processed')
          await Lead.deleteOne({ workspaceId: workspace, metaLeadId: '907' })
        },
      )
      await t.test(
        'Poller recovers a missed webhook, records source and switches intervals by health',
        async () => {
          const now = new Date()
          assert.equal(metaPollInterval(now, true, now), 600000)
          assert.equal(metaPollInterval(null, true, now), 120000)
          await MetaLeadForm.updateOne({ _id: form._id }, { nextPollAt: new Date(0) })
          pollMode = 'recovery'
          await syncDueMetaForms(() => assert.fail('Unexpected poll failure'), now)
          const saved = await Lead.findOne({ workspaceId: workspace, metaLeadId: '908' })
          assert.equal(saved?.metaIntakeSource, 'poller')
          assert.ok((await MetaPage.findById(page._id))?.lastPollRecoveryAt)
          assert.equal(
            (await MetaLeadForm.findById(form._id))?.nextPollAt?.getTime(),
            now.getTime() + 600000,
          )
          const health = await request(root + '/delivery-health', clientA)
          assert.equal(health.status, 200)
          const metrics = await health.json()
          assert.equal(metrics.count, 0)
          assert.equal(metrics.p50Ms, null)
          assert.equal(metrics.poller.count, 1)
          assert.ok(metrics.poller.p50Ms >= 0)
          assert.equal(metrics.poller.p95Ms, metrics.poller.p50Ms)
          const overview = await (await request('/meta/overview', owner)).json()
          assert.deepEqual(overview.delivery.poller, metrics.poller)
          await Lead.deleteOne({ _id: saved?._id })
          await Notification.deleteMany({ text: { $regex: '^Meta polling recovered' } })
        },
      )
      await t.test(
        'Poll failures preserve the watermark and retry malformed lead fetches with backoff',
        async () => {
          const watermark = (await MetaLeadForm.findById(form._id))?.lastPolledAt
          await MetaLeadForm.updateOne({ _id: form._id }, { nextPollAt: new Date(0) })
          pollMode = 'failed'
          const errors: string[] = []
          await syncDueMetaForms((id) => errors.push(id))
          assert.deepEqual(errors, [form._id])
          assert.deepEqual((await MetaLeadForm.findById(form._id))?.lastPolledAt, watermark)
          const event = await WebhookEvent.findOne({
            workspaceId: workspace,
            'payload.leadId': '105',
          })
          assert.ok(event)
          const id = String(event._id)
          let now = new Date()
          for (let attempt = 1; attempt <= 5; attempt++) {
            await processMetaDelivery(id, now)
            const row = await WebhookEvent.findById(id)
            assert.equal(row?.attempts, attempt)
            if (attempt < 5) {
              assert.ok(row?.nextAttemptAt && row.nextAttemptAt > now)
              await processMetaDelivery(id, now)
              assert.equal((await WebhookEvent.findById(id))?.attempts, attempt)
              now = row.nextAttemptAt
            } else {
              assert.equal(row?.status, 'failed')
              assert.equal(row?.errorClass, 'malformed_provider_response')
            }
          }
        },
      )

      await t.test(
        'Token health transitions notify workspace owners and the eligible connection creator once',
        async () => {
          const expectHealth = async (value: string) => {
            await MetaConnection.updateOne({ _id: connection }, { nextHealthCheckAt: new Date(0) })
            await checkDueMetaTokens(() => assert.fail('Health check failed'))
            assert.equal((await MetaConnection.findById(connection))?.health, value)
          }
          await MetaConnection.updateOne({ _id: connection }, { createdBy: clientA.userId })
          await expectHealth('valid')
          health.expires_at = Math.floor(Date.now() / 1000) + 2 * 86_400
          await expectHealth('expiring')
          health = { ...health, is_valid: false }
          await expectHealth('invalid')
          const notifications = await Notification.find({ leadId: null })
            .select('userId workspaceId')
            .lean()
          assert.deepEqual(
            notifications.map(({ userId }) => userId).sort(),
            [owner.userId, coOwner.userId, clientA.userId].sort(),
          )
          assert.ok(notifications.every((item) => item.workspaceId === workspace))
        },
      )
      await t.test(
        'Expired Page credentials mark the connection for reconnect and expose scoped retry',
        async () => {
          await MetaConnection.updateOne({ _id: connection }, { health: 'valid', status: 'active' })
          assert.equal((await deliver('104')).status, 200)
          await drainMetaEvents()
          assert.equal((await MetaConnection.findById(connection))?.health, 'invalid')
          const failures = await (await request(root + '/failures', clientA)).json()
          const expired = failures.find((item: { leadgenId: string }) => item.leadgenId === '104')
          assert.equal(expired?.errorClass, 'token_expired')
          assert.equal(expired?.attempts, 1)
          assert.equal((await request(root + '/failures', clientB)).status, 404)
          const retry = root + '/failures/' + expired._id + '/retry'
          assert.equal((await request(retry, clientB, 'POST')).status, 404)
          assert.equal((await request(retry, clientA, 'POST')).status, 202)
          assert.equal((await WebhookEvent.findById(expired._id))?.status, 'pending')
        },
      )
      await t.test(
        'Signed deauthorization revokes a connection and rejects a tampered payload',
        async () => {
          const row = await MetaConnection.findById(connection).lean()
          assert.ok(row?.fbUserId)
          const encoded = Buffer.from(
            JSON.stringify({
              algorithm: 'HMAC-SHA256',
              user_id: row.fbUserId,
              issued_at: Math.floor(Date.now() / 1000),
            }),
          ).toString('base64url')
          const signature = createHmac('sha256', process.env.META_APP_SECRET!)
            .update(encoded)
            .digest('base64url')
          const send = (value: string) =>
            http(origin + '/meta/deauthorize', {
              method: 'POST',
              body: new URLSearchParams({ signed_request: value }),
            })
          assert.equal((await send(signature + '.' + encoded + 'A')).status, 403)
          assert.notEqual((await MetaConnection.findById(connection))?.status, 'revoked')
          assert.equal((await send(signature + '.' + encoded)).status, 200)
          assert.equal((await MetaConnection.findById(connection))?.status, 'revoked')
        },
      )
      const disconnected = await request(root, clientA, 'DELETE')
      assert.equal(disconnected.status, 200)
      assert.deepEqual(await disconnected.json(), { ok: true, cleanupPending: true })
      assert.equal(await MetaConnection.countDocuments({ workspaceId: workspace }), 0)
      assert.equal(await MetaPage.countDocuments({ workspaceId: workspace }), 0)
      assert.equal(await MetaLeadForm.countDocuments({ workspaceId: workspace }), 0)
      assert.equal(await Lead.countDocuments({ workspaceId: workspace }), 2)
      await t.test(
        'Client owner receives 403 from overview including workspace filters',
        async () => {
          for (const path of ['/meta/overview', '/meta/overview?workspaceId=' + workspace]) {
            const result = await request(path, clientA)
            assert.equal(result.status, 403)
            assert.deepEqual(await result.json(), { error: 'CRM admin access required.' })
          }
        },
      )
      await t.test(
        'CRM admin reads complete token-free Meta audit history with actor, time, workspace and Page',
        async () => {
          const response = await request('/meta/overview', owner)
          assert.equal(response.status, 200)
          const { audit } = await response.json()
          const expected = [
            ['connection.connect', owner.userId, workspace, '10'],
            ['page.select', owner.userId, workspace, '10'],
            ['page.move_out', owner.userId, foreignWorkspace, '11'],
            ['page.move_in', owner.userId, workspace, '11'],
            ['page.remove', clientA.userId, workspace, '11'],
            ['connection.backfill', owner.userId, workspace, '10'],
            ['connection.disconnect', clientA.userId, workspace, '10'],
          ]
          for (const [action, actorId, workspaceId, target] of expected) {
            const entry = audit.find(
              (row: Record<string, string>) =>
                row.action === action &&
                row.actorId === actorId &&
                row.workspaceId === workspaceId &&
                row.target === target,
            )
            assert.ok(entry, action)
            assert.ok(Number.isFinite(Date.parse(entry.createdAt)), action)
          }
          assertNoCredentials(JSON.stringify(audit))
          assert.equal((await request('/meta/overview', clientA)).status, 403)
        },
      )
      await t.test(
        'Overview bounds workspace pages, sanitizes health and exports only authorized audit CSV',
        async () => {
          const first = await (await request('/meta/overview?limit=1', owner)).json()
          assert.equal(first.workspaces.length, 1)
          const second = await (
            await request('/meta/overview?limit=1&cursor=' + first.nextCursor, owner)
          ).json()
          assert.equal(second.workspaces.length, 1)
          assert.notEqual(first.workspaces[0]._id, second.workspaces[0]._id)
          const corrupt = await MetaConnection.create({
            workspaceId: workspace,
            fbUserId: '999',
            createdBy: owner.userId,
            encryptedUserToken: metaConfig.tokenCipher.encrypt(long),
            health: 'raw graph fragment',
          })
          const payload = await (
            await request('/meta/overview?workspaceId=' + workspace, owner)
          ).json()
          assert.equal(
            payload.connections.find((row: { _id: string }) => row._id === String(corrupt._id))
              .health,
            'unknown',
          )
          await MetaConnection.deleteOne({ _id: corrupt._id })
          const csvPath = '/meta/audit?format=csv&workspaceId=' + workspace
          assert.equal((await request(csvPath, clientA)).status, 403)
          const exported = await request(csvPath, owner)
          assert.match(exported.headers.get('content-type')!, /text\/csv/)
          assert.match(await exported.text(), /connection.disconnect/)
          const future = await request('/meta/audit?from=2090-01-01T00:00:00Z', owner)
          assert.deepEqual(await future.json(), { rows: [], truncated: false })
        },
      )
      await t.test(
        'Signed data deletion removes the app user connection and returns an idempotent receipt',
        async () => {
          const row = await MetaConnection.create({
            workspaceId: workspace,
            fbUserId: '98765',
            createdBy: clientA.userId,
            encryptedUserToken: metaConfig.tokenCipher.encrypt('synthetic-deletion-token'),
          })
          const payload = Buffer.from(
            JSON.stringify({
              algorithm: 'HMAC-SHA256',
              user_id: '98765',
              issued_at: Math.floor(Date.now() / 1000),
            }),
          ).toString('base64url')
          const signature = createHmac('sha256', process.env.META_APP_SECRET!)
            .update(payload)
            .digest('base64url')
          const send = (signed: string) =>
            http(origin + '/meta/data-deletion', {
              method: 'POST',
              body: new URLSearchParams({ signed_request: signed }),
            })
          assert.equal((await send(signature + '.' + payload + 'A')).status, 403)
          assert.ok(await MetaConnection.exists({ _id: row._id }))
          const response = await send(signature + '.' + payload)
          assert.equal(response.status, 200)
          const receipt = await response.json()
          assert.equal(new URL(receipt.url).pathname, '/data-deletion')
          assert.ok(!(await MetaConnection.exists({ _id: row._id })))
          assert.equal(await Lead.countDocuments({ workspaceId: workspace }), 2)
          assert.deepEqual(await (await send(signature + '.' + payload)).json(), receipt)
          assert.equal(
            (await http(origin + '/meta/data-deletion/' + receipt.confirmation_code)).status,
            200,
          )
        },
      )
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
            'GET /meta/oauth/selections/:selectionId',
            'POST /meta/oauth/selections/:selectionId',
            'DELETE /meta/oauth/selections/:selectionId',
            'DELETE /meta/connections/:id/pages/:id',
            'GET /meta/overview',
            'POST /meta/connections/:id/backfill',
            'GET /meta/connections',
            'GET /meta/connections/:id/pages',
            'GET /meta/connections/:id/forms',
            'GET /meta/connections/:id/ad-accounts',
            'PATCH /meta/connections/:id/pages/:id',
            'PATCH /meta/connections/:id/forms/:id',
            'POST /meta/connections/:id/sync',
            'DELETE /meta/connections/:id',
            'GET /meta/connections/:id/failures',
            'POST /meta/connections/:id/failures/:id/retry',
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

      await t.test(
        'Page confirmation enables existing forms and creates their default campaign',
        async () => {
          otherPageFailure = 'database'
          const selectionId = 'a'.repeat(43)
          await MetaPendingConnection.create({
            selectionId,
            workspaceId: workspace,
            userId: owner.userId,
            fbUserId: '456',
            pages: [{ id: '13', name: 'Other Page' }],
            encryptedUserToken: metaConfig.tokenCipher.encrypt(long),
            scopes: requiredScopes,
            expiresAt: new Date(Date.now() + 60_000),
          })
          const response = await request('/meta/oauth/selections/' + selectionId, owner, 'POST', {
            pageIds: ['13'],
            autoImport: true,
          })
          assert.equal(response.status, 200)
          assert.equal((await response.json()).results[0].status, 'saved')
          const page = await MetaPage.findOne({ workspaceId: workspace, pageId: '13' })
          assert.ok(page?.defaultCampaignId)
          assert.equal(page.webhookSubscribed, true)
          const form = await MetaLeadForm.findOne({
            workspaceId: workspace,
            pageId: String(page._id),
            formId: '24',
          })
          assert.equal(form?.enabled, true)
          assert.equal(form?.campaignConnectionId, page.defaultCampaignId)
          assert.equal((await SheetConnection.findById(page.defaultCampaignId))?.kind, 'meta')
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
