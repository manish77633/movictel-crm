import type { ClientSession } from 'mongoose'
import { clientAssignees } from './client-assignment.js'
import { queueLeadAlerts } from './lead-notifications.js'
import { Lead } from './models.js'

export async function writeImportedLeads(
  operations: Parameters<typeof Lead.bulkWrite>[0],
  context: {
    workspaceId: string
    campaignId: string
    campaign: string
    tab: string
    tabId?: number
    clientId?: string
    batchId?: string
    names: string[]
  },
  session: ClientSession,
) {
  const { workspaceId, campaignId, campaign, tab, tabId, clientId, batchId, names } = context
  const result = await Lead.bulkWrite(operations, { ordered: false, session })
  const inserted = Object.entries(result.upsertedIds).sort(([a], [b]) => Number(a) - Number(b))
  const assigned = await clientAssignees(
    workspaceId,
    campaignId,
    inserted.length,
    session,
    tabId,
    clientId,
  )
  if (assigned.length) {
    await Lead.bulkWrite(
      inserted.map(([, id], index) => ({
        updateOne: {
          filter: { _id: id },
          update: { $set: { assignedTo: assigned[index] } },
          timestamps: false,
        },
      })),
      { session },
    )
  }
  if (batchId && inserted.length) {
    await queueLeadAlerts(
      workspaceId,
      batchId,
      campaignId,
      tabId,
      campaign,
      tab,
      inserted.map(([index, id], position) => ({
        id: String(id),
        name: names[Number(index)],
        assignedTo: assigned[position],
      })),
      session,
      clientId,
    )
  }
  return result
}
