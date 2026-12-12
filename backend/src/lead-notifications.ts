import { createHash } from 'node:crypto'
import type { ClientSession } from 'mongoose'
import { createSmtpTransport } from './smtp.js'
import { canAccessCampaignTab } from './campaign-access.js'
import { env, frontend } from './config.js'
import { leadDigestContent } from './lead-digest-email.js'
import { clientLeadProgress } from './runtime.js'
import {
  Lead,
  LeadDigest,
  Member,
  Notification,
  SheetConnection,
  User,
  Workspace,
} from './models.js'

export function receivesLeadEmail(member: {
  clientTeamOwnerId?: string
  leadEmailEnabled?: boolean
}) {
  return !member.clientTeamOwnerId || member.leadEmailEnabled === true
}

type IncomingLead = { id: string; name: string; assignedTo?: string }
const heldFor = 30 * 60_000
const retention = 30 * 24 * 60 * 60_000

export async function queueLeadAlerts(
  workspaceId: string,
  batchId: string,
  campaignSheetId: string | undefined,
  tabId: number | undefined,
  campaign: string,
  tab: string,
  leads: IncomingLead[],
  session: ClientSession,
  clientId?: string,
) {
  if (!leads.length) return
  const members = await Member.find({ workspaceId, role: 'client' }).session(session).lean()
  const owners = members.filter(
    (member) =>
      member.userId &&
      !member.clientTeamOwnerId &&
      (!clientId || String(member._id) === clientId) &&
      canAccessCampaignTab(member, campaignSheetId, tabId),
  )
  const ownerIds = new Set(owners.map((owner) => String(owner._id)))
  const recipients = [
    ...owners,
    ...members.filter(
      (member) =>
        member.userId && member.clientTeamOwnerId && ownerIds.has(member.clientTeamOwnerId),
    ),
  ]
  const deliveries = recipients.flatMap((member) => {
    if (!member.userId) return []
    const visible = member.clientTeamOwnerId
      ? leads.filter((lead) => lead.assignedTo === member.userId)
      : leads
    return visible.length
      ? [{ userId: member.userId, leads: visible, email: receivesLeadEmail(member) }]
      : []
  })
  const notifications = deliveries.flatMap(({ userId, leads }) =>
    leads.map((lead) => ({
      workspaceId,
      userId,
      leadId: lead.id,
      batchId,
      read: false,
      text: 'New lead · ' + lead.name + ' · ' + campaign + ' · ' + tab,
    })),
  )
  if (notifications.length) await Notification.insertMany(notifications, { session })
  const emailDeliveries = deliveries.filter((recipient) => recipient.email)
  if (emailDeliveries.length) {
    await LeadDigest.bulkWrite(
      emailDeliveries.map(({ userId, leads }) => ({
        updateOne: {
          filter: { workspaceId, batchId, userId },
          update: {
            $setOnInsert: {
              status: 'pending',
              attempts: 0,
              expiresAt: new Date(Date.now() + retention),
            },
            $max: { availableAt: new Date(Date.now() + heldFor) },
            $addToSet: { leadIds: { $each: leads.map((lead) => lead.id) } },
          },
          upsert: true,
        },
      })),
      { session },
    )
  }
}

let onDigestReady: (() => void) | undefined

export function registerLeadDigestDispatcher(dispatch?: () => void) {
  onDigestReady = dispatch
}

export async function releaseLeadDigests(batchId: string) {
  const released = await LeadDigest.updateMany(
    { batchId, status: 'pending' },
    { availableAt: new Date() },
  )
  if (released.modifiedCount) onDigestReady?.()
}

const dateTime = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
})

let processing: Promise<void> | undefined
export function flushLeadDigests(onError: (message: string) => void) {
  if (!env.SMTP_HOST || !env.SMTP_FROM || !env.SMTP_USER || !env.SMTP_PASSWORD)
    return Promise.resolve()
  processing ??= sendPending(onError).finally(() => {
    processing = undefined
  })
  return processing
}

