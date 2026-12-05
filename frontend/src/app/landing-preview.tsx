'use client'

import { useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import {
  ArrowDownRight,
  Bell,
  CalendarDays,
  Check,
  ChevronRight,
  CirclePlus,
  Inbox,
  LayoutGrid,
  ListFilter,
  Menu,
  MousePointer2,
  Search,
  Users,
} from 'lucide-react'
import { SiGooglesheets, SiMeta, SiWhatsapp } from 'react-icons/si'
import { avatarPath, leadSources as sources } from './landing-data'
import { LandingAnalytics } from './landing-analytics'
import { buildDashboardStory } from './landing-dashboard-motion'
import { gsap, useGSAP } from '../components/landing/gsap'
import { useSectionStory } from '../components/landing/use-section-story'
import { useReducedMotion } from '../components/landing/use-reduced-motion'
import { landingMotion } from '../components/landing/motion-config'
import s from './landing.module.css'

export function MobileMenu({ links }: { links: string[][] }) {
  const menu = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)
  function close() {
    if (menu.current) menu.current.open = false
  }
  return (
    <details
      className={s.menu}
      ref={menu}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && menu.current?.open) {
          close()
          trigger.current?.focus()
        }
      }}
    >
      <summary ref={trigger} aria-label="Navigation menu">
        <Menu size={21} />
      </summary>
      <nav aria-label="Mobile navigation">
        {links.map(([label, href]) => (
          <a key={href} href={href} onClick={close}>
            {label}
          </a>
        ))}
        <Link href="/account" onClick={close}>
          Log in
        </Link>
      </nav>
    </details>
  )
}

const steps = [
  {
    title: 'Capture the enquiry',
    copy: 'Sync a connected sheet, capture a Meta lead, or add the enquiry yourself.',
    status: 'New lead captured',
  },
  {
    title: 'Assign and prioritize',
    copy: 'Give the lead an owner and keep its current stage visible.',
    status: 'Owner assigned',
  },
  {
    title: 'Follow up with context',
    copy: 'Read the enquiry, check activity and schedule the next action.',
    status: 'Follow-up scheduled',
  },
]

export function SourceMark({ index }: { index: number }) {
  return (
    <span className={s.sourceMark} data-source={index}>
      {index === 0 ? (
        <SiGooglesheets size={15} aria-hidden="true" />
      ) : index === 1 ? (
        <SiMeta size={17} aria-hidden="true" />
      ) : index === 3 ? (
        <SiWhatsapp size={16} aria-hidden="true" />
      ) : (
        <CirclePlus size={15} />
      )}
    </span>
  )
}

