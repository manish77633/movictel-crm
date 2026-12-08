import type { ClientSession } from 'mongoose'
import { Member, SheetConnection, Workspace } from './models.js'
import { canAccessCampaignTab } from './campaign-access.js'

export async function clientAssignees(
  workspaceId: string,
  campaignSheetId: string | undefined,
  count: number,
  session: ClientSession,
  tabId?: number,
  clientId?: string,
) {
  if (!count) return []
  const members = await Member.find({ workspaceId, role: 'client' })
    .sort('_id')
    .session(session)
    .lean()
  const eligibleOwners = new Set(
    members
      .filter(
        (member) =>
          !member.clientTeamOwnerId &&
          (!clientId || String(member._id) === clientId) &&
          canAccessCampaignTab(member, campaignSheetId, tabId),
      )
      .map((member) => String(member._id)),
  )
  const users = members.flatMap((member) =>
    member.userId && member.clientTeamOwnerId && eligibleOwners.has(member.clientTeamOwnerId)
      ? [member.userId]
      : [],
  )
  if (!users.length) return []
  const increment = { $inc: { clientAssignmentCursor: count } }
  const options = { new: true, session }
  const counter = campaignSheetId
    ? await SheetConnection.findOneAndUpdate(
        { _id: campaignSheetId, workspaceId },
        increment,
        options,
      )
    : await Workspace.findOneAndUpdate({ _id: workspaceId, archivedAt: null }, increment, options)
  if (!counter) return []
  const start = (counter.clientAssignmentCursor ?? count) - count
  return Array.from({ length: count }, (_, index) => users[(start + index) % users.length])
}
