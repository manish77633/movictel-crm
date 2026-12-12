'use client'
import { Button } from './landing/button'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useContext, useEffect, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import {
  AudioLines,
  Bell,
  CalendarDays,
  CalendarPlus,
  Clock3,
  FileText,
  StickyNote,
  ChevronDown,
  ChevronsUpDown,
  CircleHelp,
  CircleCheck,
  ChartNoAxesCombined,
  ContactRound,
  LayoutDashboard,
  Layers3,
  Megaphone,
  ListFilter,
  ListOrdered,
  ChevronRight,
  Columns3,
  ExternalLink,
  Eye,
  LogOut,
  Menu,
  MessageCircle,
  PanelLeftClose,
  Pencil,
  Plus,
  Search,
  Save,
  RefreshCw,
  Sheet,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserMinus,
  UserPlus,
  KeyRound,
  UsersRound,
  X,
} from 'lucide-react'
import { api, apiRequest, clientPreviewLink } from '../lib/api'
import {
  stages,
  reportFrom,
  type Lead,
  type Stage,
  type Report,
  type Task,
  type Activity,
} from '../lib/demo'
import {
  Avatar,
  ContactLinks,
  Dashboard,
  LeadTable,
  LeadTimestamp,
  Source,
  Status,
  shortDate,
} from './dashboard'
import { Pipeline } from './pipeline'
import { MetaLeadAds, metaReturnWorkspaceKey } from './meta-lead-ads'
import { LeadFilter } from './lead-filter'
import {
  ClientPreviewContext,
  useApi,
  useWorkspace,
  type LeadDetails,
  type Member,
} from './workspace-data'
import { ActionForm, Dialog, Empty, FollowUpFields, LeadFields } from './crm-forms'
import {
  GoogleSheets,
  SyncFeedback,
  sheetChangeText,
  useSheetSync,
  type CampaignSheet,
} from './google-sheets'
import { Support, useSupportThreads } from './support'
import { PasswordField } from './password-field'
import {
  NotificationInbox,
  formatNotificationDate,
  initialNotificationFilters,
  type AlertItem,
  type NotificationPage,
} from './notifications'

const navigation = [
  ['Overview', LayoutDashboard],
  ['Leads', ContactRound],
  ['Pipeline', Columns3],
  ['Follow-ups', CalendarDays],
  ['Analytics', ChartNoAxesCombined],
  ['Admin panel', UsersRound],
  ['Support', MessageCircle],
  ['Team', UsersRound],
  ['Settings', Settings],
] as const
const adminTabs = [
  ['Workspaces', Layers3],
  ['Clients', UsersRound],
  ['Campaigns', Megaphone],
  ['Access', KeyRound],
] as const

type View = (typeof navigation)[number][0]
type LeadProgress = { pending: number; updated: number; locked: number }
const primaryViews: readonly View[] = ['Overview', 'Leads', 'Pipeline', 'Support', 'Settings']
const leadSourceOptions = [
  { value: 'Google Sheets', label: 'Google Sheets' },
  { value: 'Manual', label: 'Manual' },
  { value: 'meta-lead-ads', label: 'Meta Lead Ads' },
  { value: 'Facebook', label: 'Facebook' },
  { value: 'Instagram', label: 'Instagram' },
]
function saveLead(input: Record<string, string>) {
  const phone = input.phone.replace(/[\s().-]/g, '')
  if (phone && !/^\+[1-9]\d{7,14}$/.test(phone)) {
    throw new Error('Enter a phone number with its country code, for example +91 98765 43210.')
  }
  return {
    ...input,
    phone,
    tags: input.tags
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  }
}
function saveTask(input: Record<string, string>, leadId: string) {
  return { ...input, leadId, dueAt: new Date(input.dueAt).toISOString() }
}
type ClientProfile = {
  name: string
  email: string
  phone: string
  notificationEmails: string[]
}

function clientProfileInput(input: Record<string, string>) {
  return {
    name: input.name,
    email: input.email,
    phone: input.phone,
    notificationEmails: input.notificationEmails
      .split(',')
      .map((address) => address.trim())
      .filter(Boolean),
    ...(input.password && { password: input.password }),
  }
}

