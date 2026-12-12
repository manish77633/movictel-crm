'use client'
import { Button } from './landing/button'
import { useState } from 'react'
import { GoogleSheetsIcon } from './google-sheets-icon'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeftRight,
  Check,
  CircleCheck,
  Save,
  Sheet,
  Copy,
  CopyPlus,
  Link2,
  List,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import { api } from '../lib/api'
import { ActionForm, Dialog } from './crm-forms'
import { useApi } from './workspace-data'

const path = '/integrations/google-sheets'
export type CampaignSheet = {
  _id: string
  kind?: 'meta'
  campaignName: string
  tabName?: string
  tabs?: { sheetId: number; title: string }[]
  lastSyncAt?: string
  lastChangedAt?: string
  lastChangeImported?: number
  lastChangeUpdated?: number
}
type SheetConnection = CampaignSheet & {
  url?: string
  sheetId?: number
  tabRevision?: string
  tabs?: { sheetId: number; title: string }[]
  skipped?: number
  error?: string
}
type SheetSettings = { viewerEmail: string; connections: SheetConnection[] }

type SheetTab = { sheetId: number; title: string; url: string }

function useWorkbookTabs(scope: string, url?: string) {
  const workbook = url?.split('#')[0]
  return useQuery({
    queryKey: ['workbook-tabs', scope, workbook],
    queryFn: () => api<{ tabs: SheetTab[] }>(path + '/tabs', scope, 'POST', { url: workbook }),
    enabled: Boolean(workbook),
    staleTime: 60_000,
    retry: false,
  })
}

type SheetImport = { imported: number; updated?: number; skipped: number }

