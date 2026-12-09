import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { required } from './config.js'
import { failure } from './runtime.js'

const providerError = z.object({
  error: z.object({
    code: z.number().optional(),
    error_subcode: z.number().optional(),
    is_transient: z.boolean().optional(),
    fbtrace_id: z
      .string()
      .max(128)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional()
      .catch(undefined),
  }),
})
export class GraphError extends Error {
  readonly status = 502
  constructor(
    readonly kind:
      | 'not_found'
      | 'token_expired'
      | 'permission_missing'
      | 'rate_limited'
      | 'transient'
      | 'provider_error',
    readonly fbtraceId?: string,
  ) {
    super('Meta could not complete this operation.')
  }
}
export function graphUsageDelay(headers: Headers) {
  const highUsage = z.record(z.string(), z.unknown())
  for (const name of ['x-app-usage', 'x-business-use-case-usage']) {
    const header = headers.get(name)
    if (!header) continue
    try {
      const usage = highUsage.parse(JSON.parse(header))
      const reports = name === 'x-app-usage' ? [usage] : Object.values(usage).flat()
      const saturated = reports.some((report) => {
        const fields = highUsage.safeParse(report)
        return (
          fields.success &&
          ['call_count', 'total_cputime', 'total_time'].some(
            (key) => typeof fields.data[key] === 'number' && Number(fields.data[key]) >= 80,
          )
        )
      })
      if (saturated) return 1000
    } catch {
      // Ignore malformed provider telemetry.
    }
  }
  return 0
}

let throttleUntil = 0

export async function graph<T>(
  path: string,
  token?: string,
  query: Record<string, string> = {},
  body?: object,
  method = body ? 'POST' : 'GET',
) {
  const version = z
    .string()
    .regex(/^v\d+\.\d+$/)
    .parse(required('META_GRAPH_VERSION'))
  const url = new URL('https://graph.facebook.com/' + version + '/' + path)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  for (let attempt = 0; ; attempt++) {
    await delay(Math.max(0, throttleUntil - Date.now()))
    let response: Response | undefined
    let payload: unknown
    try {
      response = await fetch(url, {
        method,
        redirect: 'error',
        headers: {
          ...(token && { Authorization: 'Bearer ' + token }),
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      })
      payload = await response.json()
    } catch {
      // Fetch errors may include credential-bearing request URLs.
    }
    if (response)
      throttleUntil = Math.max(throttleUntil, Date.now() + graphUsageDelay(response.headers))
    const result = providerError.safeParse(payload)
    if (response?.ok && payload !== undefined && !result.success) return payload as T
    const code = result.data?.error.code
    const kind =
      code === 190 || response?.status === 401
        ? 'token_expired'
        : response?.status === 429 || [4, 17, 32, 613].includes(code ?? 0)
          ? 'rate_limited'
          : /^\d+$/.test(path) &&
              (response?.status === 404 ||
                code === 803 ||
                (code === 100 && result.data?.error.error_subcode === 33))
            ? 'not_found'
            : code === 10 ||
                (code !== undefined && code >= 200 && code < 300) ||
                response?.status === 403
              ? 'permission_missing'
              : !response || response.status >= 500 || result.data?.error.is_transient
                ? 'transient'
                : 'provider_error'
    if (
      attempt >= 2 ||
      !['rate_limited', 'transient'].includes(kind) ||
      (method === 'POST' && !path.endsWith('/subscribed_apps'))
    )
      throw new GraphError(kind, result.data?.error.fbtrace_id)
    const retryAfter = Number(response?.headers.get('retry-after'))
    await delay(Math.min(5000, Math.max(250 * 2 ** attempt, retryAfter * 1000 || 0)))
  }
}

export async function setLeadgenSubscription(pageId: string, token: string, enabled: boolean) {
  const result = await graph(
    pageId + '/subscribed_apps',
    token,
    {},
    enabled ? { subscribed_fields: 'leadgen' } : undefined,
    enabled ? 'POST' : 'DELETE',
  )
  if (!z.object({ success: z.literal(true) }).safeParse(result).success)
    throw new GraphError('provider_error')
}

const listSchema = z.object({
  data: z.array(z.unknown()),
  paging: z
    .object({
      cursors: z.object({ after: z.string().optional() }).optional(),
      next: z.string().optional(),
    })
    .optional(),
})
export async function graphList<T>(
  path: string,
  token: string,
  fields: string,
  query: Record<string, string> = {},
  onPage?: () => Promise<void>,
) {
  const result: T[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < 100; page++) {
    const list = listSchema.parse(
      await graph(path, token, {
        ...query,
        fields,
        limit: '100',
        ...(cursor && { after: cursor }),
      }),
    )
    await onPage?.()
    result.push(...(list.data as T[]))
    if (!list.paging?.next) return result
    cursor = list.paging.cursors?.after
    if (!cursor || seen.has(cursor)) return failure(502, 'Meta returned invalid pagination.')
    seen.add(cursor)
  }
  return failure(502, 'Too many Meta results to synchronize in one pass.')
}

export const tokenResult = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive().optional(),
})
