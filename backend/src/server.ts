import { createServer } from 'node:http'
import { connectDatabase, disconnectDatabase, pruneExpiredRecords } from './database.js'
import { Server } from 'socket.io'
import { app, log } from './app.js'
import { allowsFrontendOrigin, env, required } from './config.js'
import { Member, models } from './models.js'
import { readAccess, registerSockets } from './runtime.js'
import { sessionCookieName, validSessionSlot } from './session-slot.js'
import { metaDeliveryRuntime, registerMetaDispatch } from './meta-dispatch.js'
import { processMetaDelivery } from './meta-intake.js'
import { startWorker } from './worker.js'
import { bootstrapAdmin } from './auth.js'
import { flushLeadDigests, registerLeadDigestDispatcher } from './lead-notifications.js'
import { syncDueSheets } from './sheet-sources.js'
import { checkDueMetaTokens } from './meta-health.js'
import { drainConversions, drainSheetFeedback } from './meta-conversions.js'
import { drainMetaEvents } from './incoming.js'
import { syncDueMetaForms } from './meta-poll.js'
import { metaConfig, sheetFeedbackConfig } from './meta-config.js'

process.on('unhandledRejection', () => {
  log.error({ subsystem: 'background' }, 'Unhandled background rejection')
})

required('ACCESS_SECRET')
await connectDatabase(models)
await bootstrapAdmin()
if (!metaConfig.configured) {
  log.info(
    { fields: metaConfig.fields },
    'Meta Lead Ads disabled: configuration missing or invalid.',
  )
}
const server = createServer(app)
const io = new Server(server, {
  allowRequest: (req, done) => done(null, allowsFrontendOrigin(req.headers.origin)),
})
registerSockets(io)
io.use(async (socket, next) => {
  try {
    const slot = socket.handshake.auth.sessionSlot
    if (slot !== undefined && !validSessionSlot(slot)) {
      next(new Error('Workspace access denied.'))
      return
    }
    const name = sessionCookieName('access', slot)
    const match = socket.request.headers.cookie?.match(
      new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'),
    )
    const userId = await readAccess(match?.[1])
    const workspaceId = socket.handshake.auth.workspaceId
    if (
      !userId ||
      typeof workspaceId !== 'string' ||
      !/^[a-f0-9]{24}$/.test(workspaceId) ||
      !(await Member.exists({ workspaceId, userId }))
    ) {
      next(new Error('Workspace access denied.'))
      return
    }
    socket.data.workspaceId = workspaceId
    socket.data.userId = userId
    next()
  } catch {
    next(new Error('Connection is unavailable.'))
  }
})
io.on('connection', (socket) => {
  void socket.join(socket.data.workspaceId)
  void socket.join(socket.data.workspaceId + ':user:' + socket.data.userId)
  const timer = setInterval(() => {
    void Member.exists({ workspaceId: socket.data.workspaceId, userId: socket.data.userId })
      .then((member) => {
        if (!member) socket.disconnect(true)
      })
      .catch(() => socket.disconnect(true))
  }, 15000)
  socket.once('disconnect', () => clearInterval(timer))
})
const worker =
  env.RUN_WORKER === 'false' || !env.REDIS_URL
    ? undefined
    : await startWorker().catch(() => {
        log.warn('Queue unavailable; using MariaDB delivery fallback')
        return undefined
      })