export function Preview() {
  const [source, setSource] = useState(0)
  const [step, setStep] = useState(0)
  const [paused, setPaused] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLSpanElement>(null)
  const reducedMotion = useReducedMotion()

  useSectionStory(stage, buildDashboardStory, {
    playInitially: true,
  })

  useGSAP(
    () => {
      if (reducedMotion || !stage.current) return
      const row = stage.current.querySelector('[data-active="true"]')
      const mark = stage.current.querySelector('[data-scene-mark]')
      const cursor = stage.current.querySelector('[data-fake-cursor]')
      const timeline = gsap.timeline({ defaults: { ease: 'power2.out' } })
      if (row)
        timeline.fromTo(row, { x: -14, autoAlpha: 0.25 }, { x: 0, autoAlpha: 1, duration: 0.42 })
      if (mark)
        timeline.fromTo(
          mark,
          { scale: 0.8, autoAlpha: 0 },
          { scale: 1, autoAlpha: 1, duration: 0.5, ease: 'back.out(2)' },
          0.22,
        )
      if (step === 0 && cursor) {
        timeline.fromTo(
          cursor,
          { x: 38, y: 26, autoAlpha: 0 },
          { x: 0, y: 0, autoAlpha: 1, duration: 0.42 },
          0.3,
        )
        timeline.to(cursor, { scale: 0.78, duration: 0.09, repeat: 1, yoyo: true }, 0.8)
        timeline.to(cursor, { autoAlpha: 0, duration: 0.25 }, 1)
      }
      if (step === 2 && mark) {
        const check = mark.querySelector('path')
        if (check)
          timeline.fromTo(check, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.34 }, 0.35)
      }
    },
    { scope: stage, dependencies: [source, step, reducedMotion], revertOnUpdate: true },
  )

  useEffect(() => {
    const element = stage.current
    const bar = progress.current
    if (!element || !bar || reducedMotion || paused) return
    let visible = false
    const clock = gsap.fromTo(
      bar,
      { scaleX: 0 },
      {
        scaleX: 1,
        ease: 'none',
        duration: landingMotion.sceneSeconds,
        paused: true,
        onComplete: () => setStep((current) => (current + 1) % steps.length),
      },
    )
    const sync = () => clock.paused(!visible || document.hidden)
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    observer.observe(element)
    document.addEventListener('visibilitychange', sync)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', sync)
      clock.revert()
    }
  }, [paused, source, step, reducedMotion])

  const lead = sources[source]
  return (
    <>
      <div className={s.sourceRail} role="group" aria-label="Choose a sample lead source">
        {sources.map((item, index) => (
          <button
            type="button"
            key={item.title}
            aria-pressed={source === index}
            onClick={() => {
              setSource(index)
              setStep(0)
            }}
          >
            <SourceMark index={index} />
            {item.title}
          </button>
        ))}
      </div>
      <div className={s.preview} ref={stage}>
        <div className={s.window} data-dashboard-window>
          <div className={s.windowBar}>
            <div className={s.dots} aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            <strong>Movictel workspace</strong>
            <span className={s.sample}>
              <i /> Sample data
            </span>
          </div>
          <div className={s.board}>
            <aside className={s.sidebar} aria-label="Sample workspace navigation">
              <strong>
                <span>M</span> Sales workspace
              </strong>
              <span>
                <LayoutGrid /> Overview
              </span>
              <span className={s.current}>
                <Users /> Leads
              </span>
              <span>
                <Inbox /> Inbox
              </span>
              <span>
                <ListFilter /> Pipeline
              </span>
              <span>
                <CalendarDays /> Follow-ups
              </span>
            </aside>
            <div className={s.boardMain}>
              <div className={s.boardTitle}>
                <div>
                  <small>
                    Workspace <ChevronRight size={11} /> Leads
                  </small>
                  <h2>All leads</h2>
                </div>
                <span>
                  <Search size={15} /> Search leads
                </span>
              </div>
              <div className={s.boardGrid}>
                <div className={s.table}>
                  <MousePointer2
                    className={s.fakeCursor}
                    data-fake-cursor
                    size={22}
                    aria-hidden="true"
                  />
                  <div className={s.tableRow}>
                    <span>Contact</span>
                    <span>Source</span>
                    <span>Stage</span>
                  </div>
                  {[lead, ...sources.filter((_, index) => index !== source)].map((row, index) => (
                    <div key={row.name} className={s.tableRow} data-active={index === 0}>
                      <span>
                        <Image
                          className={s.avatar}
                          src={avatarPath(row.photo)}
                          alt=""
                          width={29}
                          height={29}
                          unoptimized
                        />
                        <strong>
                          {row.name}
                          {index === 0 && step === 1 && (
                            <span className={s.rowOwner} data-scene-mark>
                              <Image
                                src={avatarPath(9)}
                                alt=""
                                width={17}
                                height={17}
                                unoptimized
                              />
                              Priya Shah
                            </span>
                          )}
                          <small>
                            {row.company} · {row.city}
                          </small>
                        </strong>
                      </span>
                      <span>
                        <SourceMark index={sources.indexOf(row)} />
                      </span>
                      <span>
                        <i
                          className={s.tag}
                          data-tone={index === 0 && step === 2 ? 'amber' : row.tone}
                        >
                          {index === 0 ? ['New', 'Assigned', 'Follow-up'][step] : row.stage}
                        </i>
                      </span>
                    </div>
                  ))}
                </div>
                <div className={s.activity} key={lead.name + step}>
                  <small>
                    <ArrowDownRight size={14} /> Lead activity
                  </small>
                  <strong>{lead.name}</strong>
                  <small>
                    {lead.phone} · {lead.time}
                  </small>
                  <p>
                    {step === 0
                      ? lead.message
                      : step === 1
                        ? 'Priya Shah · Sales'
                        : 'Call tomorrow at 10:30 AM'}
                  </p>
                  <span className={s.tag} data-tone="green" data-scene-mark>
                    <Check size={13} />{' '}
                    {step === 0 ? 'New lead from ' + lead.title : steps[step].status}
                  </span>
                </div>
              </div>
            </div>
          </div>
          <LandingAnalytics />
          <div className={s.previewControls}>
            <span className={s.sceneProgress} ref={progress} aria-hidden="true" />
            <div role="group" aria-label="Lead preview stages">
              {['Captured', 'Assigned', 'Follow-up'].map((label, index) => (
                <button
                  type="button"
                  key={label}
                  aria-pressed={step === index}
                  onClick={() => {
                    setStep(index)
                    setPaused(true)
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className={s.playback} onClick={() => setPaused(!paused)}>
              {paused ? 'Play' : 'Pause'}
            </button>
          </div>
        </div>
      </div>
    </>
  )
}

export function Workflow() {
  const [step, setStep] = useState(0)
  const [interacted, setInteracted] = useState(false)
  const tabs = useRef<Array<HTMLButtonElement | null>>([])
  function selectStep(next: number) {
    setInteracted(true)
    setStep(next)
  }
  return (
    <div className={s.workflow} data-story-panel>
      <div
        className={s.steps}
        role="tablist"
        aria-label="Lead workflow"
        onKeyDown={(event) => {
          const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
          if (direction === undefined && event.key !== 'Home' && event.key !== 'End') return
          event.preventDefault()
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? steps.length - 1
                : (step + (direction ?? 0) + steps.length) % steps.length
          selectStep(next)
          tabs.current[next]?.focus()
        }}
      >
        {steps.map((item, index) => (
          <button
            type="button"
            key={item.title}
            ref={(node) => {
              tabs.current[index] = node
            }}
            role="tab"
            id={'flow-tab-' + index}
            aria-controls="flow-panel"
            aria-selected={step === index}
            tabIndex={step === index ? 0 : -1}
            onClick={() => selectStep(index)}
          >
            <span>0{index + 1}</span>
            <strong>{item.title}</strong>
            <small>{item.copy}</small>
          </button>
        ))}
      </div>
      <div
        className={s.flowStage}
        id="flow-panel"
        role="tabpanel"
        aria-labelledby={'flow-tab-' + step}
        tabIndex={0}
      >
        <div className={s.flowLead}>
          <small>Sample lead</small>
          <div>
            <Image
              className={s.avatar}
              src={avatarPath(sources[0].photo)}
              alt=""
              width={29}
              height={29}
              unoptimized
              loading="lazy"
            />
            <strong>
              {sources[0].name}
              <small>
                {sources[0].company} · {sources[0].city}
              </small>
            </strong>
          </div>
          <p>{sources[0].message}</p>
          <span>
            <SourceMark index={0} /> Google Sheets
          </span>
        </div>
        <div key={step} className={s.flowUpdate} data-interacted={interacted || undefined}>
          {step === 0 ? <Inbox /> : step === 1 ? <Users /> : <Bell />}
          <strong>{steps[step].status}</strong>
          <p>
            {['Source: Google Sheets', 'Priya Shah · Sales', 'Call tomorrow at 10:30 AM'][step]}
          </p>
          <span className={s.tag} data-tone={step === 2 ? 'amber' : 'green'}>
            {['New', 'Assigned', 'Follow-up'][step]}
          </span>
        </div>
      </div>
    </div>
  )
}
