import pino from 'pino'
import { connectDatabase, disconnectDatabase } from './database.js'
import { flushLeadDigests } from './lead-notifications.js'
import { drainMetaEvents } from './incoming.js'
import { models } from './models.js'
import { syncDueMetaForms } from './meta-poll.js'

const log = pino()
try {
  await connectDatabase(models)
  await syncDueMetaForms((formId) => {
    log.warn({ formId }, 'Meta form poll failed')
    process.exitCode = 1
  })
  await drainMetaEvents()
  await flushLeadDigests(() => log.warn('Could not deliver Meta lead digests'))
} catch {
  log.error('Could not run Meta intake')
  process.exitCode = 1
} finally {
  await disconnectDatabase()
}
