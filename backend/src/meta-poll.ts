import { z } from 'zod'
import { graphList, GraphError } from './graph.js'
import { metaConfig } from './meta-config.js'
import { importMetaLead, markMetaPageExpired } from './meta-intake.js'
import { discoverDueMetaForms } from './meta-forms.js'
import {
  Lead,
  Member,
  MetaConnection,
  MetaLeadForm,
  MetaPage,
  Notification,
  WebhookEvent,
  Workspace,
} from './models.js'
import { providerId } from './validation.js'
import { registerEvent } from './webhooks.js'

export function metaPollInterval(
  lastWebhookAt?: Date | null,
  subscribed = false,
  now = new Date(),
) {
  const configured = metaConfig.configured
    ? metaConfig.settings.META_POLL_INTERVAL_SECONDS
    : undefined
  if (configured) return configured * 1000
  return subscribed && lastWebhookAt && now.getTime() - lastWebhookAt.getTime() < 30 * 60_000
    ? 600000
    : 120000
}
const overlap = 15 * 60_000
const list = z.array(
  z.object({
    id: providerId,
    created_time: z
      .string()
      .refine((value) => Number.isFinite(Date.parse(value)))
      .nullish(),
  }),
)

export async function syncDueMetaForms(onFailure: (formId: string) => void, now = new Date()) {
  if (!metaConfig.configured) return
  await discoverDueMetaForms(onFailure, now)
  if (!metaConfig.settings.META_AUTO_SYNC) return
  const { tokenCipher } = metaConfig
  const due = {
    enabled: true,
    providerInactive: { $ne: true },
    campaignConnectionId: { $type: 'string' },
    $and: [
      { $or: [{ nextPollAt: null }, { nextPollAt: { $lte: now } }] },
      { $or: [{ pollLeaseUntil: null }, { pollLeaseUntil: { $lte: now } }] },
    ],
  }
  const forms = await MetaLeadForm.find(due).sort('nextPollAt').limit(100).lean()
  for (const form of forms) {
    const { workspaceId } = form
    const metaFormId = String(form._id)
    const scope = { workspaceId, _id: metaFormId }
    const pollLeaseUntil = new Date(Date.now() + 10 * 60_000)
    const claimed = await MetaLeadForm.findOneAndUpdate(
      { ...scope, ...due },
      { pollLeaseUntil },
      { new: true },
    )
    if (!claimed?.formId) continue
    const lease = { ...scope, pollLeaseUntil }
    async function renewLease() {
      const renewed = new Date(Date.now() + 10 * 60_000)
      const changed = await MetaLeadForm.updateOne(lease, { pollLeaseUntil: renewed })
      if (!changed.matchedCount) throw new Error('Meta form poll lease was lost.')
      lease.pollLeaseUntil = renewed
    }
    let completed = false
    let interval = metaPollInterval(null, false, now)
    try {
      const page = await MetaPage.findOne({ workspaceId, _id: claimed.pageId })
        .select('+encryptedPageToken')
        .lean()
      if (
        !page?.encryptedPageToken ||
        !page.pageId ||
        !(await Workspace.exists({ _id: workspaceId, archivedAt: null })) ||
        !(await MetaConnection.exists({
          workspaceId,
          _id: page.connectionId,
          $or: [
            { health: { $ne: 'invalid' } },
            {
              conversionTokenInvalidAt: { $type: 'date' },
              pageTokenInvalidAt: null,
              status: { $ne: 'revoked' },
            },
          ],
        }))
      )
        continue
      interval = metaPollInterval(page.lastWebhookAt, page.webhookSubscribed, now)
      const lower = (claimed.lastPolledAt?.getTime() ?? now.getTime()) - overlap
      let leads
      try {
        leads = list.parse(
          await graphList(
            claimed.formId + '/leads',
            tokenCipher.decrypt(page.encryptedPageToken),
            'id,created_time',
            {
              filtering: JSON.stringify([
                {
                  field: 'time_created',
                  operator: 'GREATER_THAN',
                  value: Math.floor(lower / 1000),
                },
              ]),
            },
            renewLease,
          ),
        )
      } catch (error) {
        if (error instanceof GraphError && error.kind === 'token_expired')
          await markMetaPageExpired(workspaceId, String(page._id), page.encryptedPageToken)
        throw error
      }
      let failed = false
      for (const lead of leads) {
        if (lead.created_time && Date.parse(lead.created_time) < lower) continue
        await renewLease()
        const value = {
          pageId: page.pageId,
          metaPageId: String(page._id),
          formId: claimed.formId,
          leadId: lead.id,
          historical: true,
          intakeSource: 'poller' as const,
        }
        try {
          const missed =
            !(await WebhookEvent.exists({
              provider: 'facebook',
              eventKey: workspaceId + ':' + lead.id,
            })) && !(await Lead.exists({ workspaceId, metaLeadId: lead.id }))
          const result = await importMetaLead(workspaceId, value)
          if (missed && result === 'processed') {
            const first = await MetaPage.findOneAndUpdate(
              {
                _id: page._id,
                workspaceId,
                $or: [
                  { lastPollRecoveryAt: null },
                  { lastPollRecoveryAt: { $lt: new Date(now.getTime() - 86400_000) } },
                ],
              },
              { lastPollRecoveryAt: now },
            )
            if (first) {
              const owners = await Member.find({ workspaceId, role: { $in: ['owner', 'admin'] } })
                .select('userId')
                .lean()
              await Notification.insertMany(
                owners.map(({ userId }) => ({
                  workspaceId,
                  userId,
                  text: 'Meta polling recovered a lead without a webhook. Check Page subscription and app Live mode.',
                })),
              )
            }
          }
        } catch (error) {
          const eventKey = workspaceId + ':poll:' + metaFormId + ':' + lead.id
          await registerEvent(workspaceId, 'facebook', eventKey, value)
          // A later refresh can fail even after an earlier delivery was processed.
          await WebhookEvent.updateOne(
            { workspaceId, eventKey, status: 'processed' },
            {
              $set: { status: 'pending', payload: value, attempts: 0, nextAttemptAt: new Date() },
              $inc: { retryGeneration: 1 },
            },
          )
          failed = true
          if (error instanceof GraphError && error.kind === 'token_expired') break
        }
      }
      completed = !failed
      if (failed) onFailure(metaFormId)
    } catch {
      onFailure(metaFormId)
    } finally {
      await MetaLeadForm.updateOne(lease, {
        $set: {
          nextPollAt: new Date(now.getTime() + interval),
          ...(completed && { lastPolledAt: now }),
        },
        $unset: { pollLeaseUntil: 1 },
      })
    }
  }
}
