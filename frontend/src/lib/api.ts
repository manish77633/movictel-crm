const sessionHeader = 'x-crm-session'
const sessionStorageKey = 'movictel-crm-session'
const validSlot = (value: string | null): value is string =>
  Boolean(value && /^[a-f0-9]{32}$/.test(value))
let tabSession = ''
const refreshing = new Map<string, Promise<Response>>()
const sessionStarts = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/verify',
  '/auth/accept-invite',
])

function newSlot() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

function saveSlot(slot: string) {
  tabSession = slot
  try {
    sessionStorage.setItem(sessionStorageKey, slot)
  } catch {
    // Keep the session for the current document if browser storage is unavailable.
  }
}

export function getSessionSlot() {
  if (tabSession) return tabSession
  const url = new URL(window.location.href)
  const previewSlot = new URLSearchParams(url.hash.slice(1)).get('crm-session')
  if (
    url.pathname === '/workspace' &&
    url.searchParams.has('clientPreview') &&
    validSlot(previewSlot)
  ) {
    saveSlot(previewSlot)
    url.hash = ''
    window.history.replaceState(null, '', url)
    return previewSlot
  }
  let stored: string | null = null
  try {
    stored = sessionStorage.getItem(sessionStorageKey)
  } catch {}
  const slot = validSlot(stored) ? stored : newSlot()
  saveSlot(slot)
  return slot
}

export function clientPreviewLink(workspace: string, memberId: string) {
  const query = new URLSearchParams({ workspace, clientPreview: memberId, view: 'Overview' })
  return '/workspace?' + query + '#crm-session=' + getSessionSlot()
}

export async function apiRequest(
  path: string,
  workspace?: string,
  method = 'GET',
  body?: unknown,
  previewEdit = false,
) {
  const startsSession = sessionStarts.has(path)
  const slot = startsSession ? newSlot() : getSessionSlot()
  const options: RequestInit = {
    method,
    headers: {
      [sessionHeader]: slot,
      ...(workspace && { 'x-workspace-id': workspace }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(previewEdit && { 'x-client-preview-edit': '1' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  }
  async function send() {
    try {
      return await fetch('/api/v1' + path, options)
    } catch {
      throw new Error('The CRM service could not be reached. Try again in a moment.')
    }
  }
  const refresh = () =>
    fetch('/api/v1/auth/refresh', {
      method: 'POST',
      headers: { [sessionHeader]: slot },
      credentials: 'same-origin',
    })
  let response = await send()
  if (startsSession && response.ok && response.headers.get('x-crm-session-started') === '1') {
    saveSlot(slot)
  }
  if (response.status === 401 && !path.startsWith('/auth/')) {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      response = await navigator.locks.request('movictel-crm-session-' + slot, async () => {
        const retried = await send()
        if (retried.status !== 401) return retried
        return (await refresh()).ok ? send() : retried
      })
    } else {
      let pending = refreshing.get(slot)
      if (!pending) {
        pending = refresh().finally(() => refreshing.delete(slot))
        refreshing.set(slot, pending)
      }
      if ((await pending).ok) response = await send()
    }
  }
  return response
}

export async function api<T>(
  path: string,
  workspace?: string,
  method = 'GET',
  body?: unknown,
  previewEdit = false,
): Promise<T> {
  const response = await apiRequest(path, workspace, method, body, previewEdit)
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    const fallback =
      response.status >= 500
        ? 'The CRM service is temporarily unavailable. Try again in a moment.'
        : 'The CRM could not complete the request. Try again.'
    throw new Error(typeof error?.error === 'string' ? error.error : fallback)
  }
  return response.json()
}
