import { z } from 'zod'
import { graphList, GraphError } from './graph.js'
import { metaConfig } from './meta-config.js'
import { importMetaLead, markMetaPageExpired } from './meta-intake.js'
import { MetaConnection, MetaLeadForm, MetaPage, WebhookEvent, Workspace } from './models.js'
import { providerId } from './validation.js'
import { registerEvent } from './webhooks.js'

const interval = 5 * 60_000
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
  if (!metaConfig.configured || !metaConfig.settings.META_AUTO_SYNC) return
  const { tokenCipher } = metaConfig
  const due = {
    enabled: true,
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
        }
        try {
          await importMetaLead(workspaceId, value)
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
