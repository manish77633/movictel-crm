import { ArrowUpRight, CalendarClock, Clock3, UsersRound } from 'lucide-react'
import { dailyLeads, pipelineStages, sampleFollowUpsDue, sourceTotals } from './landing-data'
import s from './landing.module.css'

const total = pipelineStages.reduce((sum, stage) => sum + stage.count, 0)
const converted = pipelineStages.find((stage) => stage.label === 'Converted')!.count
const kpis = [
  { label: 'Total leads', value: total, icon: UsersRound },
  { label: 'Avg first response', value: 18, suffix: ' min', icon: Clock3 },
  { label: 'Follow-ups due today', value: sampleFollowUpsDue, icon: CalendarClock },
  {
    label: 'Conversion',
    value: Number(((converted / total) * 100).toFixed(1)),
    suffix: '%',
    icon: ArrowUpRight,
  },
]
const coordinates = dailyLeads.map((value, i) => [36 + i * 30, 114 - value * 28])
const line = coordinates.map(([x, y], index) => (index ? 'L' : 'M') + x + ',' + y).join(' ')
const palette = ['#3454f5', '#7e90f9', '#b2bafa', '#d5dafd']

export function LandingAnalytics() {
  return (
    <section className={s.analytics} aria-label="Sample analytics">
      <div className={s.analyticsTitle}>
        <h2>Analytics</h2>
        <small>Last 14 days · Sample data</small>
      </div>
      <div className={s.kpiGrid}>
        {kpis.map(({ label, value, suffix, icon: Icon }) => (
          <article key={label}>
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
            <strong>
              <span data-analytics-count={value}>{value}</span>
              {suffix}
            </strong>
          </article>
        ))}
      </div>
      <div className={s.analyticsCharts}>
        <article className={s.areaChart}>
          <h3>Leads, last 14 days</h3>
          <svg
            viewBox="0 0 448 146"
            role="img"
            aria-label={`Daily leads: ${dailyLeads.join(', ')}`}
          >
            <defs>
              <linearGradient id="lead-area-fill" x2="0" y2="1">
                <stop stopColor="#3454f5" stopOpacity=".22" />
                <stop offset="1" stopColor="#3454f5" stopOpacity=".02" />
              </linearGradient>
            </defs>
            {[0, 1, 2, 3].map((value) => (
              <g key={value}>
                <text x="13" y={118 - value * 28}>
                  {value}
                </text>
                <path d={`M36 ${114 - value * 28}H426`} stroke="#e8e8e8" strokeDasharray="3 4" />
              </g>
            ))}
            <path data-chart-area d={line + ' L426,114 L36,114 Z'} fill="url(#lead-area-fill)" />
            <path
              data-chart-line
              d={line}
              fill="none"
              stroke="#3454f5"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <g data-chart-dot transform="translate(426 30)" aria-hidden="true">
              <circle r="4" fill="#3454f5" stroke="white" strokeWidth="1.5" />
            </g>
            <g data-chart-tooltip transform="translate(354 1)" aria-hidden="true">
              <rect width="68" height="20" rx="5" fill="#17214b" />
              <text x="9" y="14" style={{ fill: 'white' }}>
                Day 14 · 3
              </text>
            </g>
            <text x="36" y="136">
              Day 1
            </text>
            <text x="209" y="136">
              Day 7
            </text>
            <text x="389" y="136">
              Day 14
            </text>
          </svg>
        </article>
        <article>
          <h3>Lead sources</h3>
          <div className={s.donut}>
            <svg viewBox="0 0 64 64" aria-hidden="true">
              <circle cx="32" cy="32" r="24" fill="none" stroke="#f0f0f0" strokeWidth="8" />
              {sourceTotals.map((source, i) => {
                const start =
                  (sourceTotals.slice(0, i).reduce((sum, row) => sum + row.count, 0) / total) * 100
                return (
                  <circle
                    key={source.label}
                    data-donut-segment={(source.count / total) * 100 - 1.5}
                    cx="32"
                    cy="32"
                    r="24"
                    fill="none"
                    stroke={palette[i]}
                    strokeWidth="8"
                    pathLength="100"
                    strokeDasharray={`${(source.count / total) * 100 - 1.5} 100`}
                    strokeDashoffset={-start}
                    transform="rotate(-90 32 32)"
                  />
                )
              })}
            </svg>
            <strong>{total}</strong>
          </div>
          <ul className={s.chartLegend}>
            {sourceTotals.map((source, i) => (
              <li key={source.label}>
                <i style={{ background: palette[i] }} />
                {source.label}
                <b>{source.count}</b>
              </li>
            ))}
          </ul>
        </article>
        <article>
          <h3>Pipeline</h3>
          <ul className={s.funnel}>
            {pipelineStages.map((stage, i) => (
              <li key={stage.label}>
                <span>{stage.label}</span>
                <b>{stage.count}</b>
                <i
                  data-funnel-bar
                  style={{
                    width: (stage.count / pipelineStages[0].count) * 100 + '%',
                    background: palette[i],
                  }}
                />
              </li>
            ))}
          </ul>
        </article>
      </div>
    </section>
  )
}
