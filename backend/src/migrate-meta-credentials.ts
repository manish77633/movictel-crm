import pino from 'pino'
import { connectDatabase, disconnectDatabase } from './database.js'
import { migrateMetaCredentials } from './meta-credentials.js'
import { FacebookPage, Integration } from './models.js'

const log = pino()
const args = process.argv.slice(2)
if (args.length > 1 || (args.length && !['--dry-run', '--apply'].includes(args[0]))) {
  log.error('Usage: migrate-meta-credentials [--dry-run|--apply]')
  process.exitCode = 1
} else {
  try {
    const apply = args[0] === '--apply'
    await connectDatabase([FacebookPage, Integration], undefined, false)
    const result = await migrateMetaCredentials(apply)
    log.info({ mode: apply ? 'apply' : 'dry-run', ...result }, 'Meta credential scan finished')
    if (result.failed) process.exitCode = 1
  } catch {
    log.error('Could not migrate Meta credentials. Check database and encryption configuration.')
    process.exitCode = 1
  } finally {
    await disconnectDatabase()
  }
}
