import { log } from './logging.js'

type Dispatch = (eventId: string) => Promise<unknown>
let dispatch: Dispatch | undefined
const pending = new Set<string>()
const parallel = 5
let active = 0

export function registerMetaDispatch(handler?: Dispatch) {
  dispatch = handler
  drain()
}

function drain() {
  while (dispatch && active < parallel && pending.size) {
    const eventId = pending.values().next().value!
    pending.delete(eventId)
    const handler = dispatch
    active++
    void Promise.resolve()
      .then(() => handler(eventId))
      .catch(() => log.warn({ eventId }, 'Meta immediate delivery failed; queued for recovery'))
      .finally(() => {
        active--
        drain()
      })
  }
}

export function dispatchMetaEvents(ids: string[]) {
  if (!dispatch) return
  for (const id of ids) {
    if (pending.size >= 1000) break
    pending.add(id)
  }
  drain()
}

let workerConnected = false
export function setMetaWorkerConnected(value: boolean) {
  workerConnected = value
}
export function metaDeliveryRuntime() {
  return { workerEnabled: workerConnected, redis: workerConnected ? 'connected' : 'fallback' }
}
