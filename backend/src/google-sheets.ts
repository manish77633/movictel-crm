import { createSign } from 'node:crypto'
import { env } from './config.js'
import { failure } from './runtime.js'

export function parseSheetLink(input: string) {
  const url = new URL(input)
  const match = /^\/spreadsheets\/d\/([\w-]{1,200})(?:\/edit)?\/?$/.exec(url.pathname)
  const gid = new URLSearchParams(url.hash.slice(1)).get('gid') ?? url.searchParams.get('gid')
  if (
    url.origin !== 'https://docs.google.com' ||
    url.username ||
    url.password ||
    !match ||
    (gid !== null && !/^\d{1,10}$/.test(gid))
  )
    throw new Error('Paste a Google Sheets link.')
  return { spreadsheetId: match[1], sheetId: gid === null ? undefined : Number(gid) }
}

const aliases = {
  externalId: ['lead_id', 'leadgen_id', 'leadgenid', 'meta_lead_id', 'id'],
  name: ['full_name', 'name', 'your_name'],
  firstName: ['first_name'],
  lastName: ['last_name'],
  phone: ['phone_number', 'phone', 'mobile_number', 'mobile'],
  email: ['email', 'email_address'],
  company: ['company_name', 'company', 'business_name'],
  campaign: ['campaign_name', 'campaign'],
}
const dateHeaders = [
  'created_time',
  'lead_created_time',
  'lead_created_at',
  'lead_creation_date',
  'lead_created_date',
  'lead_date',
  'date_of_lead',
  'lead_received_at',
  'received_date',
  'date_received',
  'submission_date',
  'submitted_at',
  'submitted_on',
  'created_at',
  'created_date',
  'creation_date',
  'submitted_time',
  'timestamp',
  'date',
]
const headerKey = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '_')
    .replace(/^_|_$/g, '')

const privateSheetHeaders = new Set([
  ...aliases.externalId,
  ...dateHeaders,
  'ad_id',
  'ad_name',
  'adset_id',
  'adset_name',
  'ad_set_id',
  'ad_set_name',
  'campaign_id',
  ...aliases.campaign,
  'form_id',
  'form_name',
  'page_id',
  'page_name',
])

export function sheetAnswerFields(fields: unknown[]) {
  return fields.flatMap((field) => {
    if (
      !field ||
      typeof field !== 'object' ||
      !('label' in field) ||
      typeof field.label !== 'string' ||
      !('value' in field) ||
      typeof field.value !== 'string'
    )
      return []
    return field.label.trim() && !privateSheetHeaders.has(headerKey(field.label))
      ? [{ label: field.label, value: field.value }]
      : []
  })
}

export function normalizeSheetPlatform(value: unknown) {
  const platform = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (platform === 'fb' || platform === 'facebook') return 'Facebook'
  if (platform === 'ig' || platform === 'instagram') return 'Instagram'
}

export function sheetLeadPlatform(fields?: unknown[]) {
  const platform = fields?.find(
    (field): field is { label: string; value?: unknown } =>
      !!field &&
      typeof field === 'object' &&
      'label' in field &&
      typeof field.label === 'string' &&
      field.label.trim().toLowerCase() === 'platform',
  )
  return normalizeSheetPlatform(platform?.value)
}

function dateOrder(locale?: string) {
  if (!locale) return undefined
  try {
    return new Intl.DateTimeFormat(locale.replaceAll('_', '-'), {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      timeZone: 'UTC',
    })
      .formatToParts(new Date(Date.UTC(2020, 10, 23)))
      .find(({ type }) => type === 'month' || type === 'day')?.type
  } catch {
    return undefined
  }
}

function calendarDay(value: string, order?: Intl.DateTimeFormatPartTypes) {
  const text = value.trim()
  let year: number, month: number, day: number
  const yearFirst = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?=$|[T\s])/.exec(text)
  const numeric = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?=$|\s)/.exec(text)
  if (yearFirst) {
    year = Number(yearFirst[1])
    month = Number(yearFirst[2])
    day = Number(yearFirst[3])
  } else if (numeric) {
    const [, first, second, yearPart] = numeric.map(Number)
    year = numeric[3].length === 2 ? 2000 + yearPart : yearPart
    if (first > 12 || (second <= 12 && order === 'day')) {
      day = first
      month = second
    } else if (second > 12 || order === 'month' || first === second) {
      month = first
      day = second
    } else {
      return null
    }
  } else {
    return null
  }
  if (year < 1900 || year > 9999) return null
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null
  return date.toISOString().slice(0, 10)
}

export function sheetLeadTimestamp(
  fields: { label: string; value: string }[],
  order?: Intl.DateTimeFormatPartTypes,
) {
  const values = new Map(fields.map(({ label, value }) => [headerKey(label), value]))
  for (const header of dateHeaders) {
    const value = values.get(header)
    if (!value) continue
    const date = calendarDay(value, order)
    if (date)
      return {
        date,
        time: value
          .trim()
          .match(
            /(?:T|\s)(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s?[AP]M)?(?:\s?(?:Z|[+-]\d{2}:?\d{2}))?)/i,
          )?.[1],
      }
  }
  return null
}

export function sheetLeadDate(
  fields: { label: string; value: string }[],
  order?: Intl.DateTimeFormatPartTypes,
) {
  return sheetLeadTimestamp(fields, order)?.date ?? null
}

