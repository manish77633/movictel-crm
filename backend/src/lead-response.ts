import type { Request } from 'express'
import { sheetAnswerFields } from './google-sheets.js'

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
  req: Request,
  row: {
    _id?: unknown
    source?: string | null
    campaignSheetId?: string | null
    campaignSheetName?: string | null
    createdAt?: Date
    sheetFields?: unknown[]
  },
  lockedIds?: Set<string>,
): object {
  if (req.role !== 'client') return row
  if (lockedIds?.has(String(row._id)))
    return {
      _id: row._id,
      name: 'Locked lead',
      status: 'New',
      source: row.source,
      campaignSheetId: row.campaignSheetId,
      campaignSheetName: row.campaignSheetName,
      createdAt: row.createdAt,
      locked: true,
    }
  return {
    ...Object.fromEntries(Object.entries(row).filter(([key]) => clientLeadKeys.has(key))),
    ...(row.source === 'Google Sheets' && { campaign: undefined }),
    ...(row.source === 'Google Sheets' && row.sheetFields && {
      sheetFields: sheetAnswerFields(row.sheetFields),
    }),
  }
}
