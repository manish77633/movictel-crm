import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import mysql from 'mysql2/promise'
import pino from 'pino'

const email = '  USER@Example.TEST  '
const phone = '+1 (202) 555-0123'
const hashedEmail = '5d948c5573e1d347ff925914610d481638347f79ef65a44a1ec29b05a24451c3'
const hashedPhone = '980239b79aee5c456445907b92af495ac97767f6d9ac081ad3a564344ae7fb9a'

test(
  'Meta CRM conversion outbox with MariaDB',
  { skip: !process.env.TEST_MYSQL_URL },
  async (t) => {
    Object.assign(process.env, {
      NODE_ENV: 'production',
      ACCESS_SECRET: 'synthetic-crm-session',
      META_APP_ID: '123',
      META_APP_SECRET: 'synthetic-app-secret',
      META_GRAPH_VERSION: 'v23.0',
      META_WEBHOOK_VERIFY_TOKEN: 'synthetic-verify',
      META_OAUTH_REDIRECT_URI: 'http://localhost:3000/api/v1/meta/oauth/callback',
      META_FRONTEND_REDIRECT_URL: 'http://localhost:3000/crm',
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
      META_TEST_EVENT_CODE: 'TEST_ONLY',
      META_OPT_IN_FORM_ID: '555',
      META_OPT_IN_FIELD: 'consent_response',
      META_OPT_IN_ACCEPTED_VALUE: 'yes',
    })
    const { app, log } = await import('./app.js')
    const { connectDatabase, disconnectDatabase, transaction } = await import('./database.js')
    const {
      Lead,
      LeadEvent,
      Member,
      MetaConnection,
      MetaDataset,
      MetaPage,
      MetaLeadForm,
      Session,
      SheetConnection,
      User,
      Workspace,
      models,
    } = await import('./models.js')
    const {
      conversionType,
      hashConversionContact,
      processConversion,
      queueConversion,
      sheetConversionType,
    } = await import('./meta-conversions.js')
    const { importMetaLead } = await import('./meta-intake.js')
    const { accessToken } = await import('./runtime.js')
    const { metaConfig } = await import('./meta-config.js')
    assert.ok(metaConfig.configured)
    const dbUrl = new URL(process.env.TEST_MYSQL_URL!)
    const db = await mysql.createConnection(dbUrl.href)
    const schema = 'meta_conversion_' + Date.now()
    const api = createServer(app)
    const http = globalThis.fetch
    const stream = pino.symbols.streamSym
    const logger = log as unknown as Record<symbol, { write: (line: string) => void }>
    const originalStream = logger[stream]
    const logs: string[] = []
    logger[stream] = {
      write: (line) => {
        logs.push(line)
      },
    }
    const datasetToken = 'synthetic-dataset-token'
    const newDatasetToken = 'synthetic-dataset-rotated'
    const calls: {
      token: string | null
      dataset: string
      body: { data: Record<string, unknown>[]; test_event_code?: string }
    }[] = []
    let mode: 'ok' | 'retry' | 'expired' = 'ok'
    let datasetMetadataReads = 0
    try {
      await db.query('CREATE DATABASE ' + schema)
      dbUrl.pathname = '/' + schema
      await connectDatabase(models, dbUrl.href)
      await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
      const address = api.address()
      assert.ok(address && typeof address !== 'string')
      const origin = 'http://127.0.0.1:' + address.port + '/api/v1'
      const workspaceId = String(
        (
          await Workspace.create({
            name: 'Conversion Workspace',
            metaFeedbackEnabled: true,
            metaFeedbackSendContact: true,
          })
        )._id,
      )
      const otherWorkspace = String((await Workspace.create({ name: 'Other Workspace' }))._id)
      async function account(
        name: string,
        role: string,
        ws = workspaceId,
        clientTeamOwnerId?: string,
      ) {
        const userId = String(
          (await User.create({ email: name + '@example.test', verified: true }))._id,
        )
        const member = await Member.create({ userId, workspaceId: ws, role, clientTeamOwnerId })
        const session = await Session.create({
          userId,
          digest: name,
          expiresAt: new Date(Date.now() + 900_000),
        })
        return {
          userId,
          ws,
          memberId: String(member._id),
          cookie: 'access=' + accessToken(userId, String(session._id)),
        }
      }
      const owner = await account('owner', 'owner')
      const otherOwner = await account('other-owner', 'owner', otherWorkspace)
      const clientA = await account('client-a', 'client')
      const clientB = await account('client-b', 'client')
      const assigned = await account('teammate', 'client', workspaceId, clientA.memberId)
      const unassigned = await account('unassigned', 'client', workspaceId, clientA.memberId)
      const campaign = await SheetConnection.create({
        workspaceId,
        spreadsheetId: 'fixture',
        sheetId: 1,
      })
      const campaignId = String(campaign._id)
      const foreignCampaign = await SheetConnection.create({
        workspaceId: otherWorkspace,
        spreadsheetId: 'fixture',
        sheetId: 2,
      })
      const connectionToken = metaConfig.tokenCipher.encrypt('synthetic-connection-token')
      const connection = await MetaConnection.create({
        workspaceId,
        clientId: clientA.memberId,
        fbUserId: '321',
        encryptedUserToken: connectionToken,
        createdBy: owner.userId,
        status: 'active',
        health: 'valid',
      })
      const connectionId = String(connection._id)
      const datasetPath = '/meta/connections/' + connectionId + '/datasets'
      let nextId = 123456789012340n
      async function makeLead(fields: Record<string, unknown> = {}) {
        nextId++
        return Lead.create({
          workspaceId,
          name: 'Synthetic CRM lead',
          email,
          phone,
          source: 'Facebook',
          status: 'New',
          consent: 'granted',
          metaLeadId: String(nextId),
          metaFormId: '555',
          metaClientId: clientA.memberId,
          metaConnectionId: connectionId,
          campaignSheetId: campaignId,
          assignedTo: assigned.userId,
          receivedAt: new Date(Date.now() - 86_400_000),
          ...fields,
        })
      }
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input))
        assert.equal(url.origin, 'https://graph.facebook.com')
        if (url.pathname === '/v23.0/451/leadgen_forms')
          return Response.json({ data: [{ id: '556', name: 'New test form' }] })
        if (url.pathname === '/v23.0/123456789012398')
          return Response.json({
            id: '123456789012398',
            form_id: '556',
            created_time: new Date(Date.now() - 60_000).toISOString(),
            field_data: [{ name: 'full_name', values: ['Synthetic New Form Lead'] }],
          })
        if (url.pathname === '/v23.0/123456789012399')
          return Response.json({
            id: '123456789012399',
            form_id: '555',
            created_time: new Date(Date.now() - 60_000).toISOString(),
            field_data: [
              { name: 'full_name', values: ['Synthetic Raw Lead'] },
              { name: 'consent_response', values: ['yes'] },
            ],
          })
        if (init?.method === 'GET' && /^\/v23\.0\/\d+$/.test(url.pathname)) {
          datasetMetadataReads += 1
          return Response.json(
            { error: { code: 100, message: 'Missing Permission' } },
            { status: 400 },
          )
        }
        assert.match(url.pathname, /^\/v23\.0\/\d+\/events$/)
        assert.equal(init?.method, 'POST')
        assert.equal(url.search, '')
        calls.push({
          token: new Headers(init?.headers).get('Authorization'),
          dataset: url.pathname.split('/')[2],
          body: JSON.parse(String(init?.body)),
        })
        if (mode === 'retry')
          return Response.json(
            {
              error: { code: 4, message: email + phone + datasetToken, fbtrace_id: 'retry_trace' },
            },
            { status: 429 },
          )
        if (mode === 'expired')
          return Response.json(
            { error: { code: 190, message: datasetToken, fbtrace_id: 'expired_trace' } },
            { status: 400 },
          )
        return Response.json({ events_received: 1, fbtrace_id: 'ok_trace' })
      }
      async function request(path: string, account = owner, method = 'GET', body?: object) {
        return http(origin + path, {
          method,
          headers: {
            cookie: account.cookie,
            'x-workspace-id': account.ws,
            ...(body && { 'content-type': 'application/json' }),
          },
          body: body && JSON.stringify(body),
        })
      }
      const putDataset = (
        accessToken: string,
        account = owner,
        ids = [campaignId],
        datasetId = '998',
        connectionDefault = false,
      ) =>
        request(datasetPath + '/' + datasetId, account, 'PUT', {
          accessToken,
          campaignIds: ids,
          connectionDefault,
        })
      const move = (leadId: unknown, status: string, account = owner) =>
        request('/leads/' + String(leadId) + '/status', account, 'PATCH', { status })
      const rows = (leadId: unknown) =>
        LeadEvent.find({ workspaceId, leadId: String(leadId), type: conversionType }).sort(
          'occurredAt _id',
        )
      const run = (row: { _id: unknown }, now?: Date) => processConversion(String(row._id), now)

      await t.test(
        'Manager-only mappings and dataset bindings reject cross-workspace access',
        async () => {
          const mappings = await (await request('/meta/stage-mappings')).json()
          assert.equal(
            mappings.find((row: { stage: string }) => row.stage === 'New')?.eventName,
            'Lead',
          )
          assert.equal(
            mappings.find((row: { stage: string }) => row.stage === 'Follow-up')?.enabled,
            false,
          )
          assert.equal(
            (
              await request('/meta/stage-mappings/Interested', clientA, 'PATCH', {
                eventName: 'Qualified_Custom',
                enabled: true,
              })
            ).status,
            403,
          )
          assert.equal(
            (
              await request('/meta/stage-mappings/Interested', owner, 'PATCH', {
                eventName: 'Qualified_Custom',
                enabled: true,
              })
            ).status,
            200,
          )
          assert.equal((await putDataset(datasetToken, otherOwner)).status, 404)
          assert.equal((await putDataset(datasetToken, owner, [], '996', false)).status, 200)
          assert.equal(datasetMetadataReads, 0)
          assert.equal(await MetaDataset.countDocuments({ workspaceId, datasetId: '996' }), 1)
          assert.equal(
            (await putDataset(datasetToken, owner, [String(foreignCampaign._id)])).status,
            404,
          )
          assert.equal((await putDataset(datasetToken, owner, [], '997', false)).status, 200)
          assert.equal((await request(datasetPath + '/997/token', clientA, 'DELETE')).status, 403)
          assert.equal(
            (await request(datasetPath + '/997/token', otherOwner, 'DELETE')).status,
            404,
          )
          assert.equal((await request(datasetPath + '/997/token', owner, 'DELETE')).status, 204)
          const cleared = await MetaDataset.findOne({ workspaceId, datasetId: '997' }).select(
            '+encryptedAccessToken',
          )
          assert.equal(cleared?.encryptedAccessToken, undefined)
          assert.equal((await putDataset(datasetToken, owner, [], '999', true)).status, 200)
          const response = await putDataset(datasetToken)
          assert.equal(response.status, 200)
          assert.ok(!(await response.text()).includes(datasetToken))
          const stored = await MetaDataset.findOne({ workspaceId, datasetId: '998' }).select(
            '+encryptedAccessToken',
          )
          assert.equal(metaConfig.tokenCipher.decrypt(stored!.encryptedAccessToken!), datasetToken)
          const listing = await (await request(datasetPath)).text()
          assert.ok(
            !listing.includes(datasetToken) && !listing.includes(stored!.encryptedAccessToken!),
          )
        },
      )

      const lead = await makeLead()
      await t.test(
        'Stage double-click and flapping enqueue once per real change with hashed payloads',
        async () => {
          for (const response of await Promise.all([
            move(lead._id, 'Contacted'),
            move(lead._id, 'Contacted'),
          ]))
            assert.equal(response.status, 200)
          assert.equal((await rows(lead._id)).length, 1)
          assert.equal(
            (await request('/leads/' + lead._id, owner, 'PATCH', { status: 'Interested' })).status,
            200,
          )
          assert.equal((await move(lead._id, 'Contacted')).status, 200)
          const events = await rows(lead._id)
          assert.deepEqual(
            events.map((row) => row.eventName),
            ['Lead_Contacted', 'Qualified_Custom', 'Lead_Contacted'],
          )
          assert.equal(new Set(events.map((row) => row.eventId)).size, 3)
          await Promise.all([run(events[0]), run(events[0])])
          await run(events[1])
          await run(events[2])
          assert.equal(calls.length, 3)
          assert.equal(calls[0].dataset, '998')
          assert.deepEqual(calls[0].body, {
            data: [
              {
                event_name: 'Lead_Contacted',
                event_id: events[0].eventId,
                event_time: Math.floor(events[0].occurredAt!.getTime() / 1000),
                action_source: 'system_generated',
                user_data: { lead_id: lead.metaLeadId, em: [hashedEmail], ph: [hashedPhone] },
                custom_data: { event_source: 'crm', lead_event_source: 'Movictel CRM' },
              },
            ],
          })
          assert.equal(calls[0].token, 'Bearer ' + datasetToken)
          assert.deepEqual(hashConversionContact(email, '00 1-202-555-0123'), {
            hashedEmail,
            hashedPhone,
          })
          assert.deepEqual(
            (await rows(lead._id)).map((row) => [row.status, row.fbtraceId]),
            [
              ['sent', 'ok_trace'],
              ['sent', 'ok_trace'],
              ['sent', 'ok_trace'],
            ],
          )
        },
      )

      await t.test(
        'Bulk status shares the outbox and leaves non-Meta leads untouched',
        async () => {
          const meta = await makeLead()
          const sheet = await Lead.create({
            workspaceId,
            source: 'Google Sheets',
            status: 'New',
            name: 'Sheet',
          })
          const response = await request('/leads/bulk-status', owner, 'POST', {
            ids: [String(meta._id), String(sheet._id), String(meta._id)],
            status: 'Converted',
          })
          assert.equal(response.status, 200)
          assert.equal((await Lead.findById(sheet._id))?.status, 'Converted')
          assert.equal((await rows(sheet._id)).length, 0)
          assert.equal((await rows(meta._id)).length, 1)
          await run((await rows(meta._id))[0])
        },
      )

      await t.test(
        'Sheet feedback uses its own consent, optional shared dataset and delivery state',
        async () => {
          process.env.GOOGLE_SHEETS_ADMIN_EMAILS = 'owner@example.test,other-owner@example.test'
          const campaign2 = await SheetConnection.create({
            workspaceId,
            spreadsheetId: 'fixture',
            sheetId: 3,
          })
          const endpoint = (id: unknown) =>
            '/integrations/google-sheets/' + String(id) + '/meta-feedback'
          const first = endpoint(campaignId)
          const second = endpoint(campaign2._id)
          const settings = { datasetId: '880', accessToken: 'sheet-only-token' }
          assert.equal((await request(first, clientA, 'PUT', settings)).status, 403)
          assert.equal((await request(first, otherOwner, 'GET')).status, 404)
          assert.equal((await request(first, owner, 'PUT', settings)).status, 200)
          assert.equal((await request(second, owner, 'PUT', { datasetId: '880' })).status, 200)
          assert.deepEqual(await (await request(second)).json(), {
            datasetId: '880',
            tokenExpired: false,
            datasets: ['880'],
          })
          const sheetLead = async (campaignSheetId: string) => {
            const leadId = String(++nextId)
            return Lead.create({
              workspaceId,
              campaignSheetId,
              sheetMetaLeadId: leadId,
              name: 'Imported Sheet lead',
              status: 'New',
              source: 'Google Sheets',
              consent: 'granted',
              createdAt: new Date(Date.now() - 60_000),
            })
          }
          const a = await sheetLead(campaignId)
          const b = await sheetLead(String(campaign2._id))
          const sheetEvents = (leadId: unknown) =>
            LeadEvent.find({ workspaceId, leadId: String(leadId), type: sheetConversionType }).sort(
              '_id',
            )
          const allowFeedback = (leadId: unknown) =>
            request('/leads/' + String(leadId), owner, 'PATCH', { sheetFeedbackConsent: 'granted' })
          assert.equal((await move(a._id, 'Interested')).status, 200)
          assert.equal((await sheetEvents(a._id))[0]?.errorClass, 'consent_not_granted')
          assert.equal((await allowFeedback(a._id)).status, 200)
          assert.equal(
            (await request(second, owner, 'PUT', {
              datasetId: '880',
              authorizeCampaignFeedback: true,
            })).status,
            200,
          )
          assert.equal((await (await request(second)).json()).campaignFeedbackAuthorized, true)
          const inherited = await (await request('/leads/' + b.id)).json()
          assert.equal(inherited.campaignFeedbackAuthorized, true)
          assert.equal(inherited.row.sheetFeedbackConsent, undefined)
          const optedOut = await sheetLead(String(campaign2._id))
          assert.equal(
            (await request('/leads/' + optedOut.id, owner, 'PATCH', {
              sheetFeedbackConsent: 'opted_out',
              status: 'Interested',
            })).status,
            200,
          )
          assert.equal((await sheetEvents(optedOut._id))[0]?.errorClass, 'consent_not_granted')
          assert.equal((await move(a._id, 'Converted')).status, 200)
          assert.equal((await move(b._id, 'Interested')).status, 200)
          const sentBefore = calls.length
          const [converted] = (await sheetEvents(a._id)).filter(
            (event) => event.status === 'pending',
          )
          const [qualified] = await sheetEvents(b._id)
          await processConversion(String(qualified._id), new Date(), sheetConversionType)
          assert.equal(calls[sentBefore]?.dataset, '880')
          assert.equal(calls[sentBefore]?.token, 'Bearer ' + settings.accessToken)
          assert.equal(calls[sentBefore]?.body.data[0]?.event_name, 'Lead_Qualified')
          assert.deepEqual(calls[sentBefore]?.body.data[0]?.user_data, {
            lead_id: b.sheetMetaLeadId,
          })
          assert.equal((await rows(b._id)).length, 0)
          assert.equal((await request(first, owner, 'DELETE')).status, 200)
          await processConversion(String(converted._id), new Date(), sheetConversionType)
          assert.equal((await LeadEvent.findById(converted._id))?.errorClass, 'no_dataset')
          assert.equal(calls.length, sentBefore + 1)
          assert.equal((await move(b._id, 'Converted')).status, 200)
          const [waiting] = (await sheetEvents(b._id)).filter((event) => event.status === 'pending')
          mode = 'expired'
          try {
            await processConversion(String(waiting._id), new Date(), sheetConversionType)
          } finally {
            mode = 'ok'
          }
          assert.equal((await LeadEvent.findById(waiting._id))?.errorClass, 'token_expired')
          assert.equal((await (await request(second)).json()).tokenExpired, true)
          assert.equal(
            (
              await request(second, owner, 'PUT', {
                datasetId: '880',
                accessToken: 'sheet-rotated-token',
              })
            ).status,
            200,
          )
          await processConversion(String(waiting._id), new Date(), sheetConversionType)
          assert.equal((await LeadEvent.findById(waiting._id))?.status, 'sent')
          assert.equal(calls.at(-1)?.token, 'Bearer sheet-rotated-token')
          assert.equal((await MetaConnection.findById(connectionId))?.health, 'valid')
          delete process.env.GOOGLE_SHEETS_ADMIN_EMAILS
        },
      )

      await t.test(
        'Disabled stages, absent ID or dataset, consent, invalid connection and old timestamps record skips',
        async () => {
          const noDataset = await MetaConnection.create({
            workspaceId,
            clientId: clientA.memberId,
            fbUserId: '654',
            encryptedUserToken: connectionToken,
            createdBy: owner.userId,
            status: 'active',
          })
          const cases = [
            [await makeLead(), 'Follow-up', 'stage_unmapped'],
            [await makeLead({ metaLeadId: undefined }), 'Contacted', 'no_lead_id'],
            [await makeLead({ consent: 'opted_out' }), 'Contacted', 'lead_opted_out'],
            [
              await makeLead({ metaConnectionId: String(noDataset._id) }),
              'Contacted',
              'no_dataset',
            ],
            [
              await makeLead({ receivedAt: new Date(Date.now() + 60_000) }),
              'Contacted',
              'outside_time_window',
            ],
          ] as const
          const before = calls.length
          for (const [row, stage, reason] of cases) {
            assert.equal((await move(row._id, stage)).status, 200)
            const [event] = await rows(row._id)
            assert.equal(event.status, 'skipped')
            assert.equal(event.errorClass, reason)
            await run(event)
          }
          await MetaConnection.updateOne({ _id: connectionId }, { status: 'revoked' })
          const revoked = await makeLead()
          assert.equal((await move(revoked._id, 'Contacted')).status, 200)
          assert.equal((await rows(revoked._id))[0].errorClass, 'connection_unavailable')
          await MetaConnection.updateOne({ _id: connectionId }, { status: 'active' })
          const old = await makeLead({ receivedAt: new Date(Date.now() - 10 * 86_400_000) })
          await transaction((session) =>
            queueConversion(old, 'New', new Date(Date.now() - 8 * 86_400_000), 'initial', session),
          )
          await run((await rows(old._id))[0])
          assert.equal((await rows(old._id))[0].errorClass, 'outside_time_window')
          assert.equal(calls.length, before)
        },
      )

      await t.test(
        'Bounded retry reuses event IDs and token expiry parks until rotation',
        async () => {
          const retryLead = await makeLead()
          assert.equal((await move(retryLead._id, 'Contacted')).status, 200)
          const [event] = await rows(retryLead._id)
          mode = 'retry'
          let now = new Date()
          const firstCall = calls.length
          for (let n = 1; n <= 5; n++) {
            await run(event, now)
            const [state] = await rows(retryLead._id)
            assert.equal(state.attempts, n)
            if (n < 5) {
              assert.equal(state.nextAttemptAt!.getTime() - now.getTime(), 5000 * 2 ** (n - 1))
              await run(event, now)
              assert.equal(calls.length, firstCall + n)
              now = state.nextAttemptAt!
            } else {
              assert.equal(state.status, 'failed')
              assert.equal(state.fbtraceId, 'retry_trace')
            }
          }
          const retry = '/meta/conversion-events/' + event._id + '/retry'
          assert.equal((await request(retry, otherOwner, 'POST')).status, 404)
          assert.equal((await request(retry, clientB, 'POST')).status, 404)
          assert.equal((await request(retry, assigned, 'POST')).status, 403)
          assert.equal((await request(retry, clientA, 'POST')).status, 202)
          mode = 'expired'
          await run(event)
          assert.equal((await rows(retryLead._id))[0].status, 'pending')
          assert.equal((await rows(retryLead._id))[0].errorClass, 'token_expired')
          assert.equal((await MetaConnection.findById(connectionId))?.health, 'invalid')
          assert.equal((await putDataset(newDatasetToken)).status, 200)
          mode = 'ok'
          await run(event)
          assert.equal((await rows(retryLead._id))[0].status, 'sent')
          assert.ok(
            calls.slice(firstCall).every((call) => call.body.data[0].event_id === event.eventId),
          )
          assert.equal(calls.at(-1)?.token, 'Bearer ' + newDatasetToken)
        },
      )

      await t.test('Meta intake creates one consented initial Lead event', async () => {
        const page = await MetaPage.create({
          workspaceId,
          connectionId,
          pageId: '450',
          encryptedPageToken: metaConfig.tokenCipher.encrypt('synthetic-page-token'),
          webhookSubscribed: true,
        })
        await MetaLeadForm.create({
          workspaceId,
          pageId: String(page._id),
          formId: '555',
          enabled: true,
          campaignConnectionId: campaignId,
        })
        const source = {
          metaPageId: String(page._id),
          pageId: '450',
          formId: '555',
          leadId: '123456789012399',
        }
        assert.equal(await importMetaLead(workspaceId, source), 'processed')
        assert.equal(await importMetaLead(workspaceId, source), 'processed')
        const imported = await Lead.findOne({ workspaceId, metaLeadId: source.leadId })
        const events = await rows(imported?._id)
        assert.equal(events.length, 1)
        assert.equal(events[0].stage, 'New')
        assert.equal(events[0].eventName, 'Lead')
        assert.equal(events[0].status, 'pending')
        await run(events[0])
        assert.equal(calls.at(-1)?.body.data[0].event_name, 'Lead')
      })

      await t.test(
        'Conversion timeline, counts and Pino keep events scoped and secrets out',
        async () => {
          const path = '/leads/' + lead._id
          for (const account of [owner, clientA, assigned]) {
            const result = await (await request(path, account)).json()
            const conversions = result.activities.filter(
              (row: { kind: string }) => row.kind === 'meta.conversion',
            )
            assert.equal(conversions.length, 3)
            const wire = JSON.stringify(conversions)
            for (const secret of [hashedEmail, hashedPhone, datasetToken, lead.metaLeadId!])
              assert.ok(!wire.includes(secret))
          }
          const teammate = await (await request(path, unassigned)).json()
          assert.ok(
            !teammate.activities.some((row: { kind: string }) => row.kind === 'meta.conversion'),
          )
          assert.equal((await request(path, clientB)).status, 404)
          assert.equal((await request(path, otherOwner)).status, 404)
          const healthPath = '/meta/connections/' + connectionId + '/conversion-health'
          assert.equal((await request(healthPath, clientB)).status, 404)
          assert.equal((await request(healthPath, assigned)).status, 403)
          const healthResponse = await request(healthPath, clientA)
          assert.equal(healthResponse.status, 200)
          const health = await healthResponse.json()
          assert.ok(health.counts.skipped > 0)
          assert.ok(
            health.recentSkipped.some(
              (event: { stage: string; errorClass: string }) =>
                event.stage === 'Contacted' && event.errorClass === 'lead_opted_out',
            ),
          )
          assert.ok(
            health.recentSkipped.every(
              (event: { errorClass: string }) => event.errorClass !== 'no_dataset',
            ),
          )
          assert.equal((await request(healthPath, owner)).status, 404)
          assert.equal((await request('/meta/conversion-events/counts', clientA)).status, 403)
          const foreignCounts = await (
            await request('/meta/conversion-events/counts', otherOwner)
          ).json()
          assert.deepEqual(foreignCounts, { pending: 0, sent: 0, failed: 0, skipped: 0, parked: 0 })
          const counts = await (await request('/meta/conversion-events/counts')).json()
          assert.equal(counts.sent, 6)
          assert.ok(counts.skipped >= 6)
          assert.ok(logs.some((line) => line.includes('token_expired')))
          for (const line of logs)
            for (const secret of [
              email.trim(),
              phone,
              datasetToken,
              newDatasetToken,
              connectionToken,
              hashedEmail,
              hashedPhone,
            ])
              assert.ok(!line.includes(secret))
          assert.ok(calls.every((call) => !call.body.test_event_code))
        },
      )

      await t.test(
        'New Page form imports with unknown WhatsApp consent and feedback sends only the lead ID',
        async () => {
          const settings = '/meta/feedback-settings'
          assert.equal(
            (await request(settings, clientA, 'PUT', { enabled: false, sendContact: false }))
              .status,
            403,
          )
          assert.equal(
            (await request(settings, owner, 'PUT', { enabled: false, sendContact: false })).status,
            200,
          )
          const pageCampaign = await SheetConnection.create({
            workspaceId,
            campaignName: 'Test Page',
            kind: 'meta',
          })
          const page = await MetaPage.create({
            workspaceId,
            connectionId,
            pageId: '451',
            encryptedPageToken: metaConfig.tokenCipher.encrypt('synthetic-page-token'),
            webhookSubscribed: true,
            defaultCampaignId: String(pageCampaign._id),
          })
          const source = {
            metaPageId: String(page._id),
            pageId: '451',
            formId: '556',
            leadId: '123456789012398',
          }
          assert.equal(await importMetaLead(workspaceId, source), 'processed')
          assert.equal(await importMetaLead(workspaceId, source), 'processed')
          const imported = await Lead.findOne({ workspaceId, metaLeadId: source.leadId })
          assert.equal(imported?.campaignSheetId, String(pageCampaign._id))
          assert.equal(imported?.consent, 'unknown')
          assert.equal((await rows(imported!._id))[0].errorClass, 'feedback_disabled')
          assert.equal(
            (await request(settings, owner, 'PUT', { enabled: true, sendContact: false })).status,
            400,
          )
          assert.equal(
            (
              await request(settings, owner, 'PUT', {
                enabled: true,
                sendContact: false,
                acknowledgment: 'meta-crm-feedback-v1',
              })
            ).status,
            200,
          )
          assert.equal((await move(imported!._id, 'Interested')).status, 200)
          const qualified = (await rows(imported!._id)).find(
            (event) => event.stage === 'Interested',
          )
          assert.ok(qualified)
          await run(qualified)
          assert.equal((await LeadEvent.findById(qualified._id))?.status, 'sent')
          assert.deepEqual(calls.at(-1)?.body.data[0].user_data, { lead_id: source.leadId })
        },
      )
    } finally {
      globalThis.fetch = http
      logger[stream] = originalStream
      if (api.listening) await new Promise<void>((resolve) => api.close(() => resolve()))
      await disconnectDatabase()
      await db.query('DROP DATABASE IF EXISTS ' + schema)
      await db.end()
    }
  },
)
