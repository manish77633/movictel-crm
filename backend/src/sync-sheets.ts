import mongoose from 'mongoose'
import { required } from './config.js'
import { Lead, LeadDigest, Notification } from './models.js'
import { flushLeadDigests } from './lead-notifications.js'
import { prepareSheetConnections, syncDueSheets } from './sheet-sources.js'

try {
  await mongoose.connect(required('MONGODB_URI'))
  await Promise.all([Lead.init(), LeadDigest.init(), Notification.init()])
  await prepareSheetConnections()
  await syncDueSheets((message) => {
    console.error(message)
    process.exitCode = 1
  }, new Date())
  await flushLeadDigests((message) => console.error(message))
} catch {
  console.error('Could not run Google Sheets sync. Check MongoDB and backend credentials.')
  process.exitCode = 1
} finally {
  await mongoose.disconnect()
}
