import type { Model, UpdateQuery } from 'mongoose'
import { connectDatabase, disconnectDatabase } from './database.js'
import { sheetFeedbackConfig } from './meta-config.js'
import { log } from './logging.js'
import { FacebookPage, Integration, MetaConnection, MetaDataset, MetaPage } from './models.js'

const args = process.argv.slice(2)
if (args.length > 1 || (args.length === 1 && !['--apply', '--dry-run'].includes(args[0]))) {
  log.error('Usage: rotate-meta-credentials [--dry-run|--apply]')
  process.exitCode = 1
} else {
  try {
    if (!sheetFeedbackConfig.configured) throw new Error('Meta token encryption is not configured.')
    const { settings, tokenCipher } = sheetFeedbackConfig
    const activePrefix = 'v1.' + settings.TOKEN_ENCRYPTION_KEY_VERSION + '.'
    const apply = args[0] === '--apply'
    const counts = { current: 0, eligible: 0, rotated: 0, failed: 0, changedConcurrently: 0 }

    async function rotate<K extends string, T extends Partial<Record<K, string>>>(
      model: Model<T>,
      field: K,
      scope: Record<string, string> = {},
    ) {
      const rows = await model
        .find(scope)
        .select('+' + field)
        .lean()
      for (const row of rows) {
        const previous = (row as Partial<Record<K, string>>)[field]
        if (!previous?.startsWith('v1.')) continue
        try {
          const value = tokenCipher.decrypt(previous)
          if (previous.startsWith(activePrefix)) {
            counts.current++
            continue
          }
          counts.eligible++
          if (apply) {
            const result = await model.updateOne({ ...scope, _id: row._id, [field]: previous }, {
              $set: { [field]: tokenCipher.encrypt(value) },
            } as UpdateQuery<T>)
            if (result.modifiedCount) counts.rotated++
            else counts.changedConcurrently++
          }
        } catch {
          counts.failed++
        }
      }
    }

    await connectDatabase(
      [MetaConnection, MetaPage, MetaDataset, FacebookPage, Integration],
      undefined,
      false,
    )
    await rotate(MetaConnection, 'encryptedUserToken')
    await rotate(MetaPage, 'encryptedPageToken')
    await rotate(MetaDataset, 'encryptedAccessToken')
    await rotate(FacebookPage, 'credential')
    await rotate(Integration, 'credential', { provider: 'facebook' })
    log.info({ mode: apply ? 'apply' : 'dry-run', ...counts }, 'Meta key rotation scan finished')
    if (counts.failed || counts.changedConcurrently) process.exitCode = 1
  } catch {
    log.error('Meta key rotation failed. Check the database and the configured keyring.')
    process.exitCode = 1
  } finally {
    await disconnectDatabase()
  }
}
