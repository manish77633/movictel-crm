import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { readMetaConfig } from './meta-config.js'
import { createTokenCipher } from './token-encryption.js'

const input = {
  META_APP_ID: '123456',
  META_APP_SECRET: 'example-secret',
  META_WEBHOOK_VERIFY_TOKEN: 'example-verify-token',
  META_OAUTH_REDIRECT_URI: 'https://crm.example.test/api/v1/meta/callback',
  META_GRAPH_VERSION: 'v25.0',
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  META_FRONTEND_REDIRECT_URL: 'http://localhost:3000/workspace',
}

test('missing, blank, or invalid configuration disables Meta without exposing values', () => {
  assert.equal(readMetaConfig({}).configured, false)
  const disabled = readMetaConfig({
    ...input,
    META_APP_SECRET: '  ',
    META_OAUTH_REDIRECT_URI: 'http://remote.example.test/callback',
    TOKEN_ENCRYPTION_KEY: 'private-invalid-key',
    META_AUTO_SYNC: 'yes',
  })
  assert.deepEqual(disabled, {
    configured: false,
    fields: [
      'META_APP_SECRET',
      'META_OAUTH_REDIRECT_URI',
      'TOKEN_ENCRYPTION_KEY',
      'META_AUTO_SYNC',
    ],
  })
})

test('valid configuration defaults sync off and makes previous tokens readable', () => {
  const old = randomBytes(32).toString('base64')
  const previousToken = createTokenCipher('old', { old }).encrypt('previous')
  const checked = readMetaConfig({
    ...input,
    TOKEN_ENCRYPTION_KEY_VERSION: 'new',
    TOKEN_ENCRYPTION_PREVIOUS_KEYS: JSON.stringify({ old }),
  })
  assert.ok(checked.configured)
  assert.equal(checked.settings.META_AUTO_SYNC, false)
  assert.equal(checked.tokenCipher.decrypt(previousToken), 'previous')
  assert.ok(checked.tokenCipher.encrypt('next').startsWith('v1.new.'))
  assert.equal(
    readMetaConfig({ ...input, TOKEN_ENCRYPTION_PREVIOUS_KEYS: 'invalid' }).configured,
    false,
  )
  assert.equal(
    readMetaConfig({ ...input, TOKEN_ENCRYPTION_PREVIOUS_KEYS: JSON.stringify({ '1': old }) })
      .configured,
    false,
  )
})
