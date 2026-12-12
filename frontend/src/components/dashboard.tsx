'use client'
import { Button } from './landing/button'
import { useId } from 'react'
import { GoogleSheetsIcon } from './google-sheets-icon'
import { SiFacebook, SiInstagram, SiMeta } from 'react-icons/si'
import {
  AreaChart,
  Area,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import {
  ArrowUpRight,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChartNoAxesCombined,
  ChevronRight,
  CircleDot,
  Mail,
  MessageCircle,
  Phone,
  Pencil,
  Plus,
  UsersRound,
} from 'lucide-react'
import { Empty } from './crm-forms'
import { useReducedMotion } from './landing/use-reduced-motion'
import { type Demo, type Lead, type Report, reportFrom, stages } from '../lib/demo'
export const shortDate = (date: string) =>
  new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(date),
  )
const leadDate = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const leadDateTime = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'Asia/Kolkata',
  timeZoneName: 'short',
})
const compactLeadDate = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
})
export function LeadTimestamp({ lead, dateOnly = false }: { lead: Lead; dateOnly?: boolean }) {
  const { leadReceivedOn, sheetReceivedTime, receivedAt, createdAt } = lead
  if (dateOnly) {
    const date = leadReceivedOn || receivedAt || createdAt
    return <time dateTime={date}>{compactLeadDate.format(new Date(date))}</time>
  }
  if (leadReceivedOn) {
    return (
      <span className="lead-timestamp">
        <time dateTime={leadReceivedOn}>{leadDate.format(new Date(leadReceivedOn))}</time>
        <small>
          {sheetReceivedTime ? sheetReceivedTime + ' (sheet time)' : 'Time unavailable'}
        </small>
      </span>
    )
  }
  const timestamp = receivedAt || createdAt
  return (
    <span className="lead-timestamp">
      <time dateTime={timestamp}>{leadDateTime.format(new Date(timestamp))}</time>
      {!receivedAt && lead.source !== 'Manual' && <small>CRM added time</small>}
    </span>
  )
}
export function Status({ value }: { value: string }) {
  return (
    <span className={'status ' + value.toLowerCase().replaceAll(' ', '-')}>
      <i />
      {value}
    </span>
  )
}
export function Avatar({ name, index = 0 }: { name: string; index?: number }) {
  return (
    <span className={'avatar tone-' + (index % 5)}>
      {name
        .split(/\s+/)
        .slice(0, 2)
        .map((word) => word[0])
        .join('')
        .toUpperCase()}
    </span>
  )
}
export function Source({ name }: { name: string }) {
  const brand = Object.hasOwn(sourceBrands, name) ? sourceBrands[name] : undefined
  const Icon = brand?.icon ?? CircleDot
  return (
    <span className="source">
      {name === 'Google Sheets' ? (
        <GoogleSheetsIcon size={16} />
      ) : (
        <Icon size={14} aria-hidden="true" style={brand && { color: brand.color }} />
      )}
      {name}
    </span>
  )
}
export function LeadSource({ lead }: { lead: Lead }) {
  return <Source name={lead.sourcePlatform || lead.source} />
}
const sourceBrands: Record<string, { icon: typeof SiFacebook; color: string } | undefined> = {
  Facebook: { icon: SiFacebook, color: '#0866ff' },
  Instagram: { icon: SiInstagram, color: '#c13584' },
  'Meta Lead Ads': { icon: SiMeta, color: '#0866ff' },
}
export function ContactLinks({
  phone,
  whatsapp,
  email,
}: {
  phone?: string
  whatsapp?: string
  email?: string
}) {
  const normalizeNumber = (value?: string) =>
    value?.trim().replace(/^p:/i, '').replace(/[\s().-]/g, '').replace(/^00/, '+') ?? ''
  const number = normalizeNumber(phone)
  const whatsappNumber = normalizeNumber(whatsapp || phone)
  const address = email?.trim() ?? ''
  const canCall = /^\+?[0-9]{7,15}$/.test(number)
  const canWhatsApp = /^\+[1-9][0-9]{7,14}$/.test(whatsappNumber)
  const canEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)
  if (!canCall && !canWhatsApp && !canEmail) return null
  return (
    <span className="lead-contact-actions">
      {canCall && (
        <a className="icon-button" href={'tel:' + number} title="Call lead" aria-label="Call lead">
          <Phone size={16} />
        </a>
      )}
      {canWhatsApp && (
        <a
          className="icon-button whatsapp-link"
          href={'https://wa.me/' + whatsappNumber.slice(1)}
          target="_blank"
          rel="noopener noreferrer"
          title="Open WhatsApp"
          aria-label="Open WhatsApp"
        >
          <MessageCircle size={17} />
        </a>
      )}
      {canEmail && (
        <a
          className="icon-button"
          href={'mailto:' + encodeURIComponent(address).replace('%40', '@')}
          title="Email lead"
          aria-label="Email lead"
        >
          <Mail size={16} />
        </a>
      )}
    </span>
  )
}

