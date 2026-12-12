'use client'

import { Fragment, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  Bell,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Filter,
  Layers3,
  Mail,
  MoreVertical,
  Maximize,
  Minimize,
  Search,
  Trash2,
  UserPlus,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { Dialog, Empty } from './crm-forms'

const categories = [
  { id: 'all', label: 'All', icon: Bell },
  { id: 'new-leads', label: 'New leads', icon: UserPlus },
  { id: 'follow-ups', label: 'Follow-ups', icon: CalendarDays },
  { id: 'other', label: 'Updates', icon: Layers3 },
] as const
type Category = (typeof categories)[number]['id']
type Status = 'all' | 'unread' | 'read'
export type AlertItem = {
  _id: string
  text: string
  read: boolean
  leadId?: string
  batchId?: string
  eventKey?: string
  createdAt: string
}
export type NotificationPage = {
  rows: AlertItem[]
  unread: number
  total: number
  page: number
  limit: number
  counts: Record<Category | 'read', number>
}
export type NotificationFilters = {
  page: number
  category: Category
  status: Status
  search: string
}
export const initialNotificationFilters: NotificationFilters = {
  page: 1,
  category: 'all',
  status: 'all',
  search: '',
}

const dateFormat = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'medium',
  timeZone: 'Asia/Kolkata',
})
export function formatNotificationDate(date: string) {
  return dateFormat.format(new Date(date)) + ' IST'
}

const inboxDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', dateStyle: 'short' })
const relativeTime = new Intl.RelativeTimeFormat('en', { numeric: 'always', style: 'short' })

function compactTime(date: string, now: number) {
  const minutes = Math.floor((now - Date.parse(date)) / 60000)
  if (minutes < 0) return formatNotificationDate(date)
  if (minutes === 0) return 'Just now'
  if (minutes < 60) return relativeTime.format(-minutes, 'minute')
  if (minutes < 1440) return relativeTime.format(-Math.floor(minutes / 60), 'hour')
  return relativeTime.format(-Math.floor(minutes / 1440), 'day')
}

