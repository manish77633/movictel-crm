import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import mysql from 'mysql2/promise'
import { app } from './app.js'
import { connectDatabase, disconnectDatabase } from './database.js'
import { Lead, LeadEvent, MetaConnection, MetaPage, models } from './models.js'
import { createTokenCipher } from './token-encryption.js'

test(
  'additive Meta models enforce SQL uniqueness and keep tokens out of default reads',
  {
    skip: !process.env.TEST_MYSQL_URL,
  },
  async () => {
    const url = new URL(process.env.TEST_MYSQL_URL!)
    const database = 'relay_meta_test_' + randomBytes(8).toString('hex')
    const admin = await mysql.createConnection(url.toString())
    try {
      await admin.query('CREATE DATABASE ' + database)
      url.pathname = '/' + database
      await connectDatabase(models, url.toString())
      const workspaceId = 'a'.repeat(24)
      const otherWorkspace = 'b'.repeat(24)
      const [a, b] = await Lead.create([
        { workspaceId, name: 'Existing Sheets lead', source: 'Google Sheets', externalId: 'old' },
        { workspaceId, name: 'Existing manual lead' },
      ])
      const duplicate = { code: 11000 }
      await assert.rejects(
        Lead.create({ workspaceId, source: 'Google Sheets', externalId: 'old' }),
        duplicate,
      )
      const lead = await Lead.create({ workspaceId, metaLeadId: '10001', metaFormId: '20001' })
      assert.equal((await Lead.findOne({ workspaceId, metaLeadId: '10001' }))?.metaFormId, '20001')
      await assert.rejects(Lead.create({ workspaceId, metaLeadId: '10001' }), duplicate)
      await Lead.create({ workspaceId: otherWorkspace, metaLeadId: '10001' })
      assert.equal((await Lead.findById(a._id))?.metaLeadId, undefined)
      assert.equal((await Lead.findById(b._id))?.name, 'Existing manual lead')

      const cipher = createTokenCipher('1', { '1': randomBytes(32).toString('base64') })
      const encryptedUserToken = cipher.encrypt('test-user-token')
      const encryptedPageToken = cipher.encrypt('test-page-token')
      const connection = await MetaConnection.create({
        workspaceId,
        fbUserId: '100',
        createdBy: 'operator',
        encryptedUserToken,
      })
      const page = await MetaPage.create({
        workspaceId,
        connectionId: String(connection._id),
        pageId: '200',
        encryptedPageToken,
      })
      assert.equal(
        (await MetaConnection.findById(connection._id).lean())?.encryptedUserToken,
        undefined,
      )
      assert.equal((await MetaPage.findById(page._id).lean())?.encryptedPageToken, undefined)
      const selected = await MetaPage.findById(page._id).select('+encryptedPageToken').lean()
      assert.equal(cipher.decrypt(selected!.encryptedPageToken!), 'test-page-token')

      await LeadEvent.create({
        workspaceId,
        leadId: String(lead._id),
        type: 'converted',
        eventId: 'event-1',
      })
      await assert.rejects(
        LeadEvent.create({
          workspaceId: otherWorkspace,
          leadId: String(lead._id),
          type: 'converted',
          eventId: 'event-1',
        }),
        duplicate,
      )
    } finally {
      await disconnectDatabase()
      try {
        await admin.query('DROP DATABASE IF EXISTS ' + database)
      } finally {
        await admin.end()
      }
    }
  },
)

test('the Meta configuration endpoint requires authentication', async () => {
  const server = createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const response = await fetch(
      'http://127.0.0.1:' + address.port + '/api/v1/integrations/meta/status',
    )
    assert.equal(response.status, 401)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