export function LeadRowHeading({
  row,
  index,
  onOpen,
}: {
  row: Lead
  index?: number
  onOpen?: () => void
}) {
  const content = (
    <>
      <Avatar name={row.name} index={index} />
      <span className="lead-row-name">
        <strong>{row.name}</strong>
        <small>{row.company || row.email || 'Individual'}</small>
      </span>
      <Status value={row.locked ? 'Locked' : row.status} />
      {onOpen && <ChevronRight size={17} aria-hidden="true" />}
    </>
  )
  return onOpen ? (
    <button
      type="button"
      className="lead-row-heading"
      onClick={onOpen}
      aria-label={'Open lead ' + row.name + ', ' + row.status}
    >
      {content}
    </button>
  ) : (
    <div className="lead-row-heading">{content}</div>
  )
}

export function LeadTable({
  rows,
  onOpen,
  preview = false,
  dateOnly = false,
  selection,
  onSelect,
  assignees,
  onFollowUp,
  onEdit,
}: {
  rows: Lead[]
  onOpen?: (id: string) => void
  preview?: boolean
  dateOnly?: boolean
  selection?: string[]
  onSelect?: (id: string) => void
  assignees?: Record<string, string>
  onFollowUp?: (id: string) => void
  onEdit?: (id: string) => void
}) {
  if (!rows.length) return <Empty icon={UsersRound}>No leads match this view.</Empty>
  return (
    <>
      <ul className="mobile-leads">
        {rows.map((row, index) => (
          <li key={row._id}>
            <div className="mobile-lead-main">
              {selection && (
                <input
                  type="checkbox"
                  aria-label={'Select ' + row.name}
                  checked={selection.includes(row._id)}
                  onChange={() => onSelect?.(row._id)}
                />
              )}
              <LeadRowHeading row={row} index={index} onOpen={onOpen && (() => onOpen(row._id))} />
            </div>
            {(assignees || onFollowUp) && (
              <details className="mobile-lead-details">
                <summary>Lead info and actions</summary>
                <dl>
                  {!preview && (
                    <div>
                      <dt>Phone</dt>
                      <dd className="lead-phone">
                        {row.phone || '—'} <ContactLinks phone={row.phone} />
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt>Source</dt>
                    <dd>
                      <LeadSource lead={row} />
                    </dd>
                  </div>
                  <div>
                    <dt>Campaign</dt>
                    <dd>{row.campaignSheetName || row.campaign || '—'}</dd>
                  </div>
                  {assignees && (
                    <>
                      <div>
                        <dt>Assigned to</dt>
                        <dd>
                          {row.assignedTo ? assignees[row.assignedTo] || 'Assigned' : 'Unassigned'}
                        </dd>
                      </div>
                      <div>
                        <dt>Last contacted</dt>
                        <dd>{row.contactedAt ? shortDate(row.contactedAt) : '—'}</dd>
                      </div>
                    </>
                  )}
                  <div>
                    <dt>Lead received</dt>
                    <dd>
                      <LeadTimestamp lead={row} dateOnly={dateOnly} />
                    </dd>
                  </div>
                  {row.updatedAt && (
                    <div>
                      <dt>Last modified</dt>
                      <dd>
                        <time dateTime={row.updatedAt}>
                          {dateOnly
                            ? compactLeadDate.format(new Date(row.updatedAt))
                            : leadDateTime.format(new Date(row.updatedAt))}
                        </time>
                      </dd>
                    </div>
                  )}
                </dl>
                <div className="mobile-lead-actions">
                  {onFollowUp && !row.locked && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => onFollowUp(row._id)}
                      aria-label={'Schedule follow-up for ' + row.name}
                    >
                      <CalendarPlus size={15} /> Follow-up
                    </button>
                  )}
                  {onEdit && !row.locked && (
                    <button
                      type="button"
                      className="button"
                      onClick={() => onEdit(row._id)}
                      aria-label={'Edit ' + row.name}
                    >
                      <Pencil size={15} /> Edit lead
                    </button>
                  )}
                </div>
              </details>
            )}
          </li>
        ))}
      </ul>
      <div className="table-wrap lead-table">
        <table>
          <thead>
            <tr>
              {selection && (
                <th scope="col">
                  <span className="sr-only">Select</span>
                </th>
              )}
              <th>Customer</th>
              {!preview && <th>Phone</th>}
              <th>Source</th>
              <th>Campaign</th>
              {assignees && <th>Assigned to</th>}
              <th>Status</th>
              {assignees && <th>Last contacted</th>}
              <th>Lead received</th>
              {onFollowUp && <th>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row._id}>
                {selection && (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={'Select ' + row.name}
                      checked={selection.includes(row._id)}
                      onChange={() => onSelect?.(row._id)}
                    />
                  </td>
                )}
                <td>
                  <div className="customer">
                    <Avatar name={row.name} index={index} />
                    <div>
                      {onOpen ? (
                        <button className="text-button" onClick={() => onOpen(row._id)}>
                          {row.name}
                        </button>
                      ) : (
                        <strong>{row.name}</strong>
                      )}
                      <small>{row.company || row.email || 'Individual'}</small>
                    </div>
                  </div>
                </td>
                {!preview && (
                  <td>
                    <div className="lead-phone">
                      {row.phone || '—'}
                      <ContactLinks phone={row.phone} />
                    </div>
                  </td>
                )}
                <td>
                  <LeadSource lead={row} />
                </td>
                <td>{row.campaignSheetName || row.campaign || '—'}</td>
                {assignees && (
                  <td className="lead-assignee">
                    {row.assignedTo ? assignees[row.assignedTo] || 'Assigned' : 'Unassigned'}
                  </td>
                )}
                <td>
                  <Status value={row.locked ? 'Locked' : row.status} />
                </td>
                {assignees && <td>{row.contactedAt ? shortDate(row.contactedAt) : '—'}</td>}
                <td>
                  <LeadTimestamp lead={row} dateOnly={dateOnly} />
                </td>
                {onFollowUp && (
                  <td>
                    {!row.locked && (
                      <button
                        className="button"
                        onClick={() => onFollowUp(row._id)}
                        aria-label={'Schedule follow-up for ' + row.name}
                      >
                        <CalendarPlus size={15} /> Follow-up
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
export function Dashboard({
  data,
  report,
  preview = false,
  onOpen,
  onAdd,
  onLeads,
  extra = false,
  polishedOverview = false,
}: {
  data?: Demo
  report?: Report
  preview?: boolean
  onOpen?: (id: string) => void
  onAdd?: () => void
  onLeads?: () => void
  extra?: boolean
  polishedOverview?: boolean
}) {
  const gradientId = useId()
  const reducedMotion = useReducedMotion()
  const current = report || (data && reportFrom(data))
  if (!current) return null
  const count = (name: string) => current.stages.find((item) => item._id === name)?.count || 0
  const total = current.stages.reduce((sum, item) => sum + item.count, 0)
  const today = new Date().toISOString().slice(0, 10)
  const metrics = [
    ['Total leads', total, UsersRound],
    ['Uncontacted', count('New'), CircleDot],
    ['Interested', count('Interested'), MessageCircle],
    [
      'Conversion rate',
      total ? Math.round((count('Converted') / total) * 100) + '%' : '0%',
      ArrowUpRight,
    ],
    ...(!preview
      ? ([
          ['New today', current.dates.find((row) => row._id === today)?.count || 0, CalendarDays],
          ['Converted', count('Converted'), polishedOverview ? CheckCircle2 : ArrowUpRight],
        ] as const)
      : []),
  ] as const
  const chart = current.dates.map((row) => ({
    name: shortDate(row._id + 'T00:00:00Z'),
    count: row.count,
  }))
  return (
    <div className="dashboard" data-polished-overview={polishedOverview || undefined}>
      <div className="page-title">
        <div>
          <h1>{extra ? 'Analytics' : 'Overview'}</h1>
          <p>
            {extra
              ? 'Lead activity and messaging performance.'
              : 'Your sales activity at a glance.'}
          </p>
        </div>
        {onAdd && (
          <Button size="compact" className="button primary" onClick={onAdd}>
            <Plus size={16} /> Add lead
          </Button>
        )}
      </div>
      <div className={preview ? 'metrics' : 'metrics metrics-live'}>
        {metrics.map(([label, value, Icon]) => (
          <div key={label} data-metric={polishedOverview ? label : undefined}>
            <span>
              <Icon size={16} aria-hidden="true" /> {label}
            </span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <div className="dashboard-grid dashboard-charts">
        <section className="surface">
          <header>
            <div>
              <h2>Lead activity</h2>
              <p>New leads over time</p>
            </div>
            <CalendarDays size={20} aria-hidden="true" />
          </header>
          <div className="chart">
            {chart.length ? (
              <ResponsiveContainer
                width="100%"
                height="100%"
                initialDimension={{ width: 500, height: 185 }}
              >
                <AreaChart data={chart} margin={{ top: 15, right: 12, bottom: 0, left: -18 }}>
                  <defs>
                    <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="0%"
                        stopColor={polishedOverview ? 'var(--blue)' : '#536aff'}
                        stopOpacity={polishedOverview ? 0.16 : 0.29}
                      />
                      <stop
                        offset="100%"
                        stopColor={polishedOverview ? 'var(--blue)' : '#9c81fe'}
                        stopOpacity={0.035}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="#e8eaf4" strokeDasharray="4 5" />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 11, fill: '#66758a' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={26}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#66758a' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip wrapperClassName="chart-tooltip" />
                  <Area
                    isAnimationActive={polishedOverview && reducedMotion ? false : 'auto'}
                    animationDuration={220}
                    type="monotone"
                    dataKey="count"
                    name="Leads"
                    stroke="var(--blue)"
                    fill={'url(#' + gradientId + ')'}
                    strokeWidth={2.5}
                    dot={chart.length === 1 ? { r: 5, fill: 'var(--blue)' } : false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <Empty icon={ChartNoAxesCombined}>No lead activity in this date range.</Empty>
            )}
          </div>
        </section>
        <section className="surface source-panel">
          <header>
            <div>
              <h2>Lead sources</h2>
              <p>Where new leads came from</p>
            </div>
          </header>
          {current.sources.length ? (
            current.sources.map((row, index) => (
              <div className="source-item" key={row._id}>
                <div>
                  <Source name={row._id || 'Unknown'} />
                  <strong>{row.count}</strong>
                </div>
                <progress
                  aria-label={(row._id || 'Unknown') + ' leads'}
                  className={'progress-' + (index % 3)}
                  max={total || 1}
                  value={row.count}
                />
              </div>
            ))
          ) : (
            <Empty icon={CircleDot}>No sources yet.</Empty>
          )}
        </section>
      </div>
      {extra ? (
        <>
          <div className="dashboard-grid">
            <section className="surface">
              <header>
                <h2>Pipeline breakdown</h2>
              </header>
              <ul className="row-list">
                {stages.map((stage) => (
                  <li key={stage}>
                    <Status value={stage} />
                    <strong>{count(stage)}</strong>
                  </li>
                ))}
              </ul>
            </section>
          </div>
          <div className="dashboard-grid">
            {(
              [
                ['Leads by campaign', current.campaigns],
                ['Leads by source', current.sources],
              ] as const
            ).map(([label, rows]) => (
              <section className="surface" key={label}>
                <header>
                  <h2>{label}</h2>
                </header>
                {rows?.length ? (
                  <ul className="row-list">
                    {rows.map((item) => (
                      <li key={item._id}>
                        {item._id || 'Unspecified'} <strong>{item.count}</strong>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty icon={ChartNoAxesCombined}>No breakdown for this range.</Empty>
                )}
              </section>
            ))}
          </div>
        </>
      ) : (
        <section className="surface recent-leads">
          <header>
            <UsersRound size={20} className="recent-leads-icon" aria-hidden="true" />
            <div>
              <h2>Recent leads</h2>
              <p>Latest contacts in your workspace</p>
            </div>
            {onLeads && (
              <button className="button" onClick={onLeads}>
                View leads <ArrowUpRight size={15} />
              </button>
            )}
          </header>
          <LeadTable
            rows={current.recent.slice(0, preview ? 4 : 6)}
            preview={preview}
            onOpen={onOpen}
          />
        </section>
      )}
    </div>
  )
}