export function NotificationInbox({
  data,
  filters,
  loading,
  error,
  busy,
  readOnly,
  close,
  retry,
  changeFilters,
  open,
  mark,
  markAll,
  remove,
  emailSettings,
  soundEnabled,
  toggleSound,
  mobileNavigation,
}: {
  data?: NotificationPage
  filters: NotificationFilters
  loading: boolean
  error?: string
  busy: boolean
  readOnly: boolean
  close: () => void
  retry: () => void
  changeFilters: (filters: NotificationFilters) => void
  open: (alert: AlertItem) => void
  mark: (alert: AlertItem) => void
  markAll: () => void
  remove: (ids: string[]) => Promise<void>
  emailSettings?: () => void
  soundEnabled: boolean
  toggleSound?: () => void
  mobileNavigation: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const [mobilePanel, setMobilePanel] = useState<'filters' | 'manage' | null>(null)
  const now = Date.now()
  const today = inboxDay.format(now)
  const [selection, setSelection] = useState<string[]>([])
  const rows = data?.rows ?? []
  const chosen = rows.filter((item) => selection.includes(item._id)).map((item) => item._id)
  const allSelected = rows.length > 0 && chosen.length === rows.length
  const page = data?.page ?? 1
  const limit = data?.limit ?? 5
  const lastPage = Math.max(1, Math.ceil((data?.total ?? 0) / limit))
  const firstPage = Math.max(1, Math.min(page - 2, lastPage - 4))
  const pages = Array.from({ length: Math.min(5, lastPage) }, (_, index) => firstPage + index)
  const filtered = filters.category !== 'all' || filters.status !== 'all' || Boolean(filters.search)
  const disabled = busy || loading
  function filter(changes: Partial<NotificationFilters>) {
    setSelection([])
    changeFilters({ ...filters, page: 1, ...changes })
  }
  function select(id: string, checked: boolean) {
    setSelection((current) =>
      checked ? [...current, id] : current.filter((value) => value !== id),
    )
  }
  function deleteAlerts(ids: string[]) {
    void remove(ids)
      .then(() => {
        setSelection((current) => current.filter((id) => !ids.includes(id)))
      })
      .catch(() => {})
  }

  return (
    <Dialog
      title="Notifications"
      onClose={close}
      className={'notification-dialog' + (expanded ? ' expanded' : '')}
      hideHeader
    >
      <div className="notification-layout" data-mobile-panel={mobilePanel}>
        <aside className="notification-rail">
          <div className="notification-rail-title">
            <span className="notification-hero-icon">
              <Bell size={30} />
            </span>
            <strong>Notifications</strong>
          </div>
          <nav aria-label="Notification categories">
            {categories.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={filters.category === id}
                onClick={() => filter({ category: id })}
              >
                <Icon size={16} />
                <span>{label}</span>
                <small>{data?.counts[id] ?? 0}</small>
              </button>
            ))}
          </nav>
          <fieldset className="notification-status">
            <legend>Status</legend>
            {(['unread', 'read'] as const).map((status) => (
              <label key={status}>
                <input
                  type="checkbox"
                  checked={filters.status === status}
                  onChange={(event) => filter({ status: event.target.checked ? status : 'all' })}
                />
                <span>{status === 'unread' ? 'Unread' : 'Read'}</span>
                <small>
                  {status === 'unread' ? (data?.unread ?? 0) : (data?.counts.read ?? 0)}
                </small>
              </label>
            ))}
          </fieldset>
          {emailSettings && (
            <button className="notification-email-link text-button" onClick={emailSettings}>
              <Mail size={16} /> Email preferences
            </button>
          )}
        </aside>
        <section className="notification-main">
          <header className="notification-heading">
            <div>
              <button
                className="icon-button notification-mobile-control"
                aria-label="Back to workspace"
                onClick={close}
              >
                <ArrowLeft size={20} />
              </button>
              <Bell className="notification-heading-icon" size={23} />
              <h2 aria-hidden="true">Notifications</h2>
              <span
                className="notification-total"
                aria-label={(data?.counts.all ?? 0) + ' total notifications'}
              >
                {data?.counts.all ?? 0}
              </span>
            </div>
            <div>
              <button
                className="icon-button notification-mobile-control"
                aria-label="Notification filters"
                aria-expanded={mobilePanel === 'filters'}
                onClick={() => setMobilePanel(mobilePanel === 'filters' ? null : 'filters')}
              >
                <Filter size={17} />
              </button>
              {!readOnly && (
                <button
                  className="icon-button notification-mobile-control"
                  aria-label="Mark all as read"
                  disabled={disabled || !data?.unread}
                  onClick={markAll}
                >
                  <Check size={18} />
                </button>
              )}
              {(!readOnly || emailSettings) && (
                <button
                  className="icon-button notification-mobile-control"
                  aria-label="Manage notifications"
                  aria-expanded={mobilePanel === 'manage'}
                  onClick={() => setMobilePanel(mobilePanel === 'manage' ? null : 'manage')}
                >
                  <MoreVertical size={19} />
                </button>
              )}
              {toggleSound && (
                <button
                  type="button"
                  className="button notification-icon-button"
                  aria-label="New lead notification sound"
                  aria-pressed={soundEnabled}
                  title={soundEnabled ? 'Mute new lead sounds' : 'Enable new lead sounds'}
                  onClick={toggleSound}
                >
                  {soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
                </button>
              )}
              <button
                className="button notification-icon-button"
                aria-label={expanded ? 'Restore size' : 'Expand notifications'}
                onClick={() => setExpanded((current) => !current)}
              >
                {expanded ? <Minimize size={17} /> : <Maximize size={17} />}
              </button>
              <button
                className="button notification-icon-button"
                aria-label="Close notifications"
                onClick={close}
              >
                <X size={18} />
              </button>
            </div>
          </header>
          <div className="notification-tools">
            {!readOnly && (
              <div className="notification-bulk">
                <button
                  className="button"
                  disabled={disabled || !rows.length}
                  onClick={() => setSelection(allSelected ? [] : rows.map((item) => item._id))}
                >
                  {allSelected ? 'Clear selection' : 'Select page'}
                </button>
                <button className="button" disabled={disabled || !data?.unread} onClick={markAll}>
                  <Check size={15} /> Mark all read
                </button>
                <button
                  className="button danger"
                  disabled={disabled || !chosen.length}
                  onClick={() => deleteAlerts(chosen)}
                >
                  <Trash2 size={15} /> Delete selected
                  {chosen.length ? ' (' + chosen.length + ')' : ''}
                </button>
              </div>
            )}
            <label className="notification-search">
              <Search size={17} />
              <input
                aria-label="Search notifications"
                placeholder="Search notifications…"
                maxLength={120}
                value={filters.search}
                onChange={(event) => filter({ search: event.target.value })}
              />
            </label>
          </div>
          {error ? (
            <div className="notification-empty" role="alert">
              <p>{error}</p>
              <button className="button" onClick={retry}>
                Try again
              </button>
            </div>
          ) : loading && !data ? (
            <Empty loading>Loading notifications…</Empty>
          ) : rows.length ? (
            <ul className="notification-list" aria-busy={loading}>
              {rows.map((item, index) => {
                const isToday = inboxDay.format(new Date(item.createdAt)) === today
                const previous = rows[index - 1]
                const startsGroup =
                  !previous || isToday !== (inboxDay.format(new Date(previous.createdAt)) === today)
                const Icon = item.batchId
                  ? UserPlus
                  : item.eventKey?.startsWith('followup:')
                    ? CalendarDays
                    : item.eventKey?.startsWith('assign:')
                      ? UserPlus
                      : Layers3
                const newLead = item.text.startsWith('New lead · ') && item.batchId
                return (
                  <Fragment key={item._id}>
                    {startsGroup && (
                      <li className="notification-group">
                        <h3>{isToday ? 'Today' : 'Earlier'}</h3>
                        {index === 0 && !readOnly && (
                          <button
                            className="text-button"
                            disabled={disabled || !data?.unread}
                            onClick={markAll}
                          >
                            <Check size={15} /> Mark all as read
                          </button>
                        )}
                      </li>
                    )}
                    <li className={item.read ? 'notification-row read' : 'notification-row unread'}>
                      {!readOnly && (
                        <input
                          type="checkbox"
                          aria-label={'Select ' + item.text}
                          checked={selection.includes(item._id)}
                          onChange={(event) => select(item._id, event.target.checked)}
                        />
                      )}
                      <span className="notification-item-icon">
                        <Icon size={19} aria-hidden="true" />
                      </span>
                      <div className="notification-item-content">
                        <button
                          className="notification-item-title"
                          disabled={disabled}
                          onClick={() => open(item)}
                        >
                          {!item.read && <span className="notification-unread-dot" />}
                          <span className={newLead ? 'notification-original-text' : undefined}>
                            {item.text}
                          </span>
                          {newLead && (
                            <span className="notification-mobile-copy">
                              <strong>New lead added</strong>
                              <small>{item.text.slice('New lead · '.length)}</small>
                            </span>
                          )}
                        </button>
                        <div className="notification-meta">
                          <CalendarDays size={13} />
                          <time dateTime={item.createdAt}>
                            {formatNotificationDate(item.createdAt)}
                          </time>
                          <span className="notification-state">
                            {item.read && <Check size={12} />}
                            {item.read ? 'Read' : 'Unread'}
                          </span>
                        </div>
                      </div>
                      <div className="notification-mobile-time">
                        <time
                          dateTime={item.createdAt}
                          title={formatNotificationDate(item.createdAt)}
                        >
                          {compactTime(item.createdAt, now)}
                        </time>
                        {!item.read && (
                          <span
                            className="notification-unread-dot"
                            aria-label="Unread"
                            role="img"
                          />
                        )}
                      </div>
                      {!readOnly && (
                        <div className="notification-item-actions">
                          <button
                            className={'button ' + (item.read ? '' : 'notification-read-button')}
                            disabled={disabled}
                            onClick={() => mark(item)}
                          >
                            <Mail size={14} /> {item.read ? 'Mark unread' : 'Mark as read'}
                          </button>
                          <button
                            className="button notification-icon-button"
                            title="Delete notification"
                            aria-label={'Delete ' + item.text}
                            disabled={disabled}
                            onClick={() => deleteAlerts([item._id])}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      )}
                    </li>
                  </Fragment>
                )
              })}
            </ul>
          ) : (
            <Empty>
              {filtered ? 'No notifications match these filters.' : 'You’re all caught up.'}
            </Empty>
          )}
          {!!data?.total && (
            <footer className="notification-footer">
              <small>
                Showing {(page - 1) * limit + 1}–{Math.min(page * limit, data.total)} of{' '}
                {data.total} notifications
              </small>
              {lastPage > 1 && (
                <nav aria-label="Notification pages">
                  <button
                    className="button notification-icon-button"
                    disabled={disabled || page === 1}
                    onClick={() => filter({ page: page - 1 })}
                    aria-label="Previous page"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  {pages.map((number) => (
                    <button
                      className={
                        'button notification-icon-button' + (number === page ? ' primary' : '')
                      }
                      key={number}
                      aria-label={'Page ' + number}
                      aria-current={number === page ? 'page' : undefined}
                      disabled={disabled}
                      onClick={() => filter({ page: number })}
                    >
                      {number}
                    </button>
                  ))}
                  <button
                    className="button notification-icon-button"
                    disabled={disabled || page === lastPage}
                    onClick={() => filter({ page: page + 1 })}
                    aria-label="Next page"
                  >
                    <ChevronRight size={16} />
                  </button>
                </nav>
              )}
            </footer>
          )}
        </section>
      </div>
      {mobileNavigation}
    </Dialog>
  )
}