export function parseSheetRows(values: string[][], locale?: string) {
  const [header = [], ...rows] = values
  const headers = header.map((cell) => headerKey(String(cell)))
  const order = dateOrder(locale)
  const columns = Object.fromEntries(
    Object.entries(aliases).map(([field, names]) => [
      field,
      names.map((name) => headers.indexOf(name)).find((index) => index >= 0) ?? -1,
    ]),
  )
  if (
    columns.externalId < 0 ||
    [columns.name, columns.firstName, columns.lastName, columns.email, columns.phone].every(
      (index) => index < 0,
    )
  )
    return failure(422, 'The first row needs a Lead ID column and a name, phone, or email column.')

  let skipped = 0
  const leads = new Map<
    string,
    {
      externalId: string
      name: string
      phone: string
      email: string
      company: string
      campaign: string
      leadReceivedOn: string | null
      sheetReceivedTime?: string
      sheetFields: { label: string; value: string }[]
    }
  >()
  for (const row of rows) {
    if (!row.some((cell) => String(cell ?? '').trim())) continue
    const read = (field: keyof typeof aliases) => String(row[columns[field]] ?? '').trim()
    const externalId = read('externalId').replace(/^l:(?=\d+$)/i, '')
    if (!externalId || externalId.length > 200 || /^[\d.]+e[+-]?\d+$/i.test(externalId)) {
      skipped++
      continue
    }
    const phone = read('phone')
      .replace(/^p:/i, '')
      .replace(/[\s().-]/g, '')
      .slice(0, 40)
    const email = read('email').toLowerCase().slice(0, 254)
    const name =
      read('name') ||
      [read('firstName'), read('lastName')].filter(Boolean).join(' ') ||
      email ||
      phone ||
      'Unnamed lead'
    if (!leads.has(externalId)) {
      const sheetFields = header.flatMap((label, index) => {
        const value = String(row[index] ?? '').trim()
        return label && value ? [{ label: String(label), value }] : []
      })
      const received = sheetLeadTimestamp(sheetFields, order)
      leads.set(externalId, {
        externalId,
        name: name.slice(0, 160),
        phone,
        email,
        company: read('company').slice(0, 160),
        campaign: read('campaign').slice(0, 160),
        sheetFields,
        leadReceivedOn: received?.date ?? null,
        sheetReceivedTime: received?.time,
      })
    }
  }
  return { leads: [...leads.values()], skipped }
}

let cachedToken: { value: string; expires: number } | undefined
async function googleToken() {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.value
  const email = env.GOOGLE_SHEETS_CLIENT_EMAIL
  const key = env.GOOGLE_SHEETS_PRIVATE_KEY
  if (!email || !key) return failure(503, 'Google Sheets credentials are missing.')
  const now = Math.floor(Date.now() / 1000)
  const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url')
  const audience = 'https://oauth2.googleapis.com/token'
  const input =
    encode({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    encode({
      iss: email,
      scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
      aud: audience,
      iat: now,
      exp: now + 3600,
    })
  const assertion =
    input +
    '.' +
    createSign('RSA-SHA256').update(input).sign(key.replace(/\\n/g, '\n'), 'base64url')
  const response = await fetch(audience, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) return failure(502, 'Google rejected the Sheets credentials.')
  const result = (await response.json()) as { access_token: string; expires_in: number }
  cachedToken = { value: result.access_token, expires: Date.now() + result.expires_in * 1000 }
  return cachedToken.value
}
async function googleRead<T>(path: string): Promise<T> {
  const response = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + path, {
    headers: {
      Authorization: 'Bearer ' + (await googleToken()),
    },
    signal: AbortSignal.timeout(30_000),
  })
  if ([403, 404].includes(response.status))
    return failure(
      422,
      'Cannot read the sheet. Check the link and share it with the service account as Viewer.',
    )
  if (response.status === 429)
    return failure(503, 'Google Sheets rate limit reached. Retry on the next sync.')
  if (!response.ok)
    return failure(502, 'Google Sheets could not read this tab. Check that it still exists.')
  return response.json() as Promise<T>
}
export function sheetTabUrl(spreadsheetId: string, sheetId: number) {
  return 'https://docs.google.com/spreadsheets/d/' + spreadsheetId + '/edit#gid=' + sheetId
}

export async function listSheetTabs(spreadsheetId: string) {
  type Tab = { properties: { sheetId: number; title: string; index: number } }
  const { sheets, properties } = await googleRead<{
    sheets: Tab[]
    properties?: { locale?: string }
  }>(spreadsheetId + '?fields=properties(locale),sheets(properties(sheetId,title,index))')
  return sheets
    .map((sheet) => ({ ...sheet.properties, locale: properties?.locale }))
    .sort((first, second) => first.index - second.index)
}

export async function resolveSheet(spreadsheetId: string, sheetId?: number) {
  const tabs = await listSheetTabs(spreadsheetId)
  const tab = sheetId === undefined ? tabs[0] : tabs.find((tab) => tab.sheetId === sheetId)
  if (!tab) return failure(422, 'The linked tab does not exist.')
  return tab
}
export async function readSheet(spreadsheetId: string, tab: { title: string; locale?: string }) {
  const range = "'" + tab.title.replaceAll("'", "''") + "'"
  const result = await googleRead<{ values?: string[][] }>(
    spreadsheetId + '/values/' + encodeURIComponent(range) + '?valueRenderOption=FORMATTED_VALUE',
  )
  return parseSheetRows(result.values ?? [], tab.locale)
}