async function sendPending(onError: (message: string) => void) {
  const transport = createSmtpTransport({
    host: env.SMTP_HOST!,
    port: Number(env.SMTP_PORT || 587),
    user: env.SMTP_USER!,
    password: env.SMTP_PASSWORD!,
  })
  for (let index = 0; index < 25; index++) {
    const digest = await LeadDigest.findOneAndUpdate(
      { status: 'pending', availableAt: { $lte: new Date() }, expiresAt: { $gt: new Date() } },
      { $set: { status: 'sending' }, $inc: { attempts: 1 } },
      { sort: { availableAt: 1 }, new: true },
    )
    if (!digest) return
    let sending = false
    try {
      const { workspaceId, userId, batchId } = digest
      const workspace = await Workspace.exists({ _id: workspaceId, archivedAt: null })
      const membership =
        workspace && (await Member.findOne({ workspaceId, userId, role: 'client' }))
      const member = membership && receivesLeadEmail(membership) ? membership : null
      const owner = member?.clientTeamOwnerId
        ? await Member.findOne({
            _id: member.clientTeamOwnerId,
            workspaceId,
            role: 'client',
            clientTeamOwnerId: null,
          })
        : member
      const user =
        owner &&
        (await User.findOne({ _id: userId, verified: true }).select('email notificationEmails'))
      if (!user?.email || !owner || !batchId) {
        await LeadDigest.updateOne({ _id: digest._id }, { status: 'skipped' })
        continue
      }
      const leads = (
        await Lead.find({
          workspaceId,
          archivedAt: null,
          _id: { $in: digest.leadIds },
          ...(member?.clientTeamOwnerId && { assignedTo: userId }),
        })
          .sort('createdAt _id')
          .lean()
      ).filter(
        (lead) =>
          (!lead.metaClientId || lead.metaClientId === String(owner._id)) &&
          canAccessCampaignTab(owner, lead.campaignSheetId, lead.sourceTabId),
      )
      if (!leads.length) {
        await LeadDigest.updateOne({ _id: digest._id }, { status: 'skipped' })
        continue
      }
      const connections = await SheetConnection.find({
        workspaceId,
        _id: { $in: leads.flatMap((lead) => (lead.campaignSheetId ? [lead.campaignSheetId] : [])) },
      }).lean()
      const progress = await clientLeadProgress({
        workspaceId,
        role: 'client',
        clientTeamOwnerId: String(owner._id),
        campaignSheetIds: owner.campaignSheetIds,
        campaignTabs: owner.campaignTabs,
      })
      const byId = new Map(connections.map((row) => [String(row._id), row]))
      const content = leadDigestContent(
        workspaceId,
        batchId,
        leads.map((lead) => {
          const sheet = byId.get(lead.campaignSheetId ?? '')
          const tabs = sheet?.tabSelections as { sheetId: number; title: string }[] | undefined
          return {
            id: String(lead._id),
            name: progress?.lockedIds.has(String(lead._id)) ? 'Locked lead' : lead.name || 'Lead',
            campaign:
              sheet?.campaignName ||
              lead.campaignSheetName ||
              lead.campaign ||
              lead.source ||
              'Lead',
            tab:
              tabs?.find((tab) => tab.sheetId === lead.sourceTabId)?.title || sheet?.tabName || '',
            received: lead.leadReceivedOn
              ? [lead.leadReceivedOn, lead.sheetReceivedTime].filter(Boolean).join(' ')
              : dateTime.format(lead.createdAt) + ' IST (CRM added)',
          }
        }),
      )
      const recipients = new Set([user.email, ...(user.notificationEmails ?? [])])
      let retry = false
      let failed = false
      for (const address of recipients) {
        if (digest.deliveredEmails?.includes(address)) continue
        if (digest.failedEmails?.includes(address)) {
          failed = true
          continue
        }
        const addressHash = createHash('sha256').update(address).digest('hex').slice(0, 16)
        sending = true
        try {
          await transport.sendMail({
            from: env.SMTP_FROM,
            to: address,
            ...content,
            messageId:
              '<lead-digest-' +
              digest.id +
              '-' +
              addressHash +
              '@' +
              new URL(frontend).hostname +
              '>',
          })
        } catch (error) {
          const smtp = error as { responseCode?: number; command?: string }
          const retryable =
            smtp.command === 'CONN' ||
            (Number(smtp.responseCode) >= 400 && Number(smtp.responseCode) < 500)
          if (retryable && (digest.attempts ?? 1) < 4) retry = true
          else {
            await LeadDigest.updateOne(
              { _id: digest._id },
              { $addToSet: { failedEmails: address } },
            )
            failed = true
          }
          onError('Lead summary email could not be sent for digest ' + digest.id)
          continue
        }
        await LeadDigest.updateOne({ _id: digest._id }, { $addToSet: { deliveredEmails: address } })
      }
      await LeadDigest.updateOne(
        { _id: digest._id },
        retry
          ? { status: 'pending', availableAt: digestRetryTime(digest.attempts) }
          : { status: failed ? 'failed' : 'sent' },
      )
    } catch {
      await LeadDigest.updateOne(
        { _id: digest._id },
        !sending && (digest.attempts ?? 1) < 4
          ? { status: 'pending', availableAt: digestRetryTime(digest.attempts) }
          : { status: 'failed' },
      )
      onError('Lead summary could not be processed for digest ' + digest.id)
    }
  }
}

function digestRetryTime(attempts = 1) {
  return new Date(Date.now() + 60_000 * 2 ** attempts)
}
