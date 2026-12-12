import { Button } from './landing/button'
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  Link2,
  Megaphone,
  RefreshCw,
  SlidersHorizontal,
} from 'lucide-react'
import { SiMeta } from 'react-icons/si'
import { useId, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { api, apiRequest } from '../lib/api'
import { ActionForm, Dialog } from './crm-forms'
import type { CampaignSheet } from './google-sheets'
import { useApi } from './workspace-data'

type Connection = {
  _id: string
  fbUserId: string
  clientId?: string
  health: string
  status: string
}
type Page = {
  _id: string
  name: string
  webhookSubscribed: boolean
  defaultCampaignId?: string
  lastWebhookAt?: string
  lastLeadAt?: string
  lastPollRecoveryAt?: string
}
type LeadForm = {
  _id: string
  pageId: string
  name: string
  enabled: boolean
  providerInactive?: boolean
  campaignConnectionId?: string
  lastPolledAt?: string
}
type Dataset = {
  datasetId: string
  campaignIds: string[]
  connectionDefault: boolean
  hasToken: boolean
}
type Mapping = { stage: string; eventName: string; enabled: boolean }
type Failure = { _id: string; formId: string; errorClass: string }
type ConnectionList = { configured: false } | { configured: true; rows: Connection[] }

type DeliveryStats = { count: number; p50Ms: number | null; p95Ms: number | null }
type DeliveryMetrics = DeliveryStats & { poller: DeliveryStats }

function LatencySummary({ label, stats }: { label: string; stats: DeliveryStats }) {
  return (
    <p>
      {label} · {stats.count} sampled leads
      {stats.p50Ms !== null && ' · p50 ' + (stats.p50Ms / 1000).toFixed(1) + 's'}
      {stats.p95Ms !== null && ' · p95 ' + (stats.p95Ms / 1000).toFixed(1) + 's'}
    </p>
  )
}

type MetaAuditEntry = {
  _id: string
  workspaceId: string
  actorId: string
  action: string
  target?: string
  createdAt: string
}

const connectionsPath = '/meta/connections'
export const metaReturnWorkspaceKey = 'movictel-meta-return-workspace'

async function loadConnections(scope: string): Promise<ConnectionList> {
  const response = await apiRequest(connectionsPath, scope)
  if (response.ok) return { configured: true, rows: await response.json() }

  const body = await response.json().catch(() => null)
  if (response.status === 503 && body?.configured === false) return { configured: false }
  throw new Error(
    typeof body?.error === 'string' ? body.error : 'Could not load Facebook connections.',
  )
}

const oauthMessages: Record<string, string> = {
  page_in_use: 'This Facebook Page is already linked to another connection.',
  missing_scopes: 'Facebook did not grant all required permissions.',
  connected: 'Facebook is connected.',
  denied: 'Facebook authorization was cancelled.',
  invalid_state: 'The Facebook authorization session expired. Start again.',
  invalid_code: 'Facebook did not return a usable authorization code. Start again.',
  rate_limited: 'Facebook is limiting requests. Try again shortly.',
  token_expired: 'Facebook access has expired. Reconnect the account.',
  permission_missing: 'Facebook did not grant access to a required asset.',
  transient: 'Facebook is temporarily unavailable. Try again shortly.',
  provider_error: 'Facebook could not complete authorization.',
  connection_failed: 'Could not connect Facebook. Try again.',
}

export function MetaLeadAds({
  scope,
  campaigns,
  manager,
  crmAdmin = false,
}: {
  scope: string
  campaigns: CampaignSheet[]
  manager: boolean
  crmAdmin?: boolean
}) {
  const cache = useQueryClient()
  const datasetOptions = useId()
  const panelId = useId()
  const [view, setView] = useState<'setup' | 'conversions' | 'activity'>('setup')
  const activeView = !manager && view === 'conversions' ? 'setup' : view
  const params = useSearchParams()
  const status = params.get('status') ?? ''
  const selectionId = status === 'select_pages' ? params.get('selectionId') : null
  const router = useRouter()
  const pathname = usePathname()
  const [closedSelection, setClosedSelection] = useState<string | null>(null)
  const [pageResults, setPageResults] = useState<
    { id: string; name?: string; status: string; message?: string }[]
  >([])
  function finishSelection() {
    setClosedSelection(selectionId)
    const next = new URLSearchParams(params)
    next.delete('selectionId')
    next.delete('status')
    next.set('workspace', scope)
    router.replace(pathname + '?' + next, { scroll: false })
  }
  const connections = useQuery({
    queryKey: ['workspace', scope, connectionsPath, ''],
    queryFn: () => loadConnections(scope),
    enabled: Boolean(scope),
    retry: false,
  })
  const oauthResult = useApi<{ missingScopes: string[] }>(
    scope,
    '/meta/oauth/result',
    status === 'missing_scopes',
  )
  const [selection, setSelection] = useState('')
  const [disconnect, setDisconnect] = useState(false)
  const [removePage, setRemovePage] = useState<Page | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [savedDataset, setSavedDataset] = useState<{ connection: string; id: string }>()
  const [datasetError, setDatasetError] = useState<{ connection: string; message: string }>()
  const [syncMessage, setSyncMessage] = useState('')
  const [creatingCampaign, setCreatingCampaign] = useState(false)
  const connectionRows = connections.data?.configured ? connections.data.rows : undefined
  const connection = connectionRows?.find((row) => row._id === selection) ?? connectionRows?.[0]
  const root = connectionsPath + '/' + (connection?._id ?? '')
  const enabled = Boolean(connection)
  const [overviewCursor, setOverviewCursor] = useState<string[]>([])
  const [auditQuery, setAuditQuery] = useState('')
  const [auditError, setAuditError] = useState('')
  const audit = useApi<{ rows: MetaAuditEntry[]; truncated: boolean }>(
    scope,
    '/meta/audit?' + auditQuery,
    crmAdmin && !!auditQuery,
  )
  const overview = useApi<{
    workspaces: { _id: string; name: string }[]
    connections: { _id: string; workspaceId: string; status: string; health: string }[]
    pages: (Page & { connectionId: string })[]
    audit: MetaAuditEntry[]
    nextCursor: string | null
    delivery: DeliveryMetrics
  }>(
    scope,
    '/meta/overview' + (overviewCursor.length ? '?cursor=' + overviewCursor.at(-1) : ''),
    crmAdmin,
  )
  const deliveryHealth = useApi<DeliveryMetrics & { redis: string }>(
    scope,
    root + '/delivery-health',
    enabled,
  )
  const pages = useApi<Page[]>(scope, root + '/pages', enabled)
  const forms = useApi<LeadForm[]>(scope, root + '/forms', enabled)
  const datasets = useApi<Dataset[]>(scope, root + '/datasets', enabled && manager)
  const failures = useApi<Failure[]>(scope, root + '/failures', enabled)
  const mappings = useApi<Mapping[]>(scope, '/meta/stage-mappings', enabled && manager)
  const feedback = useApi<{ enabled: boolean; sendContact: boolean; acknowledgment: string }>(
    scope,
    '/meta/feedback-settings',
    enabled && manager,
  )
  const health = useApi<{
    counts: Record<string, number>
    recent: { _id: string; stage: string; errorClass?: string }[]
    recentSkipped?: { _id: string; stage: string; errorClass?: string }[]
  }>(scope, root + '/conversion-health', enabled)

  async function run(
    action: () => Promise<unknown>,
    reportError: (message: string) => void = setError,
  ) {
    setBusy(true)
    setError('')
    try {
      await action()
      await cache.invalidateQueries({ queryKey: ['workspace', scope] })
    } catch (err) {
      reportError(err instanceof Error ? err.message : 'The Meta action failed.')
    } finally {
      setBusy(false)
    }
  }

  function connect(clientId?: string) {
    const query = clientId ? '?' + new URLSearchParams({ clientId }) : ''
    void run(async () => {
      const { url } = await api<{ url: string }>('/meta/oauth/start' + query, scope)
      try {
        sessionStorage.setItem(
          metaReturnWorkspaceKey,
          JSON.stringify({
            workspace: scope,
            view: manager ? 'Admin panel' : 'Settings',
          }),
        )
      } catch {}
      window.location.assign(url)
    })
  }

  function saveDataset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const datasetId = String(fields.get('datasetId'))
    const configured = datasets.data?.find((row) => row.datasetId === datasetId)
    setSavedDataset(undefined)
    setDatasetError(undefined)
    void run(
      async () => {
        await api(root + '/datasets/' + encodeURIComponent(datasetId), scope, 'PUT', {
          accessToken: fields.get('token'),
          campaignIds: configured?.campaignIds ?? [],
          connectionDefault: configured?.connectionDefault ?? true,
        })
        form.reset()
        setSavedDataset({ connection: root, id: datasetId })
      },
      (message) => setDatasetError({ connection: root, message }),
    )
  }

  return (
    <section className="surface panel meta-lead-ads">
      <header className="meta-panel-header">
        <span className="meta-brand-mark">
          <SiMeta size={23} aria-hidden="true" />
        </span>
        <div>
          <h2>Meta Lead Ads</h2>
          <p>Connect Facebook Pages, route lead forms, and monitor delivery.</p>
        </div>
        {connection && (
          <span
            className="meta-connection-status"
            data-health={connection.status === 'active' ? connection.health : 'invalid'}
          >
            {connection.status !== 'active' || connection.health === 'invalid'
              ? 'Reconnect needed'
              : connection.health === 'expiring'
                ? 'Access expiring'
                : 'Connected'}
          </span>
        )}
      </header>
      {selectionId && selectionId !== closedSelection && (
        <MetaPagePicker
          key={selectionId}
          scope={scope}
          selectionId={selectionId}
          onFinish={(results) => {
            setPageResults(results)
            finishSelection()
            void cache.invalidateQueries({ queryKey: ['workspace', scope] })
          }}
        />
      )}
      {pageResults.length > 0 && (
        <ul aria-label="Page selection results" aria-live="polite">
          {pageResults.map((page) => (
            <li key={page.id}>
              {page.name ?? page.id} - {page.message ?? pageLabels[page.status]}
            </li>
          ))}
        </ul>
      )}
      {removePage && (
        <Dialog title="Remove Facebook Page" onClose={() => setRemovePage(null)}>
          <p>Remove {removePage.name}? Existing leads stay in the workspace.</p>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => setRemovePage(null)}
          >
            Cancel
          </button>
          <Button
            size="compact"
            type="button"
            className="button primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await apiRequest(root + '/pages/' + removePage._id, scope, 'DELETE').then(
                  async (response) => {
                    if (!response.ok) throw new Error((await response.json()).error)
                  },
                )
                setRemovePage(null)
              })
            }
          >
            Remove Page
          </Button>
        </Dialog>
      )}
      {oauthMessages[status] && (status !== 'connected' || !connection) && (
        <p role="status">
          {oauthMessages[status]} {oauthResult.data?.missingScopes.join(', ')}
        </p>
      )}
      {syncMessage && <p role="status">{syncMessage}</p>}
      {error && <p role="alert">{error}</p>}
      {connections.isPending && <p role="status">Loading Facebook connections…</p>}
      {connections.isError && (
        <p role="alert">
          {connections.error.message}{' '}
          <button type="button" className="button" onClick={() => void connections.refetch()}>
            Retry
          </button>
        </p>
      )}
      {connections.data?.configured === false && (
        <>
          <p role="status">
            {manager
              ? 'Meta setup is required. Configure the Meta app and OAuth callback on the CRM backend, then restart the API.'
              : 'Meta setup is required. Ask your CRM administrator to configure the Meta integration.'}
          </p>
          <div className="toolbar">
            <Button size="compact" type="button" className="button primary" disabled>
              Connect Facebook
            </Button>
            <button
              type="button"
              className="button"
              disabled={connections.isFetching}
              onClick={() => void connections.refetch()}
            >
              Check configuration
            </button>
          </div>
        </>
      )}
      {connectionRows && (
        <div className="meta-account-bar">
          {connection ? (
            <label className="meta-field">
              Facebook connection
              <select value={connection._id} onChange={(event) => setSelection(event.target.value)}>
                {connectionRows.map((row) => (
                  <option value={row._id} key={row._id}>
                    Facebook account {row.fbUserId}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>No Facebook connections yet.</p>
          )}
          <div className="meta-actions">
            {connection && (
              <>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => connect(connection.clientId)}
                >
                  Reconnect
                </button>
                <button
                  className="button meta-danger"
                  disabled={busy}
                  onClick={() => setDisconnect(true)}
                >
                  Disconnect
                </button>
              </>
            )}
            <Button
              size="compact"
              className="button primary"
              disabled={busy}
              onClick={() => connect()}
            >
              <Link2 size={16} aria-hidden="true" /> Connect Facebook
            </Button>
          </div>
        </div>
      )}
      {connection && (
        <>
          <nav className="meta-panel-nav" aria-label="Meta settings">
            <button
              type="button"
              aria-pressed={activeView === 'setup'}
              aria-controls={panelId + '-setup'}
              onClick={() => setView('setup')}
            >
              <Link2 size={16} aria-hidden="true" /> Setup
            </button>
            {manager && (
              <button
                type="button"
                aria-pressed={activeView === 'conversions'}
                aria-controls={panelId + '-conversions'}
                onClick={() => setView('conversions')}
              >
                <SlidersHorizontal size={16} aria-hidden="true" /> Conversions
              </button>
            )}
            <button
              type="button"
              aria-pressed={activeView === 'activity'}
              aria-controls={panelId + '-activity'}
              onClick={() => setView('activity')}
            >
              <Activity size={16} aria-hidden="true" /> Activity
            </button>
          </nav>
          <section
            className="meta-pane"
            id={panelId + '-setup'}
            hidden={activeView !== 'setup'}
            aria-label="Pages and forms"
          >
            <div className="meta-section-heading">
              <div>
                <h3>Pages and forms</h3>
                <p>New forms on Pages connected with automatic import use the Page campaign.</p>
              </div>
            </div>
            <div className="meta-actions meta-setup-actions">
              <Button
                size="compact"
                className="button primary"
                disabled={busy}
                onClick={() => connect(connection.clientId)}
              >
                <SiMeta size={16} aria-hidden="true" /> Add Facebook Pages
              </Button>
              {manager && (
                <button
                  type="button"
                  className="button meta-action-secondary"
                  onClick={() => setCreatingCampaign(true)}
                >
                  <Megaphone size={16} aria-hidden="true" /> Create Meta campaign
                </button>
              )}
              <button
                type="button"
                className="button meta-action-secondary"
                disabled={
                  busy || !forms.data?.some((form) => form.enabled && form.campaignConnectionId)
                }
                onClick={() =>
                  void run(async () => {
                    await api(root + '/sync', scope, 'POST')
                    setSyncMessage('Meta lead import queued. Check Leads when it finishes.')
                  })
                }
              >
                <RefreshCw size={16} aria-hidden="true" /> Sync Meta leads
              </button>
            </div>
            {[pages, forms, failures, ...(manager ? [datasets] : [])].map((query, index) =>
              query.isError ? (
                <p role="alert" key={index}>
                  {query.error.message}
                </p>
              ) : null,
            )}
            {crmAdmin && (
              <details className="meta-disclosure">
                <summary>
                  Backfill past Meta leads <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <form
                  className="meta-date-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const data = new FormData(event.currentTarget)
                    void run(async () => {
                      await api(root + '/backfill', scope, 'POST', {
                        from: new Date(String(data.get('from'))).toISOString(),
                        to: new Date(String(data.get('to'))).toISOString(),
                      })
                      setSyncMessage('Meta backfill queued.')
                    })
                  }}
                >
                  <label>
                    From
                    <input name="from" type="datetime-local" required />
                  </label>
                  <label>
                    To
                    <input name="to" type="datetime-local" required />
                  </label>
                  <button className="button" disabled={busy}>
                    Queue backfill
                  </button>
                </form>
                <small>Choose a past date range of up to 30 days.</small>
              </details>
            )}
            {(pages.isPending || forms.isPending) && <p role="status">Loading Pages and forms…</p>}
            {pages.data?.length === 0 && <p>No Pages are available for this connection.</p>}
            <ul className="meta-list meta-pages">
              {pages.data?.map((page) => (
                <li key={page._id}>
                  <label className="meta-setting">
                    <span>
                      {page.name}
                      <small>Lead webhook</small>
                    </span>
                    <input
                      className="meta-switch"
                      role="switch"
                      type="checkbox"
                      checked={page.webhookSubscribed}
                      disabled={busy}
                      onChange={(event) =>
                        void run(() =>
                          api(root + '/pages/' + page._id, scope, 'PATCH', {
                            enabled: event.target.checked,
                          }),
                        )
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="button"
                    disabled={
                      busy ||
                      !forms.data?.some(
                        (form) =>
                          form.pageId === page._id && form.enabled && form.campaignConnectionId,
                      )
                    }
                    onClick={() =>
                      void run(async () => {
                        await api(root + '/sync', scope, 'POST', { pageId: page._id })
                        setSyncMessage('Meta lead sync queued for ' + page.name + '.')
                      })
                    }
                  >
                    <RefreshCw size={15} aria-hidden="true" /> Sync Meta leads
                  </button>
                  <button type="button" className="button" onClick={() => setRemovePage(page)}>
                    Remove Page
                  </button>
                  {page.webhookSubscribed && !page.defaultCampaignId && (
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          api(root + '/pages/' + page._id + '/auto-import', scope, 'POST'),
                        )
                      }
                    >
                      Enable automatic import
                    </button>
                  )}
                  <div className="meta-page-checks">
                    {page.defaultCampaignId && <span>Automatic form import</span>}
                    <span>
                      {forms.data?.some((form) => form.pageId === page._id && form.enabled)
                        ? 'Form enabled'
                        : 'Form disabled'}
                    </span>
                    <span>
                      {forms.data?.some(
                        (form) =>
                          form.pageId === page._id && form.enabled && form.campaignConnectionId,
                      )
                        ? 'Campaign mapped'
                        : 'Campaign unmapped'}
                    </span>
                    <span data-active={page.webhookSubscribed}>
                      {page.webhookSubscribed ? 'Webhook subscribed' : 'Webhook off'}
                    </span>
                  </div>
                  <dl className="meta-page-dates">
                    <div>
                      <dt>Last lead</dt>
                      <dd>
                        {page.lastLeadAt ? (
                          <time dateTime={page.lastLeadAt}>
                            {new Date(page.lastLeadAt).toLocaleString()}
                          </time>
                        ) : (
                          'None yet'
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Last webhook</dt>
                      <dd>
                        {page.lastWebhookAt ? (
                          <time dateTime={page.lastWebhookAt}>
                            {new Date(page.lastWebhookAt).toLocaleString()}
                          </time>
                        ) : (
                          'None yet'
                        )}
                      </dd>
                    </div>
                  </dl>
                  {page.lastPollRecoveryAt && (
                    <small>
                      Polling recovered leads without webhooks. Check the Page subscription and app
                      Live mode.
                    </small>
                  )}
                </li>
              ))}
            </ul>
            {forms.data?.length === 0 && <p>No lead forms are available.</p>}
            <ul className="meta-list meta-forms">
              {forms.data?.map((form) => (
                <li key={form._id}>
                  <label className="meta-setting">
                    <span>
                      {form.name || 'Facebook form'}
                      <small>
                        {form.providerInactive ? 'Unavailable on Meta' : 'Import leads'}
                      </small>
                    </span>
                    <input
                      className="meta-switch"
                      role="switch"
                      type="checkbox"
                      checked={form.enabled && !form.providerInactive}
                      disabled={busy || form.providerInactive}
                      onChange={(event) =>
                        void run(() =>
                          api(root + '/forms/' + form._id, scope, 'PATCH', {
                            enabled: event.target.checked,
                          }),
                        )
                      }
                    />
                  </label>
                  <label className="meta-field">
                    Campaign
                    <select
                      value={form.campaignConnectionId ?? ''}
                      disabled={busy}
                      onChange={(event) =>
                        void run(() =>
                          api(root + '/forms/' + form._id, scope, 'PATCH', {
                            campaignConnectionId: event.target.value || null,
                          }),
                        )
                      }
                    >
                      <option value="">Unmapped</option>
                      {campaigns
                        .filter(
                          (row) => row.kind === 'meta' || row._id === form.campaignConnectionId,
                        )
                        .map((row) => (
                          <option key={row._id} value={row._id}>
                            {row.campaignName || row.tabName}
                          </option>
                        ))}
                    </select>
                  </label>
                  <small>
                    Last poll{' '}
                    {form.lastPolledAt
                      ? new Date(form.lastPolledAt).toLocaleString()
                      : 'unavailable'}
                  </small>
                </li>
              ))}
            </ul>
          </section>
          {manager && (
            <section
              className="meta-pane"
              id={panelId + '-conversions'}
              hidden={activeView !== 'conversions'}
              aria-label="Conversions settings"
            >
              <h3>Meta conversion feedback</h3>
              {feedback.isPending && <p role="status">Loading feedback settings…</p>}
              {feedback.isError && <p role="alert">{feedback.error.message}</p>}
              {feedback.data && (
                <form
                  key={String(feedback.data.enabled) + String(feedback.data.sendContact)}
                  className="form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    const values = new FormData(event.currentTarget)
                    const enable =
                      (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !==
                      'disable'
                    if (enable && !feedback.data?.enabled && !values.has('acknowledged')) return
                    void run(() =>
                      api('/meta/feedback-settings', scope, 'PUT', {
                        enabled: enable,
                        sendContact: values.has('sendContact'),
                        acknowledgment: feedback.data?.acknowledgment,
                      }),
                    )
                  }}
                >
                  <p>
                    {feedback.data.enabled
                      ? datasets.data?.some(
                          (dataset) => dataset.connectionDefault && dataset.hasToken,
                        )
                        ? 'Feedback is enabled and a default dataset is configured.'
                        : 'Feedback is enabled. Add a dataset below to send lead stages to Meta.'
                      : 'Enable once for this workspace to send lead stages to Meta.'}
                  </p>
                  {!feedback.data.enabled && (
                    <label>
                      <input type="checkbox" name="acknowledged" required /> I confirm that we can
                      share lead-stage data with Meta and have provided the required disclosures.
                    </label>
                  )}
                  <details>
                    <summary>Contact matching options</summary>
                    <label>
                      <input
                        type="checkbox"
                        name="sendContact"
                        defaultChecked={feedback.data.sendContact}
                      />{' '}
                      Include hashed email and phone when available
                    </label>
                  </details>
                  <button className="button" disabled={busy}>
                    {feedback.data.enabled ? 'Save matching options' : 'Enable feedback'}
                  </button>
                  {feedback.data.enabled && (
                    <button className="button" disabled={busy} value="disable">
                      Disable feedback
                    </button>
                  )}
                </form>
              )}
              <details>
                <summary>Stage mappings</summary>
                <div className="meta-section-heading">
                  <div>
                    <h3>Stage events</h3>
                    <p>Choose the Meta event for each CRM lead stage.</p>
                  </div>
                </div>
                <div className="meta-stage-list">
                  {mappings.isPending && <p role="status">Loading mappings…</p>}
                  {mappings.isError && <p role="alert">{mappings.error.message}</p>}
                  {mappings.data?.map((mapping) => (
                    <form
                      key={mapping.stage + mapping.eventName + mapping.enabled}
                      className="form meta-stage-form"
                      onSubmit={(event) => {
                        event.preventDefault()
                        const values = new FormData(event.currentTarget)
                        void run(() =>
                          api(
                            '/meta/stage-mappings/' + encodeURIComponent(mapping.stage),
                            scope,
                            'PATCH',
                            {
                              eventName: values.get('event'),
                              enabled: values.has('enabled'),
                            },
                          ),
                        )
                      }}
                    >
                      <fieldset disabled={busy || mapping.stage === 'Follow-up'}>
                        <legend>{mapping.stage}</legend>
                        <label>
                          Event name{' '}
                          <input name="event" defaultValue={mapping.eventName} required />
                        </label>
                        <label className="meta-stage-enabled">
                          <input type="checkbox" name="enabled" defaultChecked={mapping.enabled} />{' '}
                          Enabled
                        </label>
                        <button className="button">Save mapping</button>
                      </fieldset>
                    </form>
                  ))}
                </div>
              </details>
              <div className="meta-section-heading">
                <div>
                  <h3>Conversion datasets</h3>
                </div>
              </div>
              <p>
                Enter an Events Manager or system user token for this dataset. Upload events within
                seven days of the recorded stage change.
              </p>
              <p>
                Saving stores the token securely. Meta confirms access when the first CRM event is
                sent, so a token that cannot read dataset details can still be saved.
              </p>
              <form key={root} className="form meta-dataset-form" onSubmit={saveDataset}>
                <label>
                  Dataset ID{' '}
                  <input
                    name="datasetId"
                    disabled={busy}
                    list={datasetOptions}
                    required
                    inputMode="numeric"
                    pattern="[0-9]+"
                  />
                </label>
                <datalist id={datasetOptions}>
                  {datasets.data?.map((dataset) => (
                    <option key={dataset.datasetId} value={dataset.datasetId} />
                  ))}
                </datalist>
                <label>
                  Dataset access token{' '}
                  <input type="password" name="token" required autoComplete="off" disabled={busy} />
                </label>
                <Button size="compact" type="submit" className="button primary" disabled={busy}>
                  Save dataset token
                </Button>
              </form>
              {datasetError?.connection === root && <p role="alert">{datasetError.message}</p>}
              {savedDataset?.connection === root &&
                datasets.data?.some(
                  (dataset) => dataset.datasetId === savedDataset.id && dataset.hasToken,
                ) && <p role="status">Token saved for dataset {savedDataset.id}.</p>}
              {datasets.isPending && <p role="status">Loading conversion datasets…</p>}
              {datasets.isError && <p role="alert">{datasets.error.message}</p>}
              <ul className="row-list">
                {datasets.data?.map((dataset) => (
                  <li key={dataset.datasetId}>
                    Dataset {dataset.datasetId} ·{' '}
                    {dataset.hasToken ? 'Token configured' : 'Token missing'}{' '}
                    <button
                      type="button"
                      className="button"
                      disabled={busy || !dataset.hasToken}
                      onClick={() =>
                        void run(async () => {
                          const response = await apiRequest(
                            root + '/datasets/' + dataset.datasetId + '/token',
                            scope,
                            'DELETE',
                          )
                          if (!response.ok) throw new Error('Could not clear the dataset token.')
                        })
                      }
                    >
                      Clear token
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section
            className="meta-pane"
            id={panelId + '-activity'}
            hidden={activeView !== 'activity'}
            aria-label="Meta delivery activity"
          >
            <div className="meta-section-heading">
              <div>
                <h3>Delivery activity</h3>
                <p>Review lead delivery and resolve failed events.</p>
              </div>
            </div>
            <div className="meta-delivery-summary">
              <p>Real-user webhooks require a Live Meta app. Email digests remain batched.</p>
              <p>
                <a
                  href="https://developers.facebook.com/tools/lead-ads-testing/"
                  target="_blank"
                  rel="noreferrer"
                >
                  Meta Lead Ads Testing Tool <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </p>
              {deliveryHealth.data && (
                <>
                  <p>Delivery {deliveryHealth.data.redis}</p>
                  <LatencySummary label="Webhook latency" stats={deliveryHealth.data} />
                  {deliveryHealth.data.poller && (
                    <LatencySummary label="Poller latency" stats={deliveryHealth.data.poller} />
                  )}
                </>
              )}
            </div>
            <h3>Conversion health</h3>
            {health.isPending && <p role="status">Loading conversion activity…</p>}
            {health.isError && <p role="alert">{health.error.message}</p>}
            {health.data && (
              <>
                <dl className="meta-health-counts">
                  {Object.entries(health.data.counts).map(([name, count]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{count}</dd>
                    </div>
                  ))}
                </dl>
                {health.data.recent.length === 0 && <p>No failed or parked conversions.</p>}
                <ul className="row-list">
                  {health.data.recent.map((item) => (
                    <li key={item._id}>
                      {item.stage} · {item.errorClass?.replaceAll('_', ' ') ?? 'Delivery failed'}
                      <button
                        type="button"
                        className="button"
                        disabled={busy}
                        onClick={() =>
                          void run(() =>
                            api('/meta/conversion-events/' + item._id + '/retry', scope, 'POST'),
                          )
                        }
                      >
                        Retry
                      </button>
                    </li>
                  ))}
                </ul>
                {!!health.data.recentSkipped?.length && (
                  <>
                    <h4>Recently skipped conversions</h4>
                    <ul className="row-list">
                      {health.data.recentSkipped.map((item) => (
                        <li key={item._id}>
                          {item.stage} ·{' '}
                          {item.errorClass?.replaceAll('_', ' ') ?? 'Reason unavailable'}
                          {item.errorClass === 'feedback_disabled' &&
                            ' · Enable Meta conversion feedback in Conversions.'}
                          {item.errorClass === 'no_dataset' &&
                            ' · Save a dataset token for this connection in Conversions.'}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
            <h3>Failed lead intake</h3>
            {failures.isPending && <p role="status">Loading intake failures…</p>}
            {failures.data?.length === 0 && <p>No failed deliveries.</p>}
            <ul className="row-list">
              {failures.data?.map((row) => (
                <li key={row._id}>
                  Form {row.formId} · {row.errorClass?.replaceAll('_', ' ') ?? 'Intake failed'}{' '}
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() =>
                      void run(() => api(root + '/failures/' + row._id + '/retry', scope, 'POST'))
                    }
                  >
                    Retry
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      {creatingCampaign && (
        <Dialog title="Create Meta campaign" onClose={() => setCreatingCampaign(false)}>
          <ActionForm
            label="Create campaign"
            onSave={async ({ campaignName }) => {
              await api('/meta/campaigns', scope, 'POST', { campaignName })
              await cache.invalidateQueries({ queryKey: ['workspace', scope, '/campaign-sheets'] })
              setCreatingCampaign(false)
            }}
          >
            <label>
              Campaign name
              <input name="campaignName" maxLength={160} required autoFocus />
            </label>
          </ActionForm>
        </Dialog>
      )}
      {disconnect && (
        <Dialog title="Disconnect Facebook?" onClose={() => setDisconnect(false)}>
          <p>This connection will stop receiving leads. Existing leads stay in the CRM.</p>
          <button className="button" disabled={busy} onClick={() => setDisconnect(false)}>
            Cancel
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api(root, scope, 'DELETE')
                setDisconnect(false)
              })
            }
          >
            Disconnect Facebook
          </button>
        </Dialog>
      )}
      {overview.data && (
        <details className="meta-disclosure">
          <summary>
            Meta connections across workspaces <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <LatencySummary
            label="Webhook latency across workspaces"
            stats={overview.data.delivery}
          />
          {overview.data.delivery.poller && (
            <LatencySummary
              label="Poller latency across workspaces"
              stats={overview.data.delivery.poller}
            />
          )}
          <div className="toolbar">
            <button
              className="button"
              disabled={!overviewCursor.length}
              onClick={() => setOverviewCursor(overviewCursor.slice(0, -1))}
            >
              Previous workspaces
            </button>
            <button
              className="button"
              disabled={!overview.data.nextCursor}
              onClick={() => {
                if (overview.data?.nextCursor)
                  setOverviewCursor([...overviewCursor, overview.data.nextCursor])
              }}
            >
              Next workspaces
            </button>
          </div>
          <ul className="meta-list meta-overview-rows">
            {overview.data.connections.map((row) => (
              <li key={row._id}>
                <strong>
                  {overview.data?.workspaces.find((workspace) => workspace._id === row.workspaceId)
                    ?.name ?? row.workspaceId}
                </strong>
                <span>
                  {row.status} - {row.health}
                </span>
                <ul>
                  {overview.data?.pages
                    .filter((page) => page.connectionId === row._id)
                    .map((page) => (
                      <li key={page._id}>
                        {page.name} -{' '}
                        {page.webhookSubscribed ? 'Webhook subscribed' : 'Webhook off'}
                      </li>
                    ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}
      {overview.data && (
        <details className="meta-disclosure">
          <summary>
            Recent Meta audit activity <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <form
            className="meta-date-form meta-audit-controls"
            onSubmit={(event) => {
              event.preventDefault()
              const fields = new FormData(event.currentTarget)
              const range = new URLSearchParams()
              const from = fields.get('from')
              const to = fields.get('to')
              if (from) range.set('from', new Date(String(from)).toISOString())
              if (to) range.set('to', new Date(String(to)).toISOString())
              setAuditQuery(range.toString())
            }}
          >
            <label>
              From
              <input name="from" type="datetime-local" />
            </label>
            <label>
              To
              <input name="to" type="datetime-local" />
            </label>
            <button className="button">Filter</button>
            <button
              type="button"
              className="button"
              onClick={async () => {
                setAuditError('')
                try {
                  const filters = new URLSearchParams(auditQuery)
                  filters.set('format', 'csv')
                  const response = await apiRequest('/meta/audit?' + filters, scope)
                  if (!response.ok) throw new Error('Could not download Meta audit activity.')
                  const href = URL.createObjectURL(await response.blob())
                  const download = document.createElement('a')
                  download.href = href
                  download.download = 'meta-audit.csv'
                  download.click()
                  setTimeout(() => URL.revokeObjectURL(href), 1000)
                  if (response.headers.get('x-export-truncated') === 'true')
                    setAuditError(
                      'Export capped at 1,000 rows. Choose a narrower date range for the rest.',
                    )
                } catch {
                  setAuditError('Could not download Meta audit activity.')
                }
              }}
            >
              Download CSV
            </button>
          </form>
          {(auditError || audit.error) && <p role="alert">{auditError || audit.error?.message}</p>}
          {audit.data?.truncated && <p>Showing the first 100 matching audit entries.</p>}

          <ul className="meta-list meta-audit-rows">
            {(auditQuery ? (audit.data?.rows ?? []) : overview.data.audit).map((entry) => (
              <li key={entry._id}>
                <div>
                  <small>Action</small>
                  <strong>{entry.action}</strong>
                </div>
                <div>
                  <small>Workspace</small>
                  <span>
                    {overview.data?.workspaces.find((row) => row._id === entry.workspaceId)?.name ??
                      entry.workspaceId}
                  </span>
                </div>
                <div>
                  <small>Actor{entry.target ? ' and Page' : ''}</small>
                  <span>
                    {entry.actorId}
                    {entry.target && ' / ' + entry.target}
                  </span>
                </div>
                <div>
                  <small>Time</small>
                  <time dateTime={entry.createdAt}>
                    {new Date(entry.createdAt).toLocaleString()}
                  </time>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

const pageLabels: Record<string, string> = {
  available: 'Available',
  already_connected_here: 'Already connected here',
  unavailable: 'Unavailable: already connected elsewhere',
  leads_access_missing: 'Leads access missing',
  saved: 'Saved',
}

function MetaPagePicker({
  scope,
  selectionId,
  onFinish,
}: {
  scope: string
  selectionId: string
  onFinish: (rows: { id: string; name?: string; status: string; message?: string }[]) => void
}) {
  const path = '/meta/oauth/selections/' + encodeURIComponent(selectionId)
  const pending = useApi<{
    pages: {
      id: string
      name?: string
      status: string
      workspaceId?: string
      workspaceName?: string
    }[]
  }>(scope, path)
  const [selected, setSelected] = useState<string[]>([])
  const [confirmMove, setConfirmMove] = useState(false)
  const moves = Object.fromEntries(
    (pending.data?.pages ?? [])
      .filter(
        (page) =>
          selected.includes(page.id) &&
          page.status === 'unavailable' &&
          page.workspaceId &&
          page.workspaceId !== scope,
      )
      .map((page) => [page.id, page.workspaceId]),
  )
  const moving = Object.keys(moves).length > 0
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function finish(confirm: boolean) {
    if (confirm && moving && !confirmMove) {
      setConfirmMove(true)
      return
    }
    setBusy(true)
    setError('')
    try {
      if (confirm) {
        const result = await api<{
          results: { id: string; name?: string; status: string; message?: string }[]
        }>(path, scope, 'POST', { pageIds: selected, autoImport: true, ...(moving && { moves }) })
        onFinish(result.results)
      } else {
        const result = await apiRequest(path, scope, 'DELETE')
        if (!result.ok && result.status !== 404) throw new Error('Could not cancel Page selection.')
        onFinish([])
      }
    } catch (error) {
      setError((error as Error).message)
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Select Facebook Pages"
      onClose={() => {
        if (!busy) void finish(false)
      }}
    >
      <p>Select only this client's Pages.</p>
      {pending.isPending && <p role="status">Loading Facebook Pages…</p>}
      {pending.isError && <p role="alert">{pending.error.message}</p>}
      {error && <p role="alert">{error}</p>}
      {pending.data?.pages.length === 0 && <p>No Pages are available for this login.</p>}
      <ul className="row-list">
        {pending.data?.pages.map((page) => (
          <li key={page.id}>
            <label>
              <input
                type="checkbox"
                disabled={
                  busy ||
                  (page.status === 'unavailable' &&
                    (!page.workspaceId || page.workspaceId === scope))
                }
                checked={selected.includes(page.id)}
                onChange={(event) => {
                  setConfirmMove(false)
                  setSelected(
                    event.target.checked
                      ? [...selected, page.id]
                      : selected.filter((id) => id !== page.id),
                  )
                }}
              />{' '}
              {page.name ?? page.id}
            </label>
            <small>
              {pageLabels[page.status]}
              {page.workspaceId && ' · ' + (page.workspaceName ?? page.workspaceId)}
            </small>
          </li>
        ))}
      </ul>
      {confirmMove && (
        <p role="status">
          Moving these Pages disables their old mappings. Existing leads stay in their original
          workspaces.
        </p>
      )}
      <button className="button" disabled={busy} onClick={() => void finish(false)}>
        Cancel
      </button>
      <Button
        size="compact"
        className="button primary"
        disabled={busy || !selected.length}
        onClick={() => void finish(true)}
      >
        {confirmMove ? 'Confirm Page move' : 'Confirm Pages'}
      </Button>
    </Dialog>
  )
}