function ClientProfileFields({ profile }: { profile?: ClientProfile }) {
  return (
    <>
      <label>
        Client name
        <input name="name" required maxLength={160} defaultValue={profile?.name} />
      </label>
      <label>
        Primary login email
        <input name="email" type="email" required maxLength={254} defaultValue={profile?.email} />
      </label>
      <label>
        Phone number
        <input name="phone" type="tel" maxLength={40} defaultValue={profile?.phone} />
      </label>
      <label>
        Extra notification emails
        <input
          name="notificationEmails"
          type="email"
          multiple
          defaultValue={profile?.notificationEmails.join(', ')}
        />
        <small>
          Separate addresses with commas. Lead summaries go to the primary email and each extra
          address when enabled.
        </small>
      </label>
      <PasswordField
        label={profile ? 'New password' : 'Password'}
        name="password"
        autoComplete="new-password"
        minLength={12}
        maxLength={128}
        required={!profile}
      />
      {profile ? (
        <small>
          Leave the password blank to keep it. Changing the primary email or password signs the
          client out of existing sessions.
        </small>
      ) : (
        <p>Share these sign-in details with the client privately.</p>
      )}
    </>
  )
}
export function Workspace() {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 15_000 } } }),
  )
  return (
    <QueryClientProvider client={client}>
      <Suspense fallback={<Empty loading>Loading…</Empty>}>
        <WorkspaceRoute />
      </Suspense>
    </QueryClientProvider>
  )
}
function WorkspaceRoute() {
  const params = useSearchParams()
  const memberId = params.get('clientPreview')
  const workspaceId = params.get('workspace') ?? ''
  const preview = memberId === null ? null : { memberId, workspaceId }
  return (
    <ClientPreviewContext.Provider value={preview}>
      <WorkspaceContent key={preview ? workspaceId + ':' + memberId : 'workspace'} />
    </ClientPreviewContext.Provider>
  )
}
function WorkspaceContent() {
  const params = useSearchParams()
  const router = useRouter()
  const queryClient = useQueryClient()
  const preview = useContext(ClientPreviewContext)
  const [previewEdit, setPreviewEdit] = useState(Boolean(preview))
  const canEdit = !preview || previewEdit
  const demo = !preview && params.get('demo') === '1'
  const requested = params.get('view')
  useEffect(() => {
    if (!params.has('status') || preview || demo) return
    try {
      const value = sessionStorage.getItem(metaReturnWorkspaceKey)
      if (!value) return
      sessionStorage.removeItem(metaReturnWorkspaceKey)
      const saved = JSON.parse(value)
      if (
        !/^[a-f0-9]{24}$/.test(saved.workspace) ||
        !['Admin panel', 'Settings'].includes(saved.view)
      )
        return
      const url = new URL(window.location.href)
      url.searchParams.set('workspace', saved.workspace)
      url.searchParams.set('view', saved.view)
      if (url.href !== window.location.href) window.location.replace(url.href)
    } catch {}
  }, [params, preview, demo])
  const [requestedView, setView] = useState<View | undefined>(
    () => navigation.find(([name]) => name === requested)?.[0],
  )
  const [adminTab, setAdminTab] = useState<(typeof adminTabs)[number][0]>(() =>
    params.has('status') ? 'Campaigns' : 'Workspaces',
  )
  const [leadSourceTab, setLeadSourceTab] = useState<'Google Sheets' | 'Meta Lead Ads'>(() =>
    params.has('status') ? 'Meta Lead Ads' : 'Google Sheets',
  )
  const [drawer, setDrawer] = useState(false),
    [collapsed, setCollapsed] = useState(false)
  const requestedLead = params.get('lead')
  const initialLead = requestedLead && /^[a-f0-9]{24}$/.test(requestedLead) ? requestedLead : ''
  const [dialog, setDialog] = useState(initialLead ? 'details' : ''),
    [selectedLead, setSelectedLead] = useState(initialLead)
  const [notificationFilters, setNotificationFilters] = useState(initialNotificationFilters)
  const [notificationBusy, setNotificationBusy] = useState(false)
  const [teamEmailSaving, setTeamEmailSaving] = useState<{ id: string; enabled: boolean }>()
  const [returnToInbox, setReturnToInbox] = useState(false)
  const [focusedAlert, setFocusedAlert] = useState<AlertItem>()
  const batch = params.get('batch')
  const [toast, setToast] = useState(''),
    [search, setSearch] = useState(''),
    [query, setQuery] = useState('')
  const [success, setSuccess] = useState('')
  const [status, setStatus] = useState(''),
    [source, setSource] = useState(''),
    [agent, setAgent] = useState(''),
    [sort, setSort] = useState('newest'),
    [page, setPage] = useState(1)
  const [selection, setSelection] = useState<string[]>([])
  const [pendingBatch, setPendingBatch] = useState(false)
  const [selectedSheet, setSelectedSheet] = useState('')
  const [editingClient, setEditingClient] = useState<Member>()
  const [clientCampaignIds, setClientCampaignIds] = useState<string[] | null>(null)
  const [clientTabs, setClientTabs] = useState<Record<string, number[]>>({})
  const [range, setRange] = useState('all'),
    [from, setFrom] = useState(''),
    [to, setTo] = useState('')
  const [taskTab, setTaskTab] = useState('Upcoming')
  const [rescheduling, setRescheduling] = useState<Task>()
  const state = useWorkspace(demo, params.get('workspace') ?? '', previewEdit)
  const [latestMetaLeadBadge, setLatestMetaLeadBadge] = useState(0)
  useEffect(() => {
    if (!state.newMetaLead) return
    const show = window.setTimeout(() => setLatestMetaLeadBadge(state.newMetaLead), 0)
    const hide = window.setTimeout(() => setLatestMetaLeadBadge(0), 4500)
    return () => {
      window.clearTimeout(show)
      window.clearTimeout(hide)
    }
  }, [state.newMetaLead])
  const { data, scope, workspace, account, mutate } = state
  const canManage = demo || workspace?.role === 'owner' || workspace?.role === 'admin'
  const crmAdmin = !!account.data?.canAdministerSheets
  const adminPanel = crmAdmin && canManage
  const canUseSupport = !preview && !demo && Boolean(adminPanel || workspace?.role === 'client')
  const canUseTeam = !demo && !preview && workspace?.role === 'client'
  const canCreateTeamMember = canUseTeam && !workspace?.teamMember
  const supportThreads = useSupportThreads(scope, canUseSupport)
  const supportCount = adminPanel
    ? (supportThreads.data?.rows.filter((row) => row.needsReply).length ?? 0)
    : 0
  const canAddLead = !preview && !workspace?.campaignRestricted
  const view =
    requestedView === 'Admin panel' && !adminPanel
      ? 'Overview'
      : (requestedView === 'Support' && !canUseSupport) || (requestedView === 'Team' && !canUseTeam)
        ? 'Overview'
        : (requestedView ?? (adminPanel ? 'Admin panel' : 'Overview'))
  const polishedOverview = view === 'Overview' && !preview && canManage
  const sheets = useApi<CampaignSheet[]>(scope, '/campaign-sheets')
  const campaignSheets = sheets.data || []
  const activeCampaign = campaignSheets.find((sheet) => sheet._id === selectedSheet)
  const campaignSheetId = activeCampaign?._id
  const canSyncSheets = activeCampaign
    ? activeCampaign.kind !== 'meta'
    : campaignSheets.some((campaign) => campaign.kind !== 'meta')
  const latestSheetSync =
    activeCampaign?.lastSyncAt ??
    campaignSheets
      .filter((sheet) => !activeCampaign && sheet.lastSyncAt)
      .reduce<string | undefined>(
        (latest, sheet) => (!latest || sheet.lastSyncAt! > latest ? sheet.lastSyncAt : latest),
        undefined,
      )
  const sheetSync = useSheetSync(scope, state.refreshWorkspace)
  const seenSheetChanges = useRef<{ scope: string; values: Map<string, string | undefined> }>(null)
  useEffect(() => {
    if (!scope || preview || !sheets.data) return
    const previous = seenSheetChanges.current
    const rows = sheets.data
    seenSheetChanges.current = {
      scope,
      values: new Map(rows.map((row) => [row._id, row.lastChangedAt])),
    }
    if (previous?.scope !== scope) return
    const changes = rows.filter(
      (row) =>
        row.lastChangedAt &&
        previous.values.has(row._id) &&
        previous.values.get(row._id) !== row.lastChangedAt,
    )
    const description = sheetChangeText(
      changes.reduce((total, row) => total + (row.lastChangeImported ?? 0), 0),
      changes.reduce((total, row) => total + (row.lastChangeUpdated ?? 0), 0),
    )
    if (description) setSuccess(description + '.')
  }, [scope, preview, sheets.data])
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search)
      setPage(1)
    }, 300)
    return () => clearTimeout(timer)
  }, [search])
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(''), 3800)
      return () => clearTimeout(timer)
    }
  }, [toast])
  useEffect(() => {
    if (!success) return
    const timer = setTimeout(() => setSuccess(''), 5000)
    return () => clearTimeout(timer)
  }, [success])
  useEffect(() => {
    const client = preview && account.data?.user.name
    document.title = (client ? client + ' · ' : '') + view + ' | movictel-crm'
  }, [view, preview, account.data?.user.name])
  useEffect(() => {
    setSelection([])
  }, [scope, view, status, source, agent, sort, page, query, campaignSheetId])
  const [referenceTime] = useState(() => Date.now())
  const dateStart =
    range === 'all'
      ? undefined
      : range === 'custom'
        ? from
          ? from + 'T00:00:00.000Z'
          : undefined
        : new Date(referenceTime - (Number(range) - 1) * 86400000).toISOString().slice(0, 10) +
          'T00:00:00.000Z'
  const dateEnd = range === 'custom' && to ? to + 'T23:59:59.999Z' : undefined
  const [reportSource, setReportSource] = useState('')
  const dateParams = new URLSearchParams({
    ...(view === 'Analytics' && reportSource && { source: reportSource }),
    ...(campaignSheetId && { campaignSheetId }),
    ...(range === 'all' && { allDates: '1' }),
    ...(dateStart && { from: dateStart }),
    ...(dateEnd && { to: dateEnd }),
  })
  const filters = new URLSearchParams({
    limit: view === 'Pipeline' ? '100' : '25',
    page: String(view === 'Pipeline' ? 1 : page),
    sort,
    ...(campaignSheetId && { campaignSheetId }),
    ...(query && { q: query }),
    ...(status && view !== 'Pipeline' && { status }),
    ...(source && { source }),
    ...(agent && { assignedTo: agent }),
    ...(batch && view === 'Leads' && { batch }),
    ...(pendingBatch && workspace?.role === 'client' && { pendingBatch: '1' }),
  })
  const leadQuery = useApi<{ rows: Lead[]; total: number; progress?: LeadProgress }>(
    scope,
    '/leads?' + filters,
    ['Leads', 'Pipeline', 'Follow-ups'].includes(view),
  )
  const detailsQuery = useApi<LeadDetails>(scope, '/leads/' + selectedLead, !!selectedLead)
  const dashboard = useApi<Report>(
    scope,
    '/dashboard/' + (view === 'Analytics' ? 'analytics' : 'overview') + '?' + dateParams,
    ['Overview', 'Analytics'].includes(view),
  )
  const team = useApi<Member[]>(scope, '/team', true)
  const clientProgress = useApi<Record<string, LeadProgress>>(
    scope,
    '/team/lead-progress',
    adminPanel && view === 'Admin panel',
  )
  const clientProfilePath = '/team/clients/' + editingClient?._id + '/account'
  const clientProfile = useApi<ClientProfile>(
    scope,
    clientProfilePath,
    Boolean(adminPanel && editingClient && dialog === 'edit-client-profile'),
  )
  const tasks = useApi<Task[]>(scope, '/followups', ['Overview', 'Follow-ups'].includes(view))
  const activities = useApi<Activity[]>(scope, '/dashboard/activities', view === 'Overview')
  const notificationParams = new URLSearchParams({
    page: String(notificationFilters.page),
    limit: '5',
    q: notificationFilters.search,
    category: notificationFilters.category,
    status: notificationFilters.status,
  })
  const notifications = useApi<NotificationPage>(
    scope,
    '/notifications?' + notificationParams,
    true,
    true,
  )
  const [soundEnabled, setSoundEnabled] = useState(false)
  const audioContext = useRef<AudioContext | null>(null)
  const lastNewAlert = useRef<{ scope: string | undefined; key: string } | null>(null)
  const newestLeadAlert = useApi<NotificationPage>(
    scope,
    '/notifications?category=new-leads&limit=1',
    soundEnabled && !demo && !preview,
  )
  const newest = newestLeadAlert.data?.rows[0]
  useEffect(() => {
    if (!soundEnabled || !newestLeadAlert.data || demo || preview) return
    const key = newest ? newest.createdAt + ':' + newest._id : ''
    const previous = lastNewAlert.current
    if (previous && previous.scope === scope && previous.key >= key) return
    lastNewAlert.current = { scope, key }
    const audio = audioContext.current
    if (!previous || previous.scope !== scope || audio?.state !== 'running') return
    const start = audio.currentTime
    const tone = audio.createOscillator()
    const volume = audio.createGain()
    tone.frequency.setValueAtTime(740, start)
    tone.frequency.setValueAtTime(988, start + 0.1)
    volume.gain.setValueAtTime(0.1, start)
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.27)
    tone.connect(volume).connect(audio.destination)
    tone.start(start)
    tone.stop(start + 0.28)
  }, [scope, soundEnabled, newestLeadAlert.data, newest, demo, preview])
  useEffect(
    () => () => {
      const audio = audioContext.current
      audioContext.current = null
      if (audio) void audio.close().catch(() => {})
    },
    [],
  )
  async function toggleNotificationSound() {
    if (soundEnabled) {
      setSoundEnabled(false)
      lastNewAlert.current = null
      return
    }
    try {
      const audio = audioContext.current ?? new AudioContext()
      audioContext.current = audio
      await audio.resume()
      setSoundEnabled(true)
    } catch {
      setToast('Notification sound is unavailable in this browser.')
    }
  }
  const notificationSettings = useApi<{ leadEmailEnabled: boolean }>(
    scope,
    '/notification-settings',
    Boolean(canUseTeam && workspace?.teamMember && view === 'Settings'),
  )
  const row = demo ? data.leads.find((lead) => lead._id === selectedLead) : detailsQuery.data?.row
  const importedPlatform = row?.sheetFields
    ?.find(({ label }) => label.trim().toLowerCase() === 'platform')
    ?.value.trim().toLowerCase()
  const leadSource =
    row?.source === 'Google Sheets' && (importedPlatform === 'fb' || importedPlatform === 'facebook')
      ? 'Facebook'
      : row?.source === 'Google Sheets' && (importedPlatform === 'ig' || importedPlatform === 'instagram')
        ? 'Instagram'
        : row?.source
  const leadWhatsApp = row?.sheetFields?.find(({ label }) =>
    /^whatsapp(?:[\s_-]*number)?$/i.test(label.trim()),
  )?.value
  const details =
    demo && row
      ? {
          row,
          notes: data.notes.filter((n) => n.leadId === row._id),
          activities: data.activities.filter((a) => a.leadId === row._id),
          followUps: data.tasks.filter((t) => t.leadId === row._id),
          conversation: data.conversations.find((c) => c.leadId === row._id),
        }
      : detailsQuery.data
  const members: Member[] = demo
    ? [
        {
          _id: 'demo-owner',
          userId: 'demo-owner',
          role: 'owner',
          user: { _id: 'demo-owner', name: 'Taylor Morgan', email: 'taylor@example.test' },
        },
        {
          _id: 'demo-agent',
          userId: 'demo-agent',
          role: 'agent',
          user: { _id: 'demo-agent', name: 'Casey Walker', email: 'casey@example.test' },
        },
      ]
    : team.data || []
  const demoLeads = data.leads
    .filter(
      (row) =>
        (!status || view === 'Pipeline' || row.status === status) &&
        (!source ||
          (source === 'meta-lead-ads'
            ? row.source === 'Facebook' || row.source === 'Instagram'
            : row.source === source)) &&
        (!agent || row.assignedTo === agent) &&
        (!query ||
          [row.name, row.phone, row.email].some((part) =>
            part?.toLowerCase().includes(query.toLowerCase()),
          )),
    )
    .sort((a, b) =>
      sort === 'name'
        ? a.name.localeCompare(b.name)
        : sort === 'oldest'
          ? a.createdAt.localeCompare(b.createdAt)
          : b.createdAt.localeCompare(a.createdAt),
    )
  const leads = demo
    ? view === 'Pipeline'
      ? demoLeads
      : demoLeads.slice((page - 1) * 25, page * 25)
    : leadQuery.data?.rows || []
  const total = demo ? demoLeads.length : leadQuery.data?.total || 0
  const followups = demo
    ? data.tasks.map((task) =>
        task.status === 'pending' && Date.parse(task.dueAt) < Date.now()
          ? { ...task, status: 'overdue' }
          : task,
      )
    : tasks.data || []
  const report = demo ? reportFrom(data, dateStart, dateEnd) : dashboard.data
  const user = demo ? 'Taylor Morgan' : account.data?.user?.name || 'Account'
  function go(next: View) {
    setView(next)
    const url = new URL(window.location.href)
    url.searchParams.set('view', next)
    url.searchParams.delete('lead')
    url.searchParams.delete('batch')
    window.history.replaceState(null, '', url)
    setDrawer(false)
    setStatus('')
    setSource('')
    setAgent('')
    setPage(1)
    setSelectedLead('')
    setDialog('')
  }
  function open(id: string) {
    setReturnToInbox(false)
    setSelectedLead(id)
    setDialog('details')
  }
  function close() {
    setDialog('')
    setSelectedLead('')
    if (params.has('lead')) {
      const url = new URL(window.location.href)
      url.searchParams.delete('lead')
      window.history.replaceState(null, '', url)
    }
  }
  async function change(
    path: string,
    method: string,
    body: Record<string, unknown> = {},
    label = 'Changes saved',
  ) {
    await mutate(path, method, body)
    if (label) setSuccess(label)
  }
  function run(action: () => Promise<unknown>) {
    void action().catch((error) => setToast((error as Error).message))
  }
  async function updateNotifications(
    path: string,
    method: string,
    body: Record<string, unknown> = {},
  ) {
    setNotificationBusy(true)
    try {
      await change('/notifications' + path, method, body, '')
    } finally {
      setNotificationBusy(false)
    }
  }
  async function openNotification(item: AlertItem) {
    setNotificationBusy(true)
    try {
      if (item.leadId) {
        const path = '/leads/' + item.leadId
        const prefix = preview ? '/client-preview/' + encodeURIComponent(preview.memberId) : ''
        await queryClient.fetchQuery({
          queryKey: ['workspace', scope, path, prefix],
          queryFn: () => api<LeadDetails>(prefix + path, scope),
        })
        open(item.leadId)
        setReturnToInbox(true)
      } else {
        setFocusedAlert(item)
        setDialog('notification-detail')
      }
      if (!preview && !demo && !item.read)
        await change('/notifications/' + item._id, 'PATCH', { read: true }, '')
    } finally {
      setNotificationBusy(false)
    }
  }
  function closeLeadDetails() {
    const fromInbox = returnToInbox
    setReturnToInbox(false)
    close()
    if (fromInbox) setDialog('notifications')
  }
  function archiveLead(id: string) {
    if (!confirm('Archive this lead?')) return
    run(async () => {
      await change('/leads/' + id, 'DELETE', {}, 'Lead archived')
      setSelection((current) => current.filter((item) => item !== id))
      close()
    })
  }
  async function exportLeads() {
    let blob: Blob
    if (demo) {
      const csv = (value: string) =>
        '"' + (/^[\s]*[=+@-]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"'
      blob = new Blob(
        [
          'Name,Phone,Source,Status\r\n' +
            demoLeads
              .map((r) => [r.name, r.phone || '', r.source, r.status].map(csv).join(','))
              .join('\r\n'),
        ],
        { type: 'text/csv' },
      )
    } else {
      const response = await apiRequest('/leads/export?' + filters, scope)
      if (!response.ok) throw new Error('Could not export leads. Try again.')
      blob = await response.blob()
    }
    const href = URL.createObjectURL(blob),
      link = document.createElement('a')
    link.href = href
    link.download = 'leads.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
  if (demo && !state.demoLoaded) return <p>Loading workspace…</p>
  if (!demo && !scope)
    return (
      <main className="account crm-workspace-theme">
        <Link href="/" className="brand">
          <AudioLines />
          movictel-crm
        </Link>
        <section className="surface">
          <h1>
            {account.isPending
              ? 'Loading workspace…'
              : account.isError
                ? preview
                  ? 'Client dashboard unavailable'
                  : 'Sign in to your workspace'
                : crmAdmin
                  ? 'Admin panel'
                  : 'No workspace access'}
          </h1>
          {account.isError && (
            <>
              <p>{account.error.message}</p>
              {!preview && (
                <Button
                  size="compact"
                  className="button primary"
                  href={'/account?' + new URLSearchParams({ next: '/workspace?' + params })}
                >
                  Log in
                </Button>
              )}
            </>
          )}
          {crmAdmin && account.data && !account.data.rows.length && (
            <>
              <p>
                Create a workspace for your client. Then connect campaign sheets and grant access.
              </p>
              <ActionForm
                label="Create workspace"
                onSave={async (input) => {
                  await state.createWorkspace(input.name)
                  go('Admin panel')
                }}
              >
                <label>
                  Workspace name
                  <input name="name" required />
                </label>
              </ActionForm>
            </>
          )}
          {account.data && !crmAdmin && <p>Ask your CRM admin to grant workspace access.</p>}
          {!preview && (
            <Link className="text-button" href="/workspace?demo=1">
              Open the interactive demo
            </Link>
          )}
        </section>
      </main>
    )
  function navigate(next: View) {
    setSearch('')
    go(next)
    if (next !== view && window.matchMedia('(max-width: 720px)').matches) {
      window.scrollTo(0, 0)
    }
  }

  function switchWorkspace(item: { _id: string; role: string }) {
    setSelectedSheet('')
    state.setSelected(item._id)
    go(crmAdmin && ['owner', 'admin'].includes(item.role) ? 'Admin panel' : 'Overview')
  }

  function mobileTabs(inNotificationInbox = false) {
    return (
      <nav
        className={'mobile-tabs' + (inNotificationInbox ? ' notification-mobile-tabs' : '')}
        aria-label="Primary workspace tabs"
      >
        {navigation
          .filter(([name]) => primaryViews.includes(name) && (name !== 'Support' || canUseSupport))
          .map(([name, Icon]) => {
            const tab = name === 'Settings' && adminPanel ? 'Admin panel' : name
            const TabIcon = tab === 'Admin panel' ? ShieldCheck : Icon
            const label =
              tab === 'Admin panel'
                ? 'Admin'
                : tab === 'Support' && !adminPanel
                  ? 'Report an issue'
                  : tab
            return (
              <button
                key={tab}
                type="button"
                aria-current={!inNotificationInbox && view === tab ? 'page' : undefined}
                onClick={() => navigate(tab)}
              >
                <TabIcon size={20} aria-hidden="true" />
                <span>{label}</span>
              </button>
            )
          })}
      </nav>
    )
  }

  return (
    <div
      className={
        'app-shell crm-workspace-theme ' +
        (collapsed ? 'collapsed ' : '') +
        (drawer ? 'drawer-open ' : '') +
        (view === 'Support' ? 'support-workspace' : '')
      }
    >
      {drawer && (
        <button
          className="mobile-scrim"
          aria-label="Close navigation"
          onClick={() => setDrawer(false)}
        />
      )}
      <aside
        id="workspace-navigation"
        className="sidebar"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setDrawer(false)
            document.getElementById('mobile-menu-toggle')?.focus()
          }
        }}
      >
        <div className="sidebar-brand">
          <Link href="/" className="brand">
            <AudioLines size={22} />
            <span>movictel-crm</span>
          </Link>
          <button
            className="icon-button sidebar-toggle"
            aria-label="Toggle sidebar"
            title="Toggle sidebar"
            onClick={() => setCollapsed(!collapsed)}
          >
            <PanelLeftClose size={16} />
          </button>
          <button
            className="icon-button mobile-drawer-close"
            aria-label="Close navigation"
            onClick={() => {
              setDrawer(false)
              document.getElementById('mobile-menu-toggle')?.focus()
            }}
          >
            <X size={20} />
          </button>
        </div>
        <button
          className="workspace-switch"
          onClick={() => setDialog('workspaces')}
          disabled={!!preview}
          title={preview ? workspace?.name : 'Switch workspace'}
        >
          <span className="workspace-symbol">
            {(demo ? 'O' : workspace?.name?.[0] || 'R').toUpperCase()}
          </span>
          <span>
            <strong>{demo ? 'Orchard Studio' : workspace?.name}</strong>
            <small>{demo ? 'Demo workspace' : workspace?.role}</small>
          </span>
          {!preview && <ChevronsUpDown size={14} />}
        </button>
        <nav aria-label="Workspace">
          {navigation
            .filter(
              ([name]) =>
                (name !== 'Admin panel' || adminPanel) &&
                (name !== 'Support' || canUseSupport) &&
                (name !== 'Team' || canUseTeam),
            )
            .map(([name, Icon]) => (
              <button
                key={name}
                className={view === name ? 'selected' : ''}
                aria-current={view === name ? 'page' : undefined}
                title={
                  name === 'Support' && supportCount
                    ? 'Support · ' + supportCount + ' need a reply'
                    : name === 'Support' && !adminPanel
                      ? 'Report an issue'
                      : name
                }
                onClick={() => navigate(name)}
              >
                <span className="workspace-nav-icon">
                  <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span>{name === 'Support' && !adminPanel ? 'Report an issue' : name}</span>
                {name === 'Support' && supportCount > 0 && (
                  <span
                    className="ml-auto rounded-md bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900"
                    aria-label={supportCount + ' conversations need a reply'}
                  >
                    {supportCount}
                  </span>
                )}
              </button>
            ))}
        </nav>
        <div className="sidebar-footer">
          <button onClick={() => setDialog('help')} title="Help">
            <CircleHelp size={17} />
            <span>Help</span>
          </button>
          {!preview && (
            <button
              onClick={async () => {
                if (!demo) await api('/auth/logout', undefined, 'POST', {})
                router.push('/')
              }}
              title={demo ? 'Exit demo' : 'Log out'}
            >
              <LogOut size={17} />
              <span>{demo ? 'Exit demo' : 'Log out'}</span>
            </button>
          )}
          <div className="profile">
            <Avatar name={user} />
            <span>
              <strong>{user}</strong>
              <small>{demo ? 'Demo user' : workspace?.role}</small>
            </span>
          </div>
        </div>
      </aside>
      <div className="app-main">
        <header
          className={'topbar' + (view === 'Leads' ? ' topbar-leads' : '')}
          data-overview-topbar={polishedOverview || undefined}
        >
          <div className="top-title">
            <button
              id="mobile-menu-toggle"
              className="icon-button mobile-menu"
              aria-expanded={drawer}
              aria-controls="workspace-navigation"
              aria-label="Open navigation"
              title="Open navigation"
              onClick={() => {
                setDrawer(true)
                requestAnimationFrame(() => {
                  document.querySelector<HTMLButtonElement>('.mobile-drawer-close')?.focus()
                })
              }}
            >
              <Menu size={22} />
            </button>
            <span className="desktop-view-title">{view}</span>
            <Link href="/" className="brand mobile-brand">
              <AudioLines size={19} />
              <span>movictel-crm</span>
            </Link>
            {demo && <span className="demo-label">Demo · Simulated data</span>}
          </div>
          <div className="top-actions">
            {view !== 'Leads' && (
              <button
                className="icon-button mobile-search"
                aria-label="Search leads"
                onClick={() => {
                  go('Leads')
                  requestAnimationFrame(() => document.getElementById('workspace-search')?.focus())
                }}
              >
                <Search size={18} />
              </button>
            )}
            <label className="search">
              <Search size={16} />
              <input
                id="workspace-search"
                aria-label="Search leads"
                placeholder="Search leads…"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  if (view !== 'Leads') go('Leads')
                }}
              />
            </label>
            <button
              className="icon-button"
              aria-label={
                'Notifications' +
                (notifications.data?.unread ? ' · ' + notifications.data.unread + ' unread' : '')
              }
              title="Notifications"
              onClick={() => {
                setNotificationFilters(initialNotificationFilters)
                setDialog('notifications')
              }}
            >
              <Bell size={19} />
              {!!notifications.data?.unread && (
                <span className="notification-count">
                  {notifications.data.unread > 99 ? '99+' : notifications.data.unread}
                </span>
              )}
            </button>
            {canAddLead && (
              <button
                className="icon-button quick-add"
                aria-label="Quick add lead"
                title="Quick add lead"
                onClick={() => setDialog('add')}
              >
                <Plus size={20} />
              </button>
            )}
            <Avatar name={user} />
          </div>
        </header>
        <main className="app-content">
          {preview && (
            <section className="surface campaign-toolbar" aria-label="Client preview">
              <div className="toolbar">
                <Eye size={16} />
                <strong>{user}</strong>
                <span>{previewEdit ? 'Editing client dashboard' : 'Read-only client preview'}</span>
              </div>
              <button
                className={'button' + (previewEdit ? '' : ' primary')}
                aria-pressed={previewEdit}
                onClick={() => {
                  close()
                  setPreviewEdit((editing) => !editing)
                }}
              >
                {previewEdit ? <Eye size={15} /> : <Pencil size={15} />}
                {previewEdit ? 'Done' : 'Edit'}
              </button>
            </section>
          )}
          {workspace?.campaignRestricted && sheets.isSuccess && !campaignSheets.length && (
            <p className="surface campaign-toolbar">Ask your CRM admin for access to a campaign.</p>
          )}
          {campaignSheets.length > 0 &&
            ['Overview', 'Analytics', 'Leads', 'Pipeline'].includes(view) && (
              <section
                className="surface campaign-toolbar"
                aria-label="Campaign filters"
                data-overview-filters={polishedOverview || undefined}
              >
                <LeadFilter
                  label="Campaign"
                  accessibleLabel="Campaign"
                  icon={Sheet}
                  value={campaignSheetId || ''}
                  showValue
                  options={[
                    { value: '', label: 'All campaigns', icon: Layers3 },
                    ...campaignSheets.map((sheet) => ({
                      value: sheet._id,
                      icon: sheet.kind === 'meta' ? Megaphone : Sheet,
                      label:
                        (sheet.campaignName || sheet.tabName) +
                        (sheet.campaignName && sheet.tabName && sheet.tabName !== sheet.campaignName
                          ? ' · ' + sheet.tabName
                          : ''),
                    })),
                  ]}
                  onChange={(value) => {
                    setSelectedSheet(value)
                    setPage(1)
                  }}
                />
                {canSyncSheets && (
                  <div className="campaign-sync-actions">
                    <small>
                      {latestSheetSync
                        ? 'Last sync ' + new Date(latestSheetSync).toLocaleString()
                        : 'Waiting for first sync'}
                    </small>
                    {!preview && (adminPanel || workspace?.role === 'client') && (
                      <button
                        className="button"
                        type="button"
                        disabled={sheetSync.busy}
                        onClick={() => void sheetSync.sync(campaignSheetId)}
                      >
                        <RefreshCw size={15} /> {sheetSync.busy ? 'Refreshing�' : 'Refresh leads'}
                      </button>
                    )}
                  </div>
                )}
                {canSyncSheets && <SyncFeedback feedback={sheetSync.feedback} />}
              </section>
            )}
          {(view === 'Overview' || view === 'Analytics') && (
            <div
              className={'report-layout' + (view === 'Overview' ? ' overview-layout' : '')}
              data-overview-refresh={polishedOverview || undefined}
            >
              <div className="date-row">
                <LeadFilter
                  label="Date range"
                  accessibleLabel="Date range"
                  icon={CalendarDays}
                  value={range}
                  showValue
                  options={[
                    { value: 'all', label: 'All dates' },
                    { value: '1', label: 'Today' },
                    { value: '7', label: 'Last 7 days' },
                    { value: '30', label: 'Last 30 days' },
                    { value: 'custom', label: 'Custom range' },
                  ]}
                  onChange={setRange}
                />
                {view === 'Analytics' && !demo && (
                  <LeadFilter
                    label="Lead source"
                    accessibleLabel="Lead source"
                    icon={Layers3}
                    value={reportSource}
                    showValue
                    options={[{ value: '', label: 'All lead sources' }, ...leadSourceOptions]}
                    onChange={setReportSource}
                  />
                )}
                {range === 'custom' && (
                  <>
                    <input
                      type="date"
                      aria-label="Start date"
                      value={from}
                      onChange={(e) => setFrom(e.target.value)}
                    />
                    <input
                      type="date"
                      aria-label="End date"
                      value={to}
                      onChange={(e) => setTo(e.target.value)}
                    />
                  </>
                )}
              </div>
              {dashboard.isError ? (
                <ErrorLine
                  message={dashboard.error.message}
                  retry={() => void dashboard.refetch()}
                />
              ) : report ? (
                <Dashboard
                  report={report}
                  onOpen={open}
                  onAdd={canAddLead ? () => setDialog('add') : undefined}
                  onLeads={() => go('Leads')}
                  extra={view === 'Analytics'}
                  polishedOverview={polishedOverview}
                />
              ) : (
                <Empty loading>Loading workspace metrics…</Empty>
              )}
              {view === 'Overview' && !campaignSheetId && (
                <div className="dashboard-grid overview-bottom">
                  <section className="surface">
                    <header>
                      <h2>
                        <CalendarDays aria-hidden="true" /> Upcoming follow-ups
                      </h2>
                      <button className="text-button" onClick={() => go('Follow-ups')}>
                        View all
                      </button>
                    </header>
                    <ul className="row-list">
                      {followups
                        .filter((row) => row.status === 'pending')
                        .slice(0, 4)
                        .map((row) => (
                          <li key={row._id}>
                            <button className="text-button" onClick={() => open(row.leadId)}>
                              {row.description}
                            </button>
                            {shortDate(row.dueAt)}
                          </li>
                        ))}
                    </ul>
                    {!followups.some((row) => row.status === 'pending') && (
                      <Empty>No upcoming follow-ups.</Empty>
                    )}
                  </section>
                  <section className="surface">
                    <header>
                      <h2>
                        <ChartNoAxesCombined aria-hidden="true" /> Recent activity
                      </h2>
                      {adminPanel && (
                        <button className="text-button" onClick={() => go('Admin panel')}>
                          Admin panel
                        </button>
                      )}
                    </header>
                    <ul className="row-list">
                      {(demo ? data.activities : activities.data || []).slice(0, 4).map((row) => (
                        <li key={row._id}>
                          {row.detail}
                          <small>{shortDate(row.createdAt)}</small>
                        </li>
                      ))}
                    </ul>
                    {!(demo ? data.activities : activities.data)?.length && (
                      <Empty>Lead activity will appear here.</Empty>
                    )}
                  </section>
                </div>
              )}
            </div>
          )}
          {(view === 'Leads' || view === 'Pipeline') && (
            <>
              <div className="page-title">
                <div>
                  <h1>{view}</h1>
                  <p>
                    {view === 'Leads'
                      ? 'Search and manage your customer records.'
                      : 'Move leads through your sales stages.'}
                  </p>
                </div>
                <div className="toolbar">
                  {view === 'Leads' && !preview && (
                    <button className="button" onClick={() => run(exportLeads)}>
                      Export CSV
                    </button>
                  )}
                  {canAddLead && (
                    <Button
                      size="compact"
                      className="button primary"
                      onClick={() => setDialog('add')}
                    >
                      <Plus size={16} /> Add lead
                    </Button>
                  )}
                </div>
              </div>
              <div className="toolbar filters mobile-lead-filters">
                {view === 'Leads' && (
                  <LeadFilter
                    label="Status"
                    accessibleLabel="Status filter"
                    icon={ListFilter}
                    value={status}
                    options={[
                      { value: '', label: 'All statuses' },
                      ...stages.map((stage) => ({ value: stage, label: stage })),
                    ]}
                    onChange={(value) => {
                      setStatus(value)
                      setPage(1)
                    }}
                  />
                )}
                <LeadFilter
                  label="Source"
                  accessibleLabel="Source filter"
                  icon={Layers3}
                  value={source}
                  options={[{ value: '', label: 'All sources' }, ...leadSourceOptions]}
                  renderOption={({ value, label }) =>
                    value ? <Source name={label} /> : <span>{label}</span>
                  }
                  onChange={(value) => {
                    setSource(value)
                    setPage(1)
                  }}
                />
                {(canManage || canUseTeam) && (
                  <LeadFilter
                    label="Assignee"
                    accessibleLabel="Assignee filter"
                    icon={UsersRound}
                    value={agent}
                    options={[
                      { value: '', label: 'All assignees' },
                      ...members.map((member) => ({
                        value: member.userId,
                        label: member.user?.name || member.role,
                      })),
                    ]}
                    onChange={(value) => {
                      setAgent(value)
                      setPage(1)
                    }}
                  />
                )}
                {view === 'Leads' && (
                  <LeadFilter
                    label="Sort"
                    accessibleLabel="Sort leads"
                    icon={ListOrdered}
                    value={sort}
                    options={[
                      { value: 'newest', label: 'Newest first' },
                      { value: 'oldest', label: 'Oldest first' },
                      { value: 'name', label: 'Name' },
                    ]}
                    onChange={(value) => {
                      setSort(value)
                      setPage(1)
                    }}
                  />
                )}
              </div>
              {batch && view === 'Leads' && (
                <div className="toolbar">
                  <strong>Leads from this notification batch</strong>
                  <button className="button" onClick={() => go('Leads')}>
                    Show all leads
                  </button>
                </div>
              )}
              {!!leadQuery.data?.progress?.locked && (
                <div className="toolbar" role="status">
                  <span>
                    Please update previous lead statuses to view new leads.{' '}
                    {leadQuery.data.progress.pending} pending · {leadQuery.data.progress.locked} locked
                  </span>
                  <button
                    className="button"
                    type="button"
                    onClick={() => {
                      setPendingBatch(!pendingBatch)
                      setPage(1)
                      if (!pendingBatch) {
                        setSearch('')
                        setQuery('')
                        setStatus('')
                        setSource('')
                        setAgent('')
                        setSelectedSheet('')
                        if (batch) go('Leads')
                      }
                    }}
                  >
                    {pendingBatch ? 'Show all leads' : 'Show pending batch'}
                  </button>
                </div>
              )}
              {pendingBatch && !leadQuery.data?.progress?.locked && !!leadQuery.data && (
                <button className="button" type="button" onClick={() => setPendingBatch(false)}>
                  Show all leads
                </button>
              )}
              {leadQuery.isError ? (
                <ErrorLine
                  message={leadQuery.error.message}
                  retry={() => void leadQuery.refetch()}
                />
              ) : !demo && leadQuery.isPending ? (
                <Empty loading>Loading leads…</Empty>
              ) : view === 'Pipeline' ? (
                <>
                  <Pipeline
                    rows={leads}
                    open={open}
                    move={
                      canEdit
                        ? (id, status) =>
                            run(() =>
                              change('/leads/' + id + '/status', 'PATCH', { status }, 'Lead moved'),
                            )
                        : undefined
                    }
                  />
                  {total > leads.length && (
                    <p>
                      Showing {leads.length} of {total} leads. Use filters to narrow the board.
                    </p>
                  )}
                </>
              ) : (
                <section className="surface lead-list-surface">
                  {canManage && selection.length > 0 && (
                    <header>
                      <span>{selection.length} selected</span>
                      <button className="button" onClick={() => setDialog('bulk-assign')}>
                        Assign selected
                      </button>
                    </header>
                  )}
                  <LeadTable
                    rows={leads}
                    dateOnly={workspace?.role === 'client'}
                    onOpen={open}
                    onFollowUp={
                      canEdit
                        ? (id) => {
                            setSelectedLead(id)
                            setDialog('schedule')
                          }
                        : undefined
                    }
                    onEdit={
                      canEdit
                        ? (id) => {
                            open(id)
                            setDialog('edit')
                          }
                        : undefined
                    }
                    selection={canManage ? selection : undefined}
                    onSelect={(id) =>
                      setSelection((current) =>
                        current.includes(id)
                          ? current.filter((item) => item !== id)
                          : [...current, id],
                      )
                    }
                    assignees={Object.fromEntries(
                      members.map((member) => [member.userId, member.user?.name || member.role]),
                    )}
                  />
                  <div className="pagination">
                    <span>
                      {total} {total === 1 ? 'lead' : 'leads'}
                    </span>
                    <div>
                      <button
                        className="button"
                        disabled={page <= 1}
                        onClick={() => setPage(page - 1)}
                      >
                        Previous
                      </button>
                      <button
                        className="button"
                        disabled={page * 25 >= total}
                        onClick={() => setPage(page + 1)}
                      >
                        Next
                      </button>
                    </div>
                  </div>
                </section>
              )}
            </>
          )}
          {view === 'Follow-ups' && (
            <>
              <div className="page-title">
                <div>
                  <h1>Follow-ups</h1>
                  <p>Keep your next actions in one place.</p>
                </div>
              </div>
              <div className="toolbar filters">
                {['Today', 'Upcoming', 'Overdue', 'Completed'].map((tab) => (
                  <button
                    key={tab}
                    className={'button ' + (taskTab === tab ? 'primary' : '')}
                    onClick={() => setTaskTab(tab)}
                  >
                    {tab}
                  </button>
                ))}
              </div>
              <section className="surface">
                <ul className="row-list">
                  {followups
                    .filter((task) =>
                      taskTab === 'Completed'
                        ? task.status === 'completed'
                        : taskTab === 'Overdue'
                          ? task.status === 'overdue'
                          : taskTab === 'Today'
                            ? (task.status === 'pending' || task.status === 'overdue') &&
                              new Date(task.dueAt).toDateString() === new Date().toDateString()
                            : task.status === 'pending',
                    )
                    .map((task) => (
                      <li key={task._id}>
                        <div>
                          <button className="text-button" onClick={() => open(task.leadId)}>
                            {task.description}
                          </button>
                          <small>
                            {new Date(task.dueAt).toLocaleString()} · {task.priority}
                          </small>
                        </div>
                        {canEdit && task.status !== 'completed' && (
                          <button
                            className="button"
                            onClick={() =>
                              run(() =>
                                change(
                                  '/followups/' + task._id,
                                  'PATCH',
                                  { status: 'completed' },
                                  'Follow-up completed',
                                ),
                              )
                            }
                          >
                            Complete
                          </button>
                        )}
                      </li>
                    ))}
                </ul>
              </section>
            </>
          )}
          {view === 'Admin panel' && adminPanel && scope && (
            <div className="admin-panel-layout" data-admin-tab={adminTab}>
              <div className="page-title admin-page-title">
                <div>
                  <h1>Admin panel</h1>
                  <p>Manage campaign sheets and client access for {workspace?.name}.</p>
                </div>
                <Settings className="mobile-admin-art mobile-admin-only" aria-hidden="true" />
                <button
                  className="button desktop-workspace-button"
                  onClick={() => setDialog('workspaces')}
                >
                  <Settings size={15} /> Workspaces
                </button>
              </div>
              <nav className="mobile-admin-tabs mobile-admin-only" aria-label="Admin sections">
                {adminTabs.map(([label, Icon]) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={adminTab === label}
                    onClick={() => setAdminTab(label)}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))}
              </nav>
              <section className="surface panel mobile-admin-workspaces mobile-admin-only">
                <header>
                  <div>
                    <h2>Workspaces</h2>
                    <p>Switch between workspaces you can access.</p>
                  </div>
                  <Button
                    size="compact"
                    className="button primary"
                    onClick={() => setDialog('workspaces')}
                  >
                    <Plus size={16} /> Create workspace
                  </Button>
                </header>
                <ul className="row-list">
                  {account.data?.rows.map((item) => (
                    <li key={item._id}>
                      <button
                        type="button"
                        className="admin-workspace-row"
                        aria-current={item._id === scope ? 'true' : undefined}
                        onClick={() => switchWorkspace(item)}
                      >
                        <Avatar name={item.name} />
                        <span className="admin-workspace-name">
                          <strong>{item.name}</strong>
                          <small>{item.role}</small>
                        </span>
                        {item._id === scope ? (
                          <span className="admin-mobile-status">
                            <CircleCheck size={13} /> Current
                          </span>
                        ) : (
                          <ChevronRight size={16} aria-hidden="true" />
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
                <button
                  className="text-button admin-manage-workspaces"
                  onClick={() => setDialog('workspaces')}
                >
                  Manage workspaces
                </button>
              </section>
              {supportCount > 0 && (
                <section className="surface campaign-toolbar">
                  <div className="toolbar">
                    <MessageCircle size={17} />
                    <strong>
                      {supportCount === 1
                        ? '1 client conversation needs a reply'
                        : supportCount + ' client conversations need a reply'}
                    </strong>
                  </div>
                  <button type="button" className="button" onClick={() => go('Support')}>
                    <MessageCircle size={15} /> Open support
                  </button>
                </section>
              )}
              <div className="admin-campaigns">
                {!demo && !preview && (
                  <div className="toolbar lead-source-tabs" role="group" aria-label="Lead sources">
                    {(['Google Sheets', 'Meta Lead Ads'] as const).map((source) => (
                      <button
                        key={source}
                        type="button"
                        className={'button' + (leadSourceTab === source ? ' primary' : '')}
                        aria-pressed={leadSourceTab === source}
                        onClick={() => setLeadSourceTab(source)}
                      >
                        <Source name={source} />
                      </button>
                    ))}
                  </div>
                )}
                {leadSourceTab === 'Meta Lead Ads' && !demo && !preview ? (
                  <MetaLeadAds
                    key={scope}
                    scope={scope}
                    campaigns={campaignSheets}
                    manager
                    crmAdmin={crmAdmin}
                  />
                ) : (
                  <GoogleSheets key={scope} scope={scope} refresh={state.refreshWorkspace} />
                )}
              </div>
              <section className="surface panel admin-client-panel">
                <div className="page-title">
                  <h2>
                    <span className="admin-client-access-title">Client access</span>
                    <span className="admin-client-list-title mobile-admin-only">Clients</span>
                  </h2>
                  <div className="toolbar">
                    <button
                      className="button admin-access-action"
                      onClick={() => {
                        setClientCampaignIds([])
                        setClientTabs({})
                        setDialog('grant-client')
                      }}
                    >
                      <KeyRound size={15} /> Grant access
                    </button>
                    <Button
                      size="compact"
                      className="button primary admin-client-action"
                      onClick={() => {
                        setClientCampaignIds([])
                        setClientTabs({})
                        setDialog('create-client')
                      }}
                    >
                      <UserPlus size={15} /> New client
                    </Button>
                  </div>
                </div>
                <p className="admin-client-access-title">
                  Choose the campaigns each client can see in this workspace.
                </p>
                <p className="admin-client-list-title mobile-admin-only">
                  Manage client profiles and open their dashboards.
                </p>
                {!members.some(
                  (member) => member.role === 'client' && !member.clientTeamOwnerId,
                ) && <p className="mobile-admin-only">No clients in this workspace yet.</p>}
                <ul className="row-list">
                  {members
                    .filter((member) => member.role === 'client' && !member.clientTeamOwnerId)
                    .map((member) => (
                      <li key={member._id}>
                        <div className="customer">
                          <Avatar name={member.user?.name || member.role} />
                          <div>
                            {member.user?.name || member.role}
                            <small>{member.user?.email}</small>
                            {clientProgress.data?.[member._id] && (
                              <small>
                                Pending: {clientProgress.data[member._id].pending} · Updated:{' '}
                                {clientProgress.data[member._id].updated} · Locked:{' '}
                                {clientProgress.data[member._id].locked}
                              </small>
                            )}
                          </div>
                        </div>
                        <div className="toolbar">
                          <small className="admin-client-campaign-count">
                            {member.campaignSheetIds
                              ? member.campaignSheetIds.length + ' selected'
                              : 'All campaigns'}
                          </small>
                          <Link
                            className="button admin-client-action"
                            href={clientPreviewLink(scope, member._id)}
                            target="_blank"
                            rel="noopener"
                            aria-label={'Open dashboard for ' + (member.user?.name || 'client')}
                          >
                            <ExternalLink size={15} /> Open
                          </Link>
                          <button
                            className="button admin-client-action"
                            aria-label={'Edit details for ' + (member.user?.name || 'client')}
                            onClick={() => {
                              setEditingClient(member)
                              setDialog('edit-client-profile')
                            }}
                          >
                            <Pencil size={15} /> Edit details
                          </button>
                          <button
                            className="button admin-access-action"
                            onClick={() => {
                              setEditingClient(member)
                              setClientCampaignIds(member.campaignSheetIds ?? null)
                              setClientTabs(
                                Object.fromEntries(
                                  (member.campaignTabs ?? []).map((rule) => [
                                    rule.campaignSheetId,
                                    rule.tabIds,
                                  ]),
                                ),
                              )
                              setDialog('edit-client-access')
                            }}
                          >
                            <SlidersHorizontal size={15} /> Campaigns
                          </button>
                          <button
                            className="button admin-access-action"
                            aria-label="Remove workspace access"
                            onClick={() => {
                              if (confirm('Remove this client from this workspace?'))
                                run(() =>
                                  change(
                                    '/team/' + member._id,
                                    'DELETE',
                                    {},
                                    'Workspace access removed',
                                  ),
                                )
                            }}
                          >
                            <UserMinus size={15} /> Revoke
                          </button>
                          <button
                            className="button danger admin-client-action"
                            aria-label="Delete client account"
                            onClick={() => {
                              if (
                                confirm(
                                  'Permanently delete this client account and its access in every workspace?',
                                )
                              )
                                run(() =>
                                  change(
                                    '/team/clients/' + member._id + '/account',
                                    'DELETE',
                                    {},
                                    'Client account deleted',
                                  ),
                                )
                            }}
                          >
                            <Trash2 size={15} /> Delete
                          </button>
                        </div>
                      </li>
                    ))}
                </ul>
              </section>
            </div>
          )}
          {view === 'Team' && canUseTeam && (
            <>
              <div className="page-title">
                <div>
                  <h1>Team</h1>
                  <p>
                    Team members share the dashboard and campaign access. New leads rotate among
                    eligible team members.
                  </p>
                </div>
                {canCreateTeamMember && (
                  <Button
                    size="compact"
                    className="button primary"
                    onClick={() => setDialog('team-member')}
                  >
                    <UserPlus size={16} /> Add team member
                  </Button>
                )}
              </div>
              <section className="surface">
                {team.isError ? (
                  <ErrorLine message={team.error.message} retry={() => void team.refetch()} />
                ) : team.isPending ? (
                  <Empty loading>Loading team…</Empty>
                ) : (
                  <ul className="row-list">
                    {members.map((member) => (
                      <li key={member._id}>
                        <div className="customer">
                          <Avatar name={member.user?.name || 'Team member'} />
                          <div>
                            <strong>{member.user?.name || 'Team member'}</strong>
                            <small>{member.user?.email}</small>
                          </div>
                        </div>
                        <div className="toolbar">
                          <span>{member.clientTeamOwnerId ? 'Team member' : 'Team owner'}</span>
                          {canCreateTeamMember && member.clientTeamOwnerId && (
                            <label className="toolbar">
                              <input
                                type="checkbox"
                                aria-label={'Lead emails for ' + (member.user?.name || 'teammate')}
                                checked={
                                  teamEmailSaving?.id === member._id
                                    ? teamEmailSaving.enabled
                                    : member.leadEmailEnabled === true
                                }
                                disabled={Boolean(teamEmailSaving)}
                                onChange={(event) => {
                                  const leadEmailEnabled = event.target.checked
                                  setTeamEmailSaving({ id: member._id, enabled: leadEmailEnabled })
                                  run(async () => {
                                    try {
                                      await change(
                                        '/team/members/' + member._id + '/notifications',
                                        'PATCH',
                                        { leadEmailEnabled },
                                        leadEmailEnabled
                                          ? 'Team emails enabled'
                                          : 'Team emails disabled',
                                      )
                                    } finally {
                                      setTeamEmailSaving(undefined)
                                    }
                                  })
                                }}
                              />
                              Lead emails
                            </label>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
          {view === 'Support' && canUseSupport && scope && (
            <Support
              key={scope}
              scope={scope}
              admin={adminPanel}
              threads={supportThreads}
              refresh={state.refreshWorkspace}
            />
          )}
          {view === 'Settings' &&
            !demo &&
            !preview &&
            scope &&
            canUseTeam &&
            !workspace?.teamMember && (
              <MetaLeadAds key={scope} scope={scope} campaigns={campaignSheets} manager={false} />
            )}
          {view === 'Settings' && (
            <>
              <div className="page-title">
                <div>
                  <h1>Settings</h1>
                  <p>Workspace profile and timezone.</p>
                </div>
              </div>
              <section className="surface panel">
                {demo ? (
                  <Empty>Workspace settings are available in a live account.</Empty>
                ) : canManage ? (
                  <ActionForm onSave={(input) => change('/workspaces/' + scope, 'PATCH', input)}>
                    <label>
                      Workspace name
                      <input name="name" required defaultValue={workspace?.name} />
                    </label>
                    <label>
                      Timezone
                      <input name="timezone" required defaultValue={workspace?.timezone} />
                    </label>
                  </ActionForm>
                ) : (
                  <p>
                    {workspace?.name} · {workspace?.timezone}
                  </p>
                )}
              </section>
              {canUseTeam && (
                <section className="surface panel">
                  <h2>Lead email notifications</h2>
                  {workspace?.teamMember ? (
                    notificationSettings.isError ? (
                      <ErrorLine
                        message={notificationSettings.error.message}
                        retry={() => void notificationSettings.refetch()}
                      />
                    ) : notificationSettings.isSuccess ? (
                      <p>
                        {notificationSettings.data.leadEmailEnabled
                          ? 'You receive summaries for new leads assigned to you.'
                          : 'Your team owner can enable emails for new leads assigned to you.'}
                      </p>
                    ) : (
                      <Empty loading>Loading email preferences…</Empty>
                    )
                  ) : (
                    <>
                      <p>
                        You automatically receive an email summary when new leads sync in the sheets
                        and tabs you can access.
                      </p>
                      <button className="button" onClick={() => go('Team')}>
                        Manage team emails
                      </button>
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </main>
        {mobileTabs()}
      </div>
      {dialog === 'team-member' && canCreateTeamMember && (
        <Dialog title="Create team account" onClose={close}>
          <ActionForm
            label="Create account"
            onSave={async (input) => {
              await change(
                '/team/members',
                'POST',
                { ...input, leadEmailEnabled: input.leadEmailEnabled === 'on' },
                'Team account created',
              )
              close()
            }}
          >
            <label>
              Name
              <input name="name" required maxLength={160} />
            </label>
            <label>
              Email
              <input name="email" type="email" required autoComplete="off" />
            </label>
            <PasswordField
              label="Password"
              name="password"
              required
              minLength={12}
              maxLength={128}
              autoComplete="new-password"
            />
            <label className="notification-option">
              <input type="checkbox" name="leadEmailEnabled" />
              Email this teammate their newly assigned leads
            </label>
            <p>Share the sign-in email and password privately with your teammate.</p>
          </ActionForm>
        </Dialog>
      )}
      {dialog === 'add' && (
        <Dialog title="Add lead" onClose={close}>
          <ActionForm
            label="Create lead"
            onSave={async (input) => {
              await change('/leads', 'POST', saveLead(input), 'Lead created')
              close()
            }}
          >
            <LeadFields />
          </ActionForm>
        </Dialog>
      )}
      {dialog === 'details' && (
        <Dialog
          title={row?.name || 'Lead details'}
          onClose={closeLeadDetails}
          mobilePageTitle="Lead details"
          className="lead-details-dialog"
        >
          {details && row ? (
            <>
              <div className="lead-profile">
                <div className="lead-summary">
                  <Avatar name={row.name} />
                  <div>
                    <strong className="lead-profile-name">{row.name}</strong>
                    {row.company && <small className="lead-profile-company">{row.company}</small>}
                    <small>
                      {[row.phone, row.email].filter(Boolean).join(' · ') ||
                        'No contact information'}
                    </small>
                  </div>
                  <Status value={row.status} />
                </div>
                {canEdit && (
                  <div className="toolbar lead-profile-actions">
                    <ContactLinks phone={row.phone} whatsapp={leadWhatsApp} email={row.email} />
                    <button className="button" onClick={() => setDialog('edit')}>
                      <Pencil className="lead-profile-action-icon" size={16} aria-hidden="true" />{' '}
                      Edit lead
                    </button>
                    <button
                      className="button lead-profile-schedule"
                      onClick={() => setDialog('schedule')}
                    >
                      <CalendarPlus
                        className="lead-profile-action-icon"
                        size={17}
                        aria-hidden="true"
                      />{' '}
                      Schedule follow-up
                    </button>
                  </div>
                )}
              </div>
              <div className="detail-block">
                <h3>
                  <FileText aria-hidden="true" /> Lead information
                </h3>
                <dl className="lead-info-summary">
                  <div>
                    <dt>Lead received</dt>
                    <dd>
                      <LeadTimestamp lead={row} dateOnly />
                    </dd>
                  </div>
                  <div>
                    <dt>Source</dt>
                    <dd>
                      <Source name={leadSource || row.source} />
                    </dd>
                  </div>
                  {(row.campaignSheetName || row.campaign) && (
                    <div>
                      <dt>Campaign</dt>
                      <dd>{row.campaignSheetName || row.campaign}</dd>
                    </div>
                  )}
                </dl>
                {!!row.sheetFields?.length && (
                  <details className="lead-sheet-details">
                    <summary>
                      <Sheet size={16} aria-hidden="true" />{' '}
                      {workspace?.role === 'client'
                        ? 'Form answers'
                        : ['Facebook', 'Instagram'].includes(row.source)
                          ? 'Meta source details'
                          : 'Imported fields'}{' '}
                      <span>{row.sheetFields.length}</span>
                    </summary>
                    <dl className="lead-sheet-fields">
                      {row.sheetFields.map(({ label, value }, index) => (
                        <div key={index}>
                          <dt>{workspace?.role === 'client' ? label.replaceAll('_', ' ') : label}</dt>
                          <dd>{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </details>
                )}
                {!!row.tags?.length && (
                  <div className="toolbar">
                    {row.tags.map((tag) => (
                      <Status key={tag} value={tag} />
                    ))}
                  </div>
                )}
                {row.answers &&
                  Object.entries(row.answers).map(([name, value]) => (
                    <p key={name}>
                      <strong>{name.replaceAll('_', ' ')}</strong>{' '}
                      {Array.isArray(value) ? value.join(', ') : String(value)}
                    </p>
                  ))}
                {canManage && (
                  <label className="assign">
                    Assign to
                    <select
                      value={row.assignedTo || ''}
                      onChange={(e) => {
                        const userId = e.target.value
                        if (userId)
                          run(() =>
                            change(
                              '/leads/' + row._id + '/assign',
                              'POST',
                              { userId },
                              'Lead assigned',
                            ),
                          )
                      }}
                    >
                      <option value="" disabled>
                        Choose teammate
                      </option>
                      {members.map((m) => (
                        <option value={m.userId} key={m._id}>
                          {m.user?.name || m.role}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="detail-block">
                <h3>
                  <StickyNote aria-hidden="true" /> Notes
                </h3>
                {canEdit && (
                  <ActionForm
                    label="Add note"
                    className="inline-form"
                    onSave={(input) =>
                      change('/leads/' + row._id + '/notes', 'POST', input, 'Note added')
                    }
                  >
                    <input aria-label="New note" name="text" required placeholder="Add a note…" />
                  </ActionForm>
                )}
                {details.notes.map((note) => (
                  <p key={note._id}>{note.text}</p>
                ))}
              </div>
              <div className="detail-block">
                <h3>
                  <CalendarDays aria-hidden="true" /> Follow-ups
                </h3>
                {details.followUps.length ? (
                  details.followUps.map((task) => (
                    <div className="detail-task" key={task._id}>
                      <p>
                        {shortDate(task.dueAt)} · {task.description} · {task.status}
                      </p>
                      {canEdit && ['pending', 'overdue'].includes(task.status) && (
                        <div className="toolbar">
                          <button
                            className="button"
                            onClick={() => {
                              setRescheduling(task)
                              setDialog('reschedule')
                            }}
                          >
                            Reschedule
                          </button>
                          <button
                            className="button"
                            onClick={() =>
                              run(() =>
                                change(
                                  '/followups/' + task._id,
                                  'PATCH',
                                  { status: 'completed' },
                                  'Follow-up completed',
                                ),
                              )
                            }
                          >
                            Complete
                          </button>
                        </div>
                      )}
                    </div>
                  ))
                ) : (
                  <p>No follow-ups scheduled.</p>
                )}
              </div>
              <div className="detail-block">
                <h3>
                  <Clock3 aria-hidden="true" /> Timeline
                </h3>
                {details.activities.length ? (
                  details.activities.map((item) => (
                    <p key={item._id}>
                      {shortDate(item.createdAt)} · {item.detail}
                    </p>
                  ))
                ) : (
                  <p>No activity logged.</p>
                )}
              </div>
              {canManage && (
                <button className="button danger" onClick={() => archiveLead(row._id)}>
                  Archive lead
                </button>
              )}
            </>
          ) : (
            <Empty loading={!detailsQuery.isError}>
              {detailsQuery.isError ? detailsQuery.error.message : 'Loading lead details…'}
            </Empty>
          )}
        </Dialog>
      )}
      {dialog === 'edit' && (
        <Dialog title="Edit lead" onClose={() => setDialog('details')}>
          {row ? (
            <ActionForm
              onSave={async (input) => {
                const lead = saveLead(input)
                const { phone, ...details } = lead
                await change('/leads/' + row._id, 'PATCH', {
                  ...details,
                  ...(input.phone !== (row.phone || '') && { phone }),
                  ...(input.sheetFeedbackConsent &&
                    input.sheetFeedbackConsent !== (row.sheetFeedbackConsent || 'unknown') && {
                    sheetFeedbackConsent: input.sheetFeedbackConsent,
                  }),
                })
                setDialog('details')
              }}
            >
              <LeadFields row={row} />
              {row.source === 'Google Sheets' && (
                <label>
                  Meta feedback consent
                  <select
                    name="sheetFeedbackConsent"
                    defaultValue={
                      row.consent === 'opted_out' ? 'opted_out' : row.sheetFeedbackConsent || 'unknown'
                    }
                    disabled={row.consent === 'opted_out'}
                  >
                    <option value="unknown">
                      {detailsQuery.data?.campaignFeedbackAuthorized ? 'Granted by campaign' : 'Unknown'}
                    </option>
                    <option value="granted">Granted</option>
                    <option value="opted_out">Opted out</option>
                  </select>
                </label>
              )}
            </ActionForm>
          ) : detailsQuery.isError ? (
            <ErrorLine
              message={detailsQuery.error.message}
              retry={() => void detailsQuery.refetch()}
            />
          ) : (
            <Empty loading>Loading lead…</Empty>
          )}
        </Dialog>
      )}
      {dialog === 'schedule' && (
        <Dialog title="Schedule follow-up" onClose={() => setDialog('details')}>
          {row ? (
            <ActionForm
              label="Schedule"
              onSave={async (input) => {
                await change('/followups', 'POST', saveTask(input, row._id), 'Follow-up scheduled')
                setDialog('details')
              }}
            >
              <FollowUpFields />
            </ActionForm>
          ) : detailsQuery.isError ? (
            <ErrorLine
              message={detailsQuery.error.message}
              retry={() => void detailsQuery.refetch()}
            />
          ) : (
            <Empty loading>Loading lead…</Empty>
          )}
        </Dialog>
      )}
      {dialog === 'reschedule' && rescheduling && (
        <Dialog title="Reschedule follow-up" onClose={() => setDialog('details')}>
          <ActionForm
            label="Reschedule"
            onSave={async (input) => {
              await change(
                '/followups/' + rescheduling._id,
                'PATCH',
                { dueAt: new Date(input.dueAt).toISOString(), status: 'pending' },
                'Follow-up rescheduled',
              )
              setDialog('details')
            }}
          >
            <p>{rescheduling.description}</p>
            <label>
              New due date and time
              <input name="dueAt" type="datetime-local" required />
            </label>
          </ActionForm>
        </Dialog>
      )}
      {dialog === 'workspaces' && (
        <Dialog title="Workspaces" onClose={close} className="workspace-picker-dialog">
          {demo ? (
            <Empty>You are exploring the Orchard Studio demo.</Empty>
          ) : (
            <>
              <ul className="row-list">
                {account.data?.rows.map((item) => (
                  <li key={item._id}>
                    <button className="text-button" onClick={() => switchWorkspace(item)}>
                      {item.name}
                    </button>
                    <div className="toolbar">
                      <span>{item.role}</span>
                      {item._id === scope && (
                        <span className="mobile-admin-only admin-mobile-status">Current</span>
                      )}
                      {crmAdmin && item.role === 'owner' && (
                        <button
                          className="button danger"
                          onClick={() => {
                            if (
                              confirm(
                                'Delete "' +
                                  item.name +
                                  '"? Its campaigns will stop syncing and members will lose access.',
                              )
                            )
                              run(async () => {
                                await state.deleteWorkspace(item._id)
                                setSelectedSheet('')
                                close()
                                setToast('Workspace deleted')
                              })
                          }}
                        >
                          Delete workspace
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {crmAdmin && (
                <ActionForm
                  label="Create workspace"
                  onSave={async (input) => {
                    await state.createWorkspace(input.name)
                    setSelectedSheet('')
                    go('Admin panel')
                    setToast('Workspace created')
                  }}
                >
                  <label>
                    New workspace name
                    <input name="name" required />
                  </label>
                </ActionForm>
              )}
            </>
          )}
        </Dialog>
      )}
      {adminPanel && dialog === 'edit-client-profile' && editingClient && (
        <Dialog title="Edit client details" onClose={close}>
          {clientProfile.isError ? (
            <ErrorLine
              message={clientProfile.error.message}
              retry={() => void clientProfile.refetch()}
            />
          ) : clientProfile.data ? (
            <ActionForm
              label="Save client details"
              icon={<Save size={15} />}
              onSave={async (input) => {
                await change(
                  clientProfilePath,
                  'PATCH',
                  clientProfileInput(input),
                  'Client details updated',
                )
                close()
              }}
            >
              <ClientProfileFields profile={clientProfile.data} />
            </ActionForm>
          ) : (
            <Empty loading>Loading client details…</Empty>
          )}
        </Dialog>
      )}
      {adminPanel && ['create-client', 'grant-client', 'edit-client-access'].includes(dialog) && (
        <Dialog
          title={
            dialog === 'edit-client-access'
              ? 'Edit campaign access'
              : dialog === 'create-client'
                ? 'Create client account'
                : 'Grant workspace access'
          }
          onClose={close}
        >
          <p>
            {workspace?.name}
            {dialog === 'edit-client-access' &&
              editingClient?.user &&
              ' · ' + editingClient.user.name}
          </p>
          <ActionForm
            label={
              dialog === 'edit-client-access'
                ? 'Save'
                : dialog === 'create-client'
                  ? 'Create'
                  : 'Grant'
            }
            icon={
              dialog === 'edit-client-access' ? (
                <Save size={15} />
              ) : dialog === 'create-client' ? (
                <UserPlus size={15} />
              ) : (
                <KeyRound size={15} />
              )
            }
            onSave={async (input) => {
              const campaignTabs = Object.entries(clientTabs)
                .filter(([id]) => clientCampaignIds?.includes(id))
                .map(([campaignSheetId, tabIds]) => ({ campaignSheetId, tabIds }))
              if (dialog === 'edit-client-access' && editingClient) {
                await change(
                  '/team/clients/' + editingClient._id,
                  'PATCH',
                  { campaignSheetIds: clientCampaignIds, campaignTabs },
                  'Campaign access updated',
                )
                close()
                return
              }
              await change(
                '/team/clients',
                'POST',
                {
                  ...(dialog === 'create-client'
                    ? clientProfileInput(input)
                    : { email: input.email }),
                  action: dialog === 'create-client' ? 'create' : 'grant',
                  campaignSheetIds: clientCampaignIds,
                  campaignTabs,
                },
                'Client access saved',
              )
              close()
            }}
          >
            {dialog === 'create-client' && <ClientProfileFields />}
            {dialog === 'grant-client' && (
              <label>
                Primary login email
                <input name="email" type="email" required />
              </label>
            )}
            <fieldset className="campaign-access">
              <legend>Campaign access</legend>
              <label>
                <input
                  type="checkbox"
                  checked={clientCampaignIds === null}
                  onChange={(event) => {
                    setClientCampaignIds(event.target.checked ? null : [])
                    setClientTabs({})
                  }}
                />
                All campaigns, including future sheets
              </label>
              {clientCampaignIds !== null && (
                <>
                  {campaignSheets.length ? (
                    campaignSheets.map((sheet) => (
                      <div className="campaign-tab-access" key={sheet._id}>
                        <label>
                          <input
                            type="checkbox"
                            checked={clientCampaignIds.includes(sheet._id)}
                            onChange={(event) => {
                              const checked = event.target.checked
                              setClientCampaignIds((ids) =>
                                checked
                                  ? [...(ids ?? []), sheet._id]
                                  : (ids ?? []).filter((id) => id !== sheet._id),
                              )
                            }}
                          />
                          {sheet.campaignName || sheet.tabName}
                        </label>
                        {clientCampaignIds.includes(sheet._id) && !!sheet.tabs?.length && (
                          <div className="campaign-tab-options">
                            <label>
                              <input
                                type="checkbox"
                                checked={clientTabs[sheet._id] === undefined}
                                onChange={(event) => {
                                  const all = event.target.checked
                                  setClientTabs((current) => {
                                    const next = { ...current }
                                    if (all) delete next[sheet._id]
                                    else
                                      next[sheet._id] = (sheet.tabs ?? []).map((tab) => tab.sheetId)
                                    return next
                                  })
                                }}
                              />
                              All tabs, including future tabs
                            </label>
                            {clientTabs[sheet._id] !== undefined &&
                              sheet.tabs.map((tab) => (
                                <label key={tab.sheetId}>
                                  <input
                                    type="checkbox"
                                    checked={clientTabs[sheet._id].includes(tab.sheetId)}
                                    onChange={(event) => {
                                      const checked = event.target.checked
                                      setClientTabs((current) => ({
                                        ...current,
                                        [sheet._id]: checked
                                          ? [...current[sheet._id], tab.sheetId]
                                          : current[sheet._id].filter((id) => id !== tab.sheetId),
                                      }))
                                    }}
                                  />
                                  {tab.title}
                                </label>
                              ))}
                          </div>
                        )}
                      </div>
                    ))
                  ) : (
                    <p>Connect campaign sheets to assign them individually.</p>
                  )}
                  <small>
                    {clientCampaignIds.length} of {campaignSheets.length} selected
                  </small>
                </>
              )}
            </fieldset>
            {scope && editingClient && dialog === 'edit-client-access' && (
              <a
                className="button"
                target="_blank"
                rel="noreferrer"
                href={clientPreviewLink(scope, editingClient._id)}
              >
                Preview as client
              </a>
            )}
          </ActionForm>
        </Dialog>
      )}
      {dialog === 'bulk-assign' && (
        <Dialog title="Assign selected leads" onClose={close}>
          <ActionForm
            label="Assign leads"
            onSave={async (input) => {
              await change(
                '/leads/bulk-assign',
                'POST',
                { ids: selection, userId: input.userId },
                'Leads assigned',
              )
              setSelection([])
              close()
            }}
          >
            <label>
              Assign {selection.length} leads to
              <select name="userId" required defaultValue="">
                <option value="" disabled>
                  Choose teammate
                </option>
                {members.map((member) => (
                  <option value={member.userId} key={member._id}>
                    {member.user?.name || member.role}
                  </option>
                ))}
              </select>
            </label>
          </ActionForm>
        </Dialog>
      )}
      {dialog === 'notifications' && (
        <NotificationInbox
          data={notifications.data}
          filters={notificationFilters}
          loading={!demo && (notifications.isPending || notifications.isPlaceholderData)}
          error={notifications.error?.message}
          busy={notificationBusy}
          readOnly={Boolean(preview || demo)}
          close={close}
          retry={() => void notifications.refetch()}
          changeFilters={setNotificationFilters}
          open={(alert) => run(() => openNotification(alert))}
          mark={(alert) =>
            run(() => updateNotifications('/' + alert._id, 'PATCH', { read: !alert.read }))
          }
          markAll={() => run(() => updateNotifications('/read-all', 'PATCH'))}
          remove={async (ids) => {
            try {
              await updateNotifications('', 'DELETE', { ids })
            } catch (error) {
              setToast((error as Error).message)
              throw error
            }
          }}
          mobileNavigation={mobileTabs(true)}
          soundEnabled={soundEnabled}
          toggleSound={demo || preview ? undefined : () => void toggleNotificationSound()}
          emailSettings={
            canUseTeam ? () => go(canCreateTeamMember ? 'Team' : 'Settings') : undefined
          }
        />
      )}
      {dialog === 'notification-detail' && focusedAlert && (
        <Dialog title="Notification" onClose={() => setDialog('notifications')}>
          <p>{focusedAlert.text}</p>
          <time dateTime={focusedAlert.createdAt}>
            {formatNotificationDate(focusedAlert.createdAt)}
          </time>
        </Dialog>
      )}
      {dialog === 'help' && (
        <Dialog title="Help" onClose={close}>
          <p>Open Leads to manage contacts and schedule follow-ups.</p>
          {canUseSupport && (
            <button className="button" onClick={() => go('Support')}>
              <MessageCircle size={15} /> Support
            </button>
          )}
          {adminPanel && (
            <button className="button" onClick={() => go('Admin panel')}>
              Open admin panel <ChevronDown size={14} />
            </button>
          )}
        </Dialog>
      )}
      {latestMetaLeadBadge > 0 && !toast && (
        <div className="toast" role="status">
          New Meta lead received
        </div>
      )}
      {toast && !success && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {success && (
        <div
          className="toast flex max-w-[calc(100vw-2.5rem)] items-center gap-2 !border !border-emerald-200 !bg-emerald-50 !text-emerald-900"
          role="status"
        >
          <CircleCheck size={18} className="shrink-0" /> {success}
        </div>
      )}
    </div>
  )
}
function ErrorLine({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="error-line" role="alert">
      {message}
      <button className="button" onClick={retry}>
        Retry
      </button>
    </div>
  )
}
