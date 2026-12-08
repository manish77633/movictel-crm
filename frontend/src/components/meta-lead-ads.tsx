import { useId, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'next/navigation'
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
type Page = { _id: string; name: string; webhookSubscribed: boolean; lastWebhookAt?: string }
type LeadForm = {
  _id: string
  name: string
  enabled: boolean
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
}: {
  scope: string
  campaigns: CampaignSheet[]
  manager: boolean
}) {
  const cache = useQueryClient()
  const datasetOptions = useId()
  const status = useSearchParams().get('status') ?? ''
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
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [creatingCampaign, setCreatingCampaign] = useState(false)
  const [queuedConnection, setQueuedConnection] = useState('')
  const connectionRows = connections.data?.configured ? connections.data.rows : undefined
  const connection = connectionRows?.find((row) => row._id === selection) ?? connectionRows?.[0]
  const root = connectionsPath + '/' + (connection?._id ?? '')
  const enabled = Boolean(connection)
  const pages = useApi<Page[]>(scope, root + '/pages', enabled)
  const forms = useApi<LeadForm[]>(scope, root + '/forms', enabled)
  const datasets = useApi<Dataset[]>(scope, root + '/datasets', enabled && manager)
  const failures = useApi<Failure[]>(scope, root + '/failures', enabled)
  const mappings = useApi<Mapping[]>(scope, '/meta/stage-mappings', enabled && manager)
  const health = useApi<{
    counts: Record<string, number>
    recent: { _id: string; stage: string; errorClass?: string }[]
  }>(scope, root + '/conversion-health', enabled)

  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await action()
      await cache.invalidateQueries({ queryKey: ['workspace', scope] })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The Meta action failed.')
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
    const fields = new FormData(event.currentTarget)
    const datasetId = String(fields.get('datasetId'))
    const configured = datasets.data?.find((row) => row.datasetId === datasetId)
    event.currentTarget.reset()
    void run(() =>
      api(root + '/datasets/' + encodeURIComponent(datasetId), scope, 'PUT', {
        accessToken: fields.get('token'),
        campaignIds: configured?.campaignIds ?? [],
        connectionDefault: configured?.connectionDefault ?? true,
      }),
    )
  }

  return (
    <section className="surface panel meta-lead-ads">
      <header>
        <h2>Meta Lead Ads</h2>
      </header>
      {oauthMessages[status] && (
        <p role="status">
          {oauthMessages[status]} {oauthResult.data?.missingScopes.join(', ')}
        </p>
      )}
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
            <button type="button" className="button primary" disabled>
              Connect Facebook
            </button>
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
        <div className="toolbar">
          <button className="button primary" disabled={busy} onClick={() => connect()}>
            Connect Facebook
          </button>
          {!connection ? (
            <p>No Facebook connections.</p>
          ) : (
            <>
              <label>
                Connection{' '}
                <select
                  value={connection._id}
                  onChange={(event) => setSelection(event.target.value)}
                >
                  {connectionRows.map((row) => (
                    <option value={row._id} key={row._id}>
                      Facebook account {row.fbUserId}
                    </option>
                  ))}
                </select>
              </label>
              <span role="status" className="meta-connection-status">
                {connection.status !== 'active' || connection.health === 'invalid'
                  ? 'Reconnect needed'
                  : connection.health === 'expiring'
                    ? 'Expiring'
                    : 'Valid'}
              </span>
              <button
                className="button"
                disabled={busy}
                onClick={() => connect(connection.clientId)}
              >
                Reconnect
              </button>
              <button className="button" disabled={busy} onClick={() => setDisconnect(true)}>
                Disconnect
              </button>
            </>
          )}
        </div>
      )}
      {connection && (
        <>
          <h3>Pages and forms</h3>
          <div className="toolbar">
            {manager && (
              <button className="button" onClick={() => setCreatingCampaign(true)}>
                Create Meta campaign
              </button>
            )}
            <button
              className="button"
              disabled={
                busy || !forms.data?.some((form) => form.enabled && form.campaignConnectionId)
              }
              onClick={() =>
                void run(async () => {
                  setQueuedConnection('')
                  await api(root + '/sync', scope, 'POST')
                  setQueuedConnection(connection._id)
                })
              }
            >
              Sync Meta leads
            </button>
          </div>
          {queuedConnection === connection._id && (
            <p role="status">Meta lead import queued. Check Leads when it finishes.</p>
          )}
          {[pages, forms, failures, ...(manager ? [datasets] : [])].map((query, index) =>
            query.isError ? (
              <p role="alert" key={index}>
                {query.error.message}
              </p>
            ) : null,
          )}
          {(pages.isPending || forms.isPending) && <p role="status">Loading Pages and forms…</p>}
          {pages.data?.length === 0 && <p>No Pages are available for this connection.</p>}
          <ul className="row-list">
            {pages.data?.map((page) => (
              <li key={page._id}>
                <label>
                  <input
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
                  />{' '}
                  {page.name}
                </label>
                <small>
                  Last webhook{' '}
                  {page.lastWebhookAt
                    ? new Date(page.lastWebhookAt).toLocaleString()
                    : 'unavailable'}
                </small>
              </li>
            ))}
          </ul>
          {forms.data?.length === 0 && <p>No lead forms are available.</p>}
          <ul className="row-list">
            {forms.data?.map((form) => (
              <li key={form._id}>
                <label>
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    disabled={busy}
                    onChange={(event) =>
                      void run(() =>
                        api(root + '/forms/' + form._id, scope, 'PATCH', {
                          enabled: event.target.checked,
                        }),
                      )
                    }
                  />{' '}
                  {form.name}
                </label>
                <label>
                  Campaign{' '}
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
                      .filter((row) => row.kind === 'meta' || row._id === form.campaignConnectionId)
                      .map((row) => (
                        <option key={row._id} value={row._id}>
                          {row.campaignName || row.tabName}
                        </option>
                      ))}
                  </select>
                </label>
                <small>
                  Last poll{' '}
                  {form.lastPolledAt ? new Date(form.lastPolledAt).toLocaleString() : 'unavailable'}
                </small>
              </li>
            ))}
          </ul>
          {manager && (
            <>
              <h3>Stage events</h3>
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
                      Event name <input name="event" defaultValue={mapping.eventName} required />
                    </label>
                    <label className="meta-stage-enabled">
                      <input type="checkbox" name="enabled" defaultChecked={mapping.enabled} />{' '}
                      Enabled
                    </label>
                    <button className="button">Save mapping</button>
                  </fieldset>
                </form>
              ))}
              <h3>Conversion datasets</h3>
              <p>
                Enter an Events Manager or system user token for this dataset. Upload events within
                seven days of the recorded stage change.
              </p>
              <form className="form" onSubmit={saveDataset}>
                <label>
                  Dataset ID{' '}
                  <input
                    name="datasetId"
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
                  <input type="password" name="token" required autoComplete="off" />
                </label>
                <button className="button" disabled={busy}>
                  Save dataset token
                </button>
              </form>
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
            </>
          )}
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
    </section>
  )
}