export function sheetChangeText(imported: number, updated = 0) {
  return [
    imported ? imported + (imported === 1 ? ' new lead imported' : ' new leads imported') : '',
    updated ? updated + (updated === 1 ? ' lead updated' : ' leads updated') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function WorkbookTabs({
  scope,
  row,
  disabled,
  onSaved,
}: {
  scope: string
  row: SheetConnection
  disabled: boolean
  onSaved: (result: SheetImport) => Promise<void>
}) {
  const lookup = useWorkbookTabs(scope, row.url)
  const connected =
    row.tabs ?? (row.sheetId === undefined ? [] : [{ sheetId: row.sheetId, title: row.tabName }])
  const [draft, setDraft] = useState<number[]>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const original = connected.map((tab) => tab.sheetId)
  const selected = draft ?? original
  const available = lookup.data?.tabs ?? []
  const tabs = [
    ...available,
    ...connected.filter((tab) => !available.some((item) => item.sheetId === tab.sheetId)),
  ]
  const changed =
    selected.length !== original.length || original.some((sheetId) => !selected.includes(sheetId))
  const removed = original.filter((sheetId) => !selected.includes(sheetId))

  async function save() {
    if (
      removed.length &&
      !confirm(
        'Deselect ' +
          removed.length +
          (removed.length === 1 ? ' tab' : ' tabs') +
          '? Its leads will be archived and pending follow-ups cancelled.',
      )
    )
      return
    setSaving(true)
    setError('')
    try {
      const result = await api<SheetImport>(path + '/' + row._id + '/tabs', scope, 'PATCH', {
        sheetIds: selected,
        revision: row.tabRevision ?? null,
      })
      await onSaved(result)
      setDraft(undefined)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-1.5"
      role="group"
      aria-label={'Tabs for ' + row.campaignName}
    >
      {tabs.map((tab) => {
        const active = selected.includes(tab.sheetId)
        return (
          <button
            key={tab.sheetId}
            type="button"
            aria-pressed={active}
            disabled={disabled || saving || !lookup.isSuccess}
            className={
              'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs font-semibold ' +
              (active
                ? 'border-[#cfdbff] bg-crm-lavender text-crm-blue'
                : 'border-crm-border bg-white text-crm-muted hover:bg-crm-lavender hover:text-crm-blue')
            }
            onClick={() => {
              setError('')
              setDraft(
                active
                  ? selected.filter((sheetId) => sheetId !== tab.sheetId)
                  : [...selected, tab.sheetId],
              )
            }}
          >
            {active && <Check size={13} className="shrink-0" aria-hidden="true" />}
            <span className="min-w-0 break-words">{tab.title}</span>
          </button>
        )
      })}
      {changed && (
        <Button
          size="compact"
          type="button"
          className="button primary"
          disabled={!selected.length || disabled || saving}
          onClick={() => void save()}
        >
          <Save size={14} /> {saving ? 'Saving…' : 'Save tabs'}
        </Button>
      )}
      {changed && !selected.length && <small>Select at least one tab.</small>}
      {error && (
        <small className="error basis-full" role="alert">
          {error}
        </small>
      )}
      {lookup.isLoading && <small role="status">Loading tabs…</small>}
      {lookup.isError && (
        <button
          className="text-button text-xs"
          type="button"
          onClick={() => void lookup.refetch()}
          title={lookup.error.message}
        >
          <RefreshCw size={13} /> Retry tabs
        </button>
      )}
    </div>
  )
}

function DuplicateSheetForm({
  scope,
  row,
  onSave,
}: {
  scope: string
  row: SheetConnection
  onSave: (url: string, campaignName: string) => Promise<void>
}) {
  const lookup = useWorkbookTabs(scope, row.url)
  const active = row.tabs?.length === 1 ? row.tabs[0].sheetId : row.sheetId
  const tabs = lookup.data?.tabs.filter(
    (tab) => (row.tabs?.length ?? 0) > 1 || (tab.sheetId !== active && tab.url !== row.url),
  )
  if (lookup.isError)
    return (
      <div className="form">
        <p role="alert" className="error">
          {lookup.error.message}
        </p>
        <button className="button" type="button" onClick={() => void lookup.refetch()}>
          <RefreshCw size={15} /> Retry
        </button>
      </div>
    )
  if (!tabs) return <p role="status">Loading tabs…</p>
  if (!tabs.length) return <p>This spreadsheet has no other tabs to connect.</p>
  return (
    <ActionForm
      label="Duplicate"
      icon={<CopyPlus size={15} />}
      onSave={async ({ sheetId, campaignName }) => {
        const tab = tabs.find((item) => String(item.sheetId) === sheetId)
        if (!tab) throw new Error('Select a tab to continue.')
        await onSave(tab.url, campaignName)
      }}
    >
      <label>
        Campaign name
        <input
          name="campaignName"
          defaultValue={(row.campaignName || row.tabName || 'Campaign').slice(0, 155) + ' copy'}
          maxLength={160}
          required
        />
      </label>
      <label>
        Spreadsheet tab
        <select name="sheetId" defaultValue={tabs.length === 1 ? tabs[0].sheetId : ''} required>
          <option value="">Select a tab</option>
          {tabs.map((tab) => (
            <option key={tab.sheetId} value={tab.sheetId}>
              {tab.title}
            </option>
          ))}
        </select>
      </label>
    </ActionForm>
  )
}

function SheetConnectionForm({
  scope,
  viewerEmail,
  replacing,
  onSave,
}: {
  scope: string
  viewerEmail?: string
  replacing?: SheetSettings['connections'][number]
  onSave: (url: string, campaignName: string) => Promise<void>
}) {
  const [url, setUrl] = useState(replacing?.url || '')
  const [lookup, setLookup] = useState<{ url: string; tabs: SheetTab[] }>()
  const [selected, setSelected] = useState('')
  const tabs = lookup?.url === url.trim() ? lookup.tabs : undefined
  return (
    <ActionForm
      label={tabs ? (replacing ? 'Replace' : 'Connect') : 'Load tabs'}
      icon={
        tabs ? replacing ? <ArrowLeftRight size={15} /> : <Link2 size={15} /> : <List size={15} />
      }
      onSave={async ({ url, campaignName }) => {
        if (!tabs) {
          const requestedUrl = url.trim()
          const result = await api<{ tabs: SheetTab[]; preferredSheetId?: number }>(
            path + '/tabs',
            scope,
            'POST',
            { url: requestedUrl },
          )
          if (!result.tabs.length) throw new Error('This spreadsheet has no tabs.')
          const preferred = result.tabs.find((tab) => tab.sheetId === result.preferredSheetId)
          const initial = preferred ?? (result.tabs.length === 1 ? result.tabs[0] : undefined)
          setSelected(initial ? String(initial.sheetId) : '')
          setLookup({ url: requestedUrl, tabs: result.tabs })
          return
        }
        const tab = tabs.find((item) => String(item.sheetId) === selected)
        if (!tab) throw new Error('Select a tab to continue.')
        await onSave(tab.url, campaignName)
      }}
    >
      {replacing ? (
        <p>
          Replacing the sheet for <strong>{replacing.campaignName}</strong> archives its current
          leads, cancels their pending follow-ups, and imports the new tab. Client access stays the
          same.
        </p>
      ) : (
        <p>
          Share the spreadsheet as Viewer with <strong>{viewerEmail}</strong>. Include a stable Lead
          ID column.
        </p>
      )}
      <div className={replacing ? 'form' : 'form-grid'}>
        {!replacing && (
          <label>
            Campaign name
            <input
              name="campaignName"
              placeholder="Summer enquiry campaign"
              maxLength={160}
              required
            />
          </label>
        )}
        <label>
          Google Sheets link
          <input
            name="url"
            type="url"
            maxLength={1000}
            required
            value={url}
            onChange={(event) => {
              setUrl(event.target.value)
              setLookup(undefined)
            }}
          />
        </label>
        {tabs && (
          <label>
            Spreadsheet tab
            <select required value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="">Select a tab</option>
              {tabs.map((tab) => (
                <option key={tab.sheetId} value={tab.sheetId}>
                  {tab.title}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </ActionForm>
  )
}

export function useSheetSync(scope: string | undefined, refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; warning: boolean }>()
  async function sync(campaignSheetId?: string) {
    if (!scope || busy) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result = await api<SheetImport & { issues?: string[] }>(path + '/sync', scope, 'POST', {
        campaignSheetId,
      })
      setFeedback({
        message: [
          sheetChangeText(result.imported, result.updated) ||
            (result.issues?.length ? '' : 'Sync complete. No lead changes.'),
          result.skipped ? result.skipped + ' rows skipped. Check the Lead ID column.' : '',
          ...(result.issues ?? []),
        ]
          .filter(Boolean)
          .join(' '),
        warning: !!result.issues?.length || result.skipped > 0,
      })
    } catch (error) {
      setFeedback({ message: (error as Error).message, warning: true })
    } finally {
      try {
        await refresh()
      } finally {
        setBusy(false)
      }
    }
  }
  return { busy, feedback, sync }
}

export function SyncFeedback({ feedback }: { feedback?: { message: string; warning: boolean } }) {
  if (!feedback) return null
  return (
    <div
      className={
        'mt-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-sm ' +
        (feedback.warning
          ? 'border-amber-200 bg-amber-50 text-amber-900'
          : 'border-emerald-200 bg-emerald-50 text-emerald-900')
      }
      role="status"
    >
      {!feedback.warning && <CircleCheck size={16} className="shrink-0" />}
      {feedback.message}
    </div>
  )
}

function SheetMetaFeedback({
  scope,
  row,
  close,
}: {
  scope: string
  row: SheetConnection
  close: () => void
}) {
  const endpoint = path + '/' + row._id + '/meta-feedback'
  const settings = useApi<{
    datasetId?: string
    tokenExpired: boolean
    campaignFeedbackAuthorized?: boolean
    datasets: string[]
  }>(scope, endpoint)
  return (
    <Dialog title={'Meta feedback · ' + row.campaignName} onClose={close}>
      {settings.isPending && <p>Loading dataset settings…</p>}
      {settings.error && (
        <p className="error" role="alert">
          {settings.error.message}
        </p>
      )}
      {settings.data && (
        <>
          <p>
            Send Interested and Converted stage changes for Sheet leads with an original Meta Lead ID.
          </p>
          {settings.data.tokenExpired && (
            <p className="error">Replace the expired dataset token.</p>
          )}
          <ActionForm
            label="Save dataset"
            onSave={async ({ datasetId, accessToken, authorizeCampaignFeedback }) => {
              await api(endpoint, scope, 'PUT', {
                datasetId,
                ...(accessToken && { accessToken }),
                authorizeCampaignFeedback: authorizeCampaignFeedback === 'on',
              })
              await settings.refetch()
              close()
            }}
          >
            <label>
              Dataset ID
              <input
                name="datasetId"
                required
                pattern="[0-9]{1,32}"
                list="sheet-meta-datasets"
                defaultValue={settings.data.datasetId}
              />
              <datalist id="sheet-meta-datasets">
                {settings.data.datasets.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            </label>
            <label>
              Conversions API token (required for a new dataset or token replacement)
              <input
                name="accessToken"
                type="password"
                maxLength={4096}
                autoComplete="new-password"
              />
            </label>
            <label>
              <input
                type="checkbox"
                name="authorizeCampaignFeedback"
                defaultChecked={settings.data.campaignFeedbackAuthorized}
              />
              I confirm we have permission to share eligible leads’ CRM outcomes with Meta for this
              campaign.
            </label>
            <small>
              With campaign authorization, the team only needs to update lead statuses. Opt-outs
              still apply.
            </small>
            <p>Meta validates the token when the first feedback event is sent.</p>
          </ActionForm>
          {settings.data.datasetId && (
            <ActionForm
              label="Disconnect dataset"
              onSave={async () => {
                await api(endpoint, scope, 'DELETE')
                await settings.refetch()
                close()
              }}
            >
              <p>Disconnecting stops feedback for this campaign.</p>
            </ActionForm>
          )}
        </>
      )}
    </Dialog>
  )
}

export function GoogleSheets({ scope, refresh }: { scope: string; refresh: () => Promise<void> }) {
  const query = useApi<SheetSettings>(scope, path)
  const [adding, setAdding] = useState(false)
  const [feedbackSheet, setFeedbackSheet] = useState<SheetConnection>()
  const [replacing, setReplacing] = useState<SheetConnection>()
  const [duplicating, setDuplicating] = useState<SheetConnection>()
  const [savingDuplicate, setSavingDuplicate] = useState(false)
  const [savingReplacement, setSavingReplacement] = useState(false)
  const [replacementMessage, setReplacementMessage] = useState('')
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState('')
  const { busy, sync, feedback } = useSheetSync(scope, refresh)
  const rows = query.data?.connections || []
  const [copyFeedback, setCopyFeedback] = useState<{ message: string; warning: boolean }>()
  const [manualCopyUrl, setManualCopyUrl] = useState('')
  async function replaceSheet(row: SheetConnection, url: string) {
    setSavingReplacement(true)
    try {
      const result = await api<{ imported: number; skipped: number }>(
        path + '/' + row._id,
        scope,
        'PATCH',
        { url },
      )
      await refresh()
      setReplacementMessage(
        row.campaignName +
          ': ' +
          result.imported +
          ' imported' +
          (result.skipped ? ', ' + result.skipped + ' skipped.' : '.'),
      )
      setReplacing(undefined)
    } finally {
      setSavingReplacement(false)
    }
  }
  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopyFeedback({ message: 'Sheet link copied.', warning: false })
    } catch {
      setCopyFeedback(undefined)
      setManualCopyUrl(url)
    }
  }
  async function removeSheet(row: CampaignSheet) {
    if (
      !confirm(
        'Remove "' +
          row.campaignName +
          '"? Sync will stop and imported leads for this campaign will be archived.',
      )
    )
      return
    setRemoving(true)
    setRemoveError('')
    try {
      await api(path + '/' + row._id, scope, 'DELETE')
      setReplacementMessage(row.campaignName + ' removed.')
      await refresh()
    } catch (error) {
      setRemoveError((error as Error).message)
    } finally {
      setRemoving(false)
    }
  }
  return (
    <section className="surface panel campaign-panel">
      <div className="campaign-panel-header">
        <div className="integration-heading">
          <span className="integration-icon">
            <GoogleSheetsIcon size={27} />
          </span>
          <div>
            <h2>Campaign sheets</h2>
            <p>Connect a sheet for each campaign this client should see.</p>
          </div>
        </div>
        {!!rows.length && (
          <button
            type="button"
            className="button"
            onClick={() => void sync()}
            disabled={busy || removing}
          >
            <RefreshCw size={15} /> {busy ? 'Syncing�' : 'Sync all'}
          </button>
        )}
      </div>
      {feedbackSheet && (
        <SheetMetaFeedback
          scope={scope}
          row={feedbackSheet}
          close={() => setFeedbackSheet(undefined)}
        />
      )}
      {query.isPending && <p>Checking connections�</p>}
      {query.error && (
        <p className="error" role="alert">
          {query.error.message}
        </p>
      )}
      {query.data && !query.data.viewerEmail && (
        <p>Set up Google Sheets credentials on the backend.</p>
      )}
      {!!rows.length && (
        <ul className="row-list campaign-connections">
          {rows.map((row) => (
            <li key={row._id}>
              <div>
                <div className="admin-campaign-name">
                  <Sheet className="mobile-admin-only" size={17} aria-hidden="true" />
                  <strong>{row.campaignName || row.tabName}</strong>
                  <span
                    className={
                      'mobile-admin-only admin-mobile-status' + (row.error ? ' sync-error' : '')
                    }
                  >
                    {row.error ? 'Sync error' : row.lastSyncAt ? 'Synced' : 'Pending sync'}
                  </span>
                </div>
                <WorkbookTabs
                  key={row.tabRevision ?? row._id}
                  scope={scope}
                  row={row}
                  disabled={busy || removing || savingReplacement}
                  onSaved={async (result) => {
                    setReplacementMessage(
                      'Tabs saved for ' +
                        row.campaignName +
                        '. ' +
                        [
                          sheetChangeText(result.imported, result.updated),
                          result.skipped ? result.skipped + ' rows skipped' : '',
                        ]
                          .filter(Boolean)
                          .join(' · '),
                    )
                    await refresh()
                  }}
                />
                <small>
                  {row.lastSyncAt
                    ? 'Last synced ' + new Date(row.lastSyncAt).toLocaleString()
                    : 'Waiting for first sync'}
                </small>
                {!!row.skipped && (
                  <small>
                    {row.skipped} rows skipped because their Lead ID is missing or invalid.
                  </small>
                )}
                {row.error && <small className="error">{row.error}</small>}
              </div>
              <div className="toolbar">
                <button className="button" type="button" onClick={() => setFeedbackSheet(row)}>
                  Meta feedback
                </button>
                {row.url && (
                  <>
                    <button
                      className="button"
                      type="button"
                      onClick={() => row.url && void copyLink(row.url)}
                      aria-label={'Copy link for ' + row.campaignName}
                    >
                      <Copy size={15} /> Copy link
                    </button>
                    <button
                      className="button"
                      type="button"
                      onClick={() => setDuplicating(row)}
                      disabled={busy || removing}
                      aria-label={'Duplicate ' + row.campaignName}
                    >
                      <CopyPlus size={15} /> Duplicate
                    </button>
                  </>
                )}
                <button
                  className="button"
                  type="button"
                  onClick={() => void sync(row._id)}
                  disabled={busy || removing}
                  aria-label={'Sync ' + row.campaignName}
                >
                  <RefreshCw size={15} /> Sync
                </button>
                <button
                  className="button"
                  type="button"
                  onClick={() => {
                    setReplacementMessage('')
                    setReplacing(row)
                  }}
                  disabled={busy || removing}
                  aria-label={'Replace sheet for ' + row.campaignName}
                >
                  <ArrowLeftRight size={15} /> Replace
                </button>
                <button
                  className="button danger"
                  type="button"
                  onClick={() => void removeSheet(row)}
                  disabled={busy || removing}
                  aria-label={'Remove sheet for ' + row.campaignName}
                >
                  <Trash2 size={15} /> Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <SyncFeedback feedback={feedback} />
      <SyncFeedback feedback={copyFeedback} />
      {manualCopyUrl && (
        <Dialog title="Copy sheet link" onClose={() => setManualCopyUrl('')}>
          <input
            aria-label="Sheet link"
            readOnly
            value={manualCopyUrl}
            onFocus={(event) => event.target.select()}
          />
        </Dialog>
      )}
      <SyncFeedback
        feedback={replacementMessage ? { message: replacementMessage, warning: false } : undefined}
      />
      {duplicating && (
        <Dialog
          title="Duplicate campaign sheet"
          onClose={() => {
            if (!savingDuplicate) setDuplicating(undefined)
          }}
        >
          <DuplicateSheetForm
            scope={scope}
            row={duplicating}
            onSave={async (url, campaignName) => {
              setSavingDuplicate(true)
              try {
                await api(path, scope, 'POST', { url, campaignName, importNow: true })
                await refresh()
                setReplacementMessage(campaignName + ' is ready in Overview.')
                setDuplicating(undefined)
              } finally {
                setSavingDuplicate(false)
              }
            }}
          />
        </Dialog>
      )}
      {replacing && (
        <Dialog
          title="Replace campaign sheet"
          onClose={() => {
            if (!savingReplacement) setReplacing(undefined)
          }}
        >
          <SheetConnectionForm
            scope={scope}
            replacing={replacing}
            onSave={(url) => replaceSheet(replacing, url)}
          />
        </Dialog>
      )}
      {removeError && (
        <p className="error" role="alert">
          {removeError}
        </p>
      )}
      {query.data?.viewerEmail &&
        (adding || !rows.length ? (
          <SheetConnectionForm
            scope={scope}
            viewerEmail={query.data.viewerEmail}
            onSave={async (url, campaignName) => {
              await api(path, scope, 'POST', { url, campaignName })
              setAdding(false)
              setReplacementMessage(campaignName + ' connected.')
              await refresh()
            }}
          />
        ) : (
          <Button
            size="compact"
            className="button primary"
            type="button"
            onClick={() => setAdding(true)}
          >
            <Plus size={15} /> Add sheet
          </Button>
        ))}
    </section>
  )
}