if (!worker) registerMetaDispatch(processMetaDelivery)
log.info(
  {
    ...metaDeliveryRuntime(),
    autoSync: metaConfig.configured && metaConfig.settings.META_AUTO_SYNC,
    pollIntervalSeconds: metaConfig.configured
      ? (metaConfig.settings.META_POLL_INTERVAL_SECONDS ?? null)
      : null,
  },
  'Meta delivery runtime',
)
server.listen(Number(env.PORT || 4000), () => log.info('movictel-crm API listening'))
let sheetSync: Promise<void> | undefined
function pollSheets() {
  if (
    sheetSync ||
    env.SHEETS_AUTO_SYNC === 'false' ||
    !env.GOOGLE_SHEETS_CLIENT_EMAIL ||
    !env.GOOGLE_SHEETS_PRIVATE_KEY
  )
    return
  sheetSync = syncDueSheets((message) => log.warn(message))
    .catch(() => log.error('Could not scan for due Google Sheets connections.'))
    .finally(() => {
      sheetSync = undefined
    })
}
const sheetTimer = setInterval(pollSheets, 10_000)
let metaHealthRun: Promise<void> | undefined
function pollMetaHealth() {
  if (metaHealthRun || !metaConfig.configured || !metaConfig.settings.META_AUTO_SYNC) return
  metaHealthRun = checkDueMetaTokens(() => log.warn('Could not check a Meta token.'))
    .catch(() => log.error('Could not scan Meta token health.'))
    .finally(() => {
      metaHealthRun = undefined
    })
}
const metaHealthTimer = setInterval(pollMetaHealth, 60_000)
metaHealthTimer.unref()
pollMetaHealth()
let metaIntakeRun: Promise<void> | undefined
function pollMetaIntake() {
  if (metaIntakeRun || !metaConfig.configured) return
  metaIntakeRun = Promise.allSettled([
    syncDueMetaForms((formId) => log.warn({ formId }, 'Meta form poll failed')),
    worker ? Promise.resolve() : drainConversions(),
  ])
    .then((results) => {
      if (results.some((result) => result.status === 'rejected'))
        log.warn('Could not run Meta intake.')
    })
    .finally(() => {
      metaIntakeRun = undefined
    })
}
const metaIntakeTimer = setInterval(pollMetaIntake, 5_000)
metaIntakeTimer.unref()
pollMetaIntake()
let sheetFeedbackRun: Promise<void> | undefined
function pollSheetFeedback() {
  if (sheetFeedbackRun || !sheetFeedbackConfig.configured) return
  sheetFeedbackRun = drainSheetFeedback()
    .catch(() => log.warn('Could not run Google Sheets Meta feedback.'))
    .finally(() => {
      sheetFeedbackRun = undefined
    })
}
const sheetFeedbackTimer = setInterval(pollSheetFeedback, 5_000)
sheetFeedbackTimer.unref()
pollSheetFeedback()
let deliveryScan: Promise<void> | undefined
const deliveryTimer = setInterval(
  () => {
    if (deliveryScan || !metaConfig.configured) return
    deliveryScan = drainMetaEvents()
      .catch(() => log.warn('Could not scan pending Meta deliveries'))
      .finally(() => {
        deliveryScan = undefined
      })
  },
  worker ? 5000 : 1000,
)
deliveryTimer.unref()
let digestRun: Promise<void> | undefined
let newDigestReady = false
function notifyDigestReady() {
  if (digestRun) newDigestReady = true
  else pollDigests()
}
function pollDigests() {
  if (digestRun) return
  digestRun = flushLeadDigests((message) => log.warn(message))
    .catch(() => log.error('Could not process lead summary emails.'))
    .finally(() => {
      digestRun = undefined
      if (newDigestReady) {
        newDigestReady = false
        pollDigests()
      }
    })
}
const digestTimer = setInterval(pollDigests, 15_000)
digestTimer.unref()
registerLeadDigestDispatcher(notifyDigestReady)
pollDigests()
sheetTimer.unref()
pollSheets()
const expiryTimer = setInterval(
  () => {
    void pruneExpiredRecords().catch(() => log.warn('Could not prune expired records.'))
  },
  60 * 60 * 1000,
)
expiryTimer.unref()
async function shutdown() {
  clearInterval(expiryTimer)
  clearInterval(sheetTimer)
  clearInterval(metaHealthTimer)
  clearInterval(metaIntakeTimer)
  clearInterval(sheetFeedbackTimer)
  clearInterval(deliveryTimer)
  registerMetaDispatch()
  await deliveryScan
  clearInterval(digestTimer)
  registerLeadDigestDispatcher()
  newDigestReady = false
  await digestRun
  io.close()
  await worker?.()
  await sheetSync
  await metaHealthRun
  await metaIntakeRun
  await sheetFeedbackRun
  await disconnectDatabase()
}
process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())
