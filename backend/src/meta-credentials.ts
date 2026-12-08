import type { Model } from 'mongoose'
import { metaSettings } from './facebook-oauth.js'
import { FacebookPage, Integration } from './models.js'
import { unseal } from './security.js'

export function readFacebookCredential(value: string) {
  return value.startsWith('v1.') ? metaSettings().tokenCipher.decrypt(value) : unseal(value)
}

export async function migrateMetaCredentials(apply = false) {
  const { tokenCipher } = metaSettings()
  const result = { eligible: 0, migrated: 0, skipped: 0, failed: 0 }
  async function migrate<T extends { credential?: string }>(
    model: Model<T>,
    scope: Record<string, string>,
  ) {
    const rows = await model.find(scope).select('+credential').lean()
    for (const row of rows) {
      const previous = row.credential
      if (!previous) continue
      let token: string
      try {
        token = readFacebookCredential(previous)
      } catch {
        result.failed++
        continue
      }
      if (previous.startsWith('v1.')) {
        result.skipped++
        continue
      }
      result.eligible++
      if (apply) {
        const encrypted = tokenCipher.encrypt(token)
        const changed = await model.updateOne(
          { ...scope, _id: row._id, credential: previous },
          { $set: { credential: encrypted } },
        )
        result.migrated += changed.modifiedCount
      }
    }
  }
  await migrate(FacebookPage, {})
  await migrate(Integration, { provider: 'facebook' })
  return result
}
