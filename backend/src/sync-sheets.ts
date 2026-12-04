import { connectDatabase, disconnectDatabase } from './database.js'
import { models } from './models.js'
import { flushLeadDigests } from './lead-notifications.js'
import { syncDueSheets } from './sheet-sources.js'

try {
  await connectDatabase(models)
  await syncDueSheets((message) => {
    console.error(message)
    process.exitCode = 1
  }, new Date())
  await flushLeadDigests((message) => console.error(message))
} catch {
  console.error('Could not run Google Sheets sync. Check MySQL and backend credentials.')
  process.exitCode = 1
} finally {
  await disconnectDatabase()
}
