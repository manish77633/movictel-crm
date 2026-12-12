import type { Request } from 'express'
import { sheetAnswerFields, sheetLeadPlatform } from './google-sheets.js'

const clientLeadKeys = new Set([
  '_id',
  'name',
  'phone',
  'email',
  'company',
  'source',
  'campaign',
  'campaignSheetId',
  'campaignSheetName',
  'status',
  'consent',
  'sheetFeedbackConsent',
  'assignedTo',
  'tags',
  'leadReceivedOn',
  'sheetReceivedTime',
  'receivedAt',
  'createdAt',
  'updatedAt',
  'contactedAt',
  'answers',
])

export function leadResponse(
  req: Pick<Request, 'role'>,
  row: {
    _id?: unknown
    source?: string | null
    campaignSheetId?: string | null
    campaignSheetName?: string | null
    createdAt?: Date
    sheetFields?: unknown[]
  },
  lockedIds?: Set<string>,
  includeSheetFields = true,
): object {
  const { sheetFields, ...lead } = row
  const sourcePlatform = row.source === 'Google Sheets' ? sheetLeadPlatform(sheetFields) : undefined
  if (req.role !== 'client')
    return { ...lead, sourcePlatform, ...(includeSheetFields && sheetFields && { sheetFields }) }
  if (lockedIds?.has(String(row._id)))
    return {
      _id: row._id,
      name: 'Locked lead',
      status: 'New',
      source: row.source,
      sourcePlatform,
      campaignSheetId: row.campaignSheetId,
      campaignSheetName: row.campaignSheetName,
      createdAt: row.createdAt,
      locked: true,
    }
  return {
    ...Object.fromEntries(Object.entries(row).filter(([key]) => clientLeadKeys.has(key))),
    sourcePlatform,
    ...(row.source === 'Google Sheets' && { campaign: undefined }),
    ...(includeSheetFields && row.source === 'Google Sheets' && sheetFields && {
      sheetFields: sheetAnswerFields(sheetFields),
    }),
  }
}
