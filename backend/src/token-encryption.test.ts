import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { createTokenCipher } from './token-encryption.js'

const first = randomBytes(32).toString('base64')
const second = randomBytes(32).toString('base64')

test('round trips UTF-8 and empty values with a fresh 96-bit IV each time', () => {
  const cipher = createTokenCipher('first', { first })
  const token = 'sample-provider-token 🔐'
  const a = cipher.encrypt(token)
  const b = cipher.encrypt(token)
  const iv = a.split('.')[2]
  assert.equal(Buffer.from(iv, 'base64url').length, 12)
  assert.notEqual(iv, b.split('.')[2])
  assert.equal(cipher.decrypt(a), token)
  assert.equal(cipher.decrypt(cipher.encrypt('')), '')
})

test('writes with the active key and reads previous key versions during rotation', () => {
  const old = createTokenCipher('first', { first })
  const rotated = createTokenCipher('second', { first, second })
  const before = old.encrypt('before')
  const after = rotated.encrypt('after')
  assert.ok(after.startsWith('v1.second.'))
  assert.equal(rotated.decrypt(before), 'before')
  assert.equal(rotated.decrypt(after), 'after')
  assert.throws(() => old.decrypt(after), /Could not decrypt token/)
})

test('rejects malformed fields, tampered payloads and version aliases', () => {
  const cipher = createTokenCipher('first', { first, alias: first })
  const parts = cipher.encrypt('sample').split('.')
  for (const index of [2, 3, 4]) {
    const mutated = [...parts]
    const value = Buffer.from(mutated[index], 'base64url')
    value[0] ^= 1
    mutated[index] = value.toString('base64url')
    assert.throws(() => cipher.decrypt(mutated.join('.')), /Could not decrypt token/)
  }
  assert.throws(
    () => cipher.decrypt(parts.join('.').replace('.first.', '.alias.')),
    /Could not decrypt token/,
  )
  assert.throws(() => cipher.decrypt('v1.first.not-valid'), /Could not decrypt token/)
  assert.throws(() => createTokenCipher('first', { first: 'short' }), /Invalid token encryption/)
  assert.throws(() => createTokenCipher('missing', { first }), /Active token encryption/)
})
