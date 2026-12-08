import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export const encryptionKeyVersionPattern = /^[A-Za-z0-9_-]{1,32}$/

export function isTokenEncryptionKey(value: string) {
  const decoded = Buffer.from(value, 'base64')
  return decoded.length === 32 && decoded.toString('base64') === value
}

function decode(value: string) {
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.toString('base64url') !== value) throw new Error('Invalid encoding.')
  return decoded
}

export function createTokenCipher(activeVersion: string, keys: Readonly<Record<string, string>>) {
  const keyring = new Map<string, Buffer>()
  for (const [version, key] of Object.entries(keys)) {
    if (!encryptionKeyVersionPattern.test(version) || !isTokenEncryptionKey(key)) {
      throw new Error('Invalid token encryption key configuration.')
    }
    keyring.set(version, Buffer.from(key, 'base64'))
  }
  const activeKey = keyring.get(activeVersion)
  if (!activeKey) throw new Error('Active token encryption key is missing.')

  return {
    encrypt(value: string) {
      const iv = randomBytes(12)
      const header = 'v1.' + activeVersion
      const cipher = createCipheriv('aes-256-gcm', activeKey, iv, { authTagLength: 16 })
      cipher.setAAD(Buffer.from(header))
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      return [
        header,
        iv.toString('base64url'),
        ciphertext.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
      ].join('.')
    },
    decrypt(envelope: string) {
      try {
        const [format, version, nonce, payload, tag, ...rest] = envelope.split('.')
        if (
          format !== 'v1' ||
          rest.length ||
          nonce === undefined ||
          payload === undefined ||
          tag === undefined
        ) {
          throw new Error('Invalid envelope.')
        }
        const key = keyring.get(version)
        const iv = decode(nonce)
        const authTag = decode(tag)
        if (!key || iv.length !== 12 || authTag.length !== 16) throw new Error('Invalid envelope.')
        const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
        decipher.setAAD(Buffer.from(format + '.' + version))
        decipher.setAuthTag(authTag)
        return Buffer.concat([decipher.update(decode(payload)), decipher.final()]).toString('utf8')
      } catch {
        throw new Error('Could not decrypt token.')
      }
    },
  }
}
