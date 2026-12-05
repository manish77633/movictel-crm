'use client'

import { useId, useRef, useState } from 'react'
import {
  ArrowsSplit,
  BellRinging,
  CalendarCheck,
  Flag,
  IdentificationBadge,
  Infinity,
  NotePencil,
  Table,
  TrayArrowDown,
  UserCircleCheck,
} from '@phosphor-icons/react'
import { gsap, useGSAP, Flip } from '../components/landing/gsap'
import { useSectionStory } from '../components/landing/use-section-story'
import { useReducedMotion } from '../components/landing/use-reduced-motion'
import { landingMotion } from '../components/landing/motion-config'
import { leadSources } from './landing-data'
import { sampleOwners, StoryAvatar, StoryCheck, StoryIcon } from './landing-story-parts'
import { drawCheck, pulseIcons, streamText } from './landing-story-timelines'
import s from './landing-workspace.module.css'

const steps = [
  {
    title: 'Capture the enquiry',
    copy: 'Sync a connected sheet, capture a Meta lead, or add the enquiry yourself.',
  },
  {
    title: 'Assign and prioritize',
    copy: 'Give the lead an owner and keep its current stage visible.',
  },
  {
    title: 'Follow up with context',
    copy: 'Read the enquiry, check activity and schedule the next action.',
  },
]
const lead = leadSources[0]
const owner = sampleOwners[0]
const stages = ['New', 'Contacted', 'Follow-up', 'Converted']
const sources = [Table, Infinity, NotePencil] as const

function Cursor() {
  return (
    <svg
      data-scene-cursor
      className={s.cursor}
      width="24"
      height="28"
      viewBox="0 0 24 28"
      aria-hidden="true"
    >
      <path
        d="M4 2v19l5-4 4 8 4-2-4-8h7Z"
        fill="#172447"
        stroke="white"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function Capture() {
  return (
    <div className={s.sceneContent}>
      <div className={s.sceneTitle}>
        <StoryIcon icon={TrayArrowDown} />
        <div>
          <strong>Lead sources</strong>
          <small>Bring enquiries into your workspace</small>
        </div>
      </div>
      <div className={s.rowList}>
        {leadSources.map(({ title }, index) => (
          <div key={title} data-scene-row className={s.sourceRow}>
            <span className={s.sourceGlyph} data-source-glyph={index}>
              <StoryIcon icon={sources[index]} />
              {index === 0 && (
                <svg
                  className={s.sheetRows}
                  width="14"
                  height="15"
                  viewBox="0 0 14 15"
                  aria-hidden="true"
                >
                  <path data-sheet-row d="M2 4h10" />
                  <path data-sheet-row d="M2 8h10" />
                  <path data-sheet-row d="M2 12h10" />
                </svg>
              )}
              {index === 2 && (
                <span className={s.manualPlus} data-manual-plus aria-hidden="true">
                  +
                </span>
              )}
            </span>
            <div>
              <strong>{title}</strong>
              {index === 0 && <small data-packet-label>New row detected</small>}
            </div>
            {index === 0 ? <StoryCheck /> : <small data-supported>Also supported</small>}
          </div>
        ))}
      </div>
    </div>
  )
}

function Assign() {
  return (
    <div className={s.sceneContent}>
      <div className={s.sceneTitle}>
        <StoryIcon icon={UserCircleCheck} />
        <div>
          <strong>Assign owner</strong>
          <small>Choose a teammate</small>
        </div>
      </div>
      <div className={s.ownerList}>
        {sampleOwners.map((person, index) => (
          <div className={s.ownerRow} data-owner-row={index} key={person.name}>
            <StoryAvatar photo={person.photo} size={26} />
            <div>
              <strong>{person.name}</strong>
              <small>{person.role}</small>
            </div>
            {index === 0 && <span data-owner-selected className={s.selectionRing} />}
          </div>
        ))}
      </div>
      <div className={s.stageChoices}>
        <i data-stage-pill aria-hidden="true" />
        {stages.map((stage) => (
          <span key={stage}>{stage}</span>
        ))}
      </div>
      <div className={s.priority} data-priority>
        <Flag weight="duotone" size={18} /> High priority
      </div>
      <Cursor />
    </div>
  )
}

function FollowUp() {
  return (
    <div className={s.sceneContent}>
      <div className={s.sceneTitle}>
        <StoryIcon icon={CalendarCheck} />
        <div>
          <strong>Activity and next action</strong>
          <small>Keep the lead’s context in view</small>
        </div>
      </div>
      <div className={s.activityTrack}>
        <svg viewBox="0 0 12 76" width="12" height="76" aria-hidden="true">
          <path
            data-activity-line
            d="M6 4v68"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
        <div data-activity-item>Captured from Google Sheets</div>
        <div data-activity-item>Assigned to Priya Shah</div>
        <div data-activity-item data-note>
          Wants walkthrough for 6-person team
        </div>
      </div>
      <div className={s.calendar} data-calendar>
        <div className={s.days}>
          {['M', 'T', 'W', 'Th', 'F'].map((day) => (
            <span key={day} data-thursday={day === 'Th' || undefined}>
              {day}
            </span>
          ))}
        </div>
        <div className={s.calendarAction}>
          <span className={s.timeSlot}>
            <span data-time-old>10:30 AM</span>
            <span data-time-new>11:00 AM</span>
          </span>
          <span className={s.schedule} data-schedule>
            Schedule
          </span>
        </div>
      </div>
      <div className={s.success} data-scheduled>
        <StoryCheck /> Follow-up scheduled{' '}
        <BellRinging data-follow-bell weight="duotone" size={20} />
      </div>
      <Cursor />
    </div>
  )
}

export function LandingWorkflow() {
  const ref = useRef<HTMLDivElement>(null)
  const leadCard = useRef<HTMLElement>(null)
  const flipState = useRef<ReturnType<typeof Flip.getState> | null>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const id = useId()
  const reducedMotion = useReducedMotion()
  const [scene, setScene] = useState({ step: 0, replay: 0 })
  const [active, setActive] = useState(false)
  const step = scene.step
  function select(next: number) {
    if (!reducedMotion && leadCard.current && next !== step) {
      Flip.killFlipsOf(leadCard.current)
      flipState.current = Flip.getState(leadCard.current)
    }
    setScene((previous) => ({ step: next, replay: previous.replay + 1 }))
  }

  useSectionStory(ref, () => {}, {
    enter: () => {
      setScene((previous) => ({ step: 0, replay: previous.replay + 1 }))
      setActive(true)
    },
    leave: () => {
      setActive(false)
      flipState.current = null
    },
  })

  useGSAP(
    () => {
      const root = ref.current
      if (!root || reducedMotion || !active) return
      const q = <T extends Element = HTMLElement>(query: string) => root.querySelector<T>(query)
      const all = (query: string) => root.querySelectorAll(query)
      const timeline = gsap.timeline().timeScale(landingMotion.workflowPlaybackRate)
      const duration = landingMotion.workflowSceneSeconds[step]
      const progress = q('[data-workflow-progress]')
      if (progress)
        timeline.fromTo(progress, { scaleX: 0 }, { scaleX: 1, duration, ease: 'none' }, 0)
      if (flipState.current && leadCard.current) {
        Flip.from(flipState.current, {
          targets: leadCard.current,
          duration: 0.5 / landingMotion.workflowPlaybackRate,
          ease: 'power2.inOut',
        })
        flipState.current = null
      }
      pulseIcons(timeline, root, 0.4)
      let restoreText: (() => void) | undefined
      const cursor = q<SVGElement>('[data-scene-cursor]')
      const desktop = window.matchMedia('(min-width: 850px)').matches
      const moveCursor = (target: HTMLElement | null, at: number, first = false) => {
        if (!cursor || !desktop || !target) return
        const parent = cursor.parentElement!.getBoundingClientRect()
        const box = target.getBoundingClientRect()
        const x = box.right - parent.left - 27
        const y = box.top - parent.top + box.height / 2
        if (first)
          timeline.fromTo(
            cursor,
            { x: x + 35, y: y + 22, opacity: 0 },
            { x, y, opacity: 1, duration: 0.55, ease: 'power2.inOut' },
            at,
          )
        else timeline.to(cursor, { x, y, duration: 0.55, ease: 'power2.inOut' }, at)
      }
      if (step === 0) {
        timeline.from(
          all('[data-scene-row]'),
          { y: 10, opacity: 0.55, duration: 0.38, stagger: 0.13 },
          0.4,
        )
        timeline.from(q('[data-packet-label]'), { y: 3, opacity: 0, duration: 0.3 }, 1.2)
        timeline.fromTo(
          all('[data-sheet-row]'),
          { drawSVG: '0%' },
          { drawSVG: '100%', duration: 0.25, stagger: 0.15 },
          1.25,
        )
        timeline.fromTo(
          q('[data-source-glyph="1"]'),
          { scale: 1 },
          { scale: 1.13, duration: 0.24, repeat: 1, yoyo: true },
          5,
        )
        timeline.fromTo(
          q('[data-manual-plus]'),
          { rotation: 0, opacity: 1 },
          { rotation: 45, opacity: 0, duration: 0.35 },
          5.25,
        )
        const path = q<SVGPathElement>('[data-capture-path]')
        const packet = q('[data-capture-packet]')
        if (path && packet && desktop) {
          timeline.fromTo(path, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.7 }, 1.2)
          timeline.fromTo(packet, { opacity: 0 }, { opacity: 1, duration: 0.14 }, 1.3)
          timeline.to(
            packet,
            {
              motionPath: { path, align: path, alignOrigin: [0.5, 0.5] },
              duration: 0.85,
              ease: 'power2.inOut',
            },
            1.35,
          )
          timeline.to(packet, { opacity: 0, duration: 0.2 }, 2.2)
        }
        drawCheck(timeline, root, 1.75)
        if (leadCard.current)
          timeline.fromTo(
            leadCard.current,
            { scale: 0.96 },
            { scale: 1, duration: 0.55, ease: 'back.out(1.6)' },
            2.6,
          )
        restoreText = streamText(timeline, q('[data-lead-message]'), 2.7)
        timeline.fromTo(
          all('[data-supported]'),
          { opacity: 0.55 },
          { opacity: 1, scale: 1.07, duration: 0.22, repeat: 1, yoyo: true, stagger: 0.14 },
          5,
        )
      }
      if (step === 1) {
        const priya = q('[data-owner-row="0"]')
        moveCursor(q('[data-owner-row="1"]'), 0.4, true)
        moveCursor(priya, 1.15)
        if (cursor && desktop) {
          timeline.to(cursor, { scale: 0.8, duration: 0.1, repeat: 1, yoyo: true }, 1.73)
          timeline.to(cursor, { opacity: 0, duration: 0.25 }, 2.15)
        }
        timeline.fromTo(
          q('[data-owner-selected]'),
          { opacity: 0, scale: 0.92 },
          { opacity: 1, scale: 1, duration: 0.28 },
          1.8,
        )
        const landing = q('[data-assigned-owner] img')
        const origin = priya?.querySelector('img')
        if (landing && origin && desktop) {
          const a = origin.getBoundingClientRect()
          const b = landing.getBoundingClientRect()
          timeline.fromTo(
            landing,
            { x: a.left - b.left, y: a.top - b.top, opacity: 0 },
            {
              motionPath: {
                path: [
                  { x: a.left - b.left, y: a.top - b.top },
                  { x: (a.left - b.left) / 2, y: -28 },
                  { x: 0, y: 0 },
                ],
              },
              opacity: 1,
              duration: 0.7,
              ease: 'power2.inOut',
            },
            1.9,
          )
        }
        drawCheck(timeline, root, 2.35)
        timeline.fromTo(
          q('[data-stage-pill]'),
          { xPercent: 0 },
          { xPercent: 100, duration: 0.62, ease: 'back.out(1.6)' },
          3.25,
        )
        timeline.from(
          q('[data-priority]'),
          { opacity: 0, rotation: -5, y: 5, duration: 0.42, ease: 'back.out(2)' },
          4.2,
        )
      }
      if (step === 2) {
        timeline.fromTo(
          q('[data-activity-line]'),
          { drawSVG: '0%' },
          { drawSVG: '100%', duration: 1.2 },
          0.3,
        )
        timeline.from(
          all('[data-activity-item]'),
          { y: 8, opacity: 0, duration: 0.32, stagger: 0.42 },
          0.5,
        )
        restoreText = streamText(timeline, q('[data-note]'), 1.65)
        timeline.from(q('[data-calendar]'), { y: 12, opacity: 0, duration: 0.42 }, 2.7)
        timeline.fromTo(
          q('[data-thursday]'),
          { scale: 0.86 },
          { scale: 1, duration: 0.4, ease: 'back.out(2.3)' },
          3.15,
        )
        timeline.fromTo(
          q('[data-time-old]'),
          { yPercent: 0, opacity: 1 },
          { yPercent: -110, opacity: 0, duration: 0.35 },
          3.65,
        )
        timeline.fromTo(
          q('[data-time-new]'),
          { yPercent: 110, opacity: 0 },
          { yPercent: 0, opacity: 1, duration: 0.35 },
          3.65,
        )
        moveCursor(q('[data-schedule]'), 4.2, true)
        timeline.fromTo(
          q('[data-schedule]'),
          { scale: 1 },
          { scale: 0.95, repeat: 1, yoyo: true, duration: 0.12 },
          4.8,
        )
        if (cursor && desktop) timeline.to(cursor, { opacity: 0, duration: 0.2 }, 5)
        timeline.from(
          all('[data-scheduled], [data-follow-footer]'),
          { y: 8, opacity: 0, duration: 0.35 },
          5.02,
        )
        drawCheck(timeline, root, 5.05)
        timeline.fromTo(
          q('[data-follow-bell]'),
          { rotation: -13 },
          { rotation: 13, duration: 0.12, repeat: 3, yoyo: true, transformOrigin: '50% 25%' },
          5.55,
        )
        timeline.set(q('[data-follow-bell]'), { rotation: 0 }, 6.05)
      }
      timeline.call(() => select((step + 1) % steps.length), [], duration)
      const sync = () => timeline.paused(document.hidden)
      document.addEventListener('visibilitychange', sync)
      sync()
      return () => {
        restoreText?.()
        document.removeEventListener('visibilitychange', sync)
      }
    },
    { scope: ref, dependencies: [scene, active, reducedMotion], revertOnUpdate: true },
  )

  return (
    <div className={s.workflow} data-story-panel ref={ref}>
      <div
        className={s.tabs}
        role="tablist"
        aria-label="Lead workflow"
        onKeyDown={(event) => {
          const directions: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 }
          const offset = directions[event.key]
          if (offset === undefined && event.key !== 'Home' && event.key !== 'End') return
          event.preventDefault()
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? steps.length - 1
                : (step + offset + steps.length) % steps.length
          select(next)
          tabRefs.current[next]?.focus()
        }}
      >
        {steps.map((item, index) => (
          <button
            type="button"
            key={item.title}
            ref={(node) => {
              tabRefs.current[index] = node
            }}
            id={id + '-tab-' + index}
            role="tab"
            aria-selected={step === index}
            aria-controls={id + '-panel'}
            tabIndex={step === index ? 0 : -1}
            onClick={() => select(index)}
          >
            <small>0{index + 1}</small>
            <strong>{item.title}</strong>
            <span>{item.copy}</span>
            {step === index && <i aria-hidden="true" data-workflow-progress />}
          </button>
        ))}
      </div>
      <div
        className={s.scene}
        data-workflow-step={step}
        id={id + '-panel'}
        role="tabpanel"
        aria-labelledby={id + '-tab-' + step}
        tabIndex={0}
      >
        <article ref={leadCard} className={s.leadCard} data-assigned={step > 0 || undefined}>
          <div className={s.eyebrow}>
            <StoryIcon icon={IdentificationBadge} /> Sample lead
          </div>
          <div className={s.leadIdentity}>
            <StoryAvatar photo={lead.photo} size={54} />
            <div>
              <strong>{lead.name}</strong>
              <small>
                {lead.company} · {lead.city}
              </small>
            </div>
          </div>
          <div className={s.leadMessage}>
            <span className="sr-only">{lead.message}</span>
            <span data-lead-message aria-hidden="true">
              {lead.message}
            </span>
          </div>
          <div className={s.leadMeta}>
            <span className={s.chip}>
              <Table weight="duotone" size={16} /> Google Sheets
            </span>
            <time>Today, 11:30 AM</time>
          </div>
          {step > 0 && (
            <div className={s.assignedOwner} data-assigned-owner>
              <StoryAvatar photo={owner.photo} />
              <div>
                <small>Owner</small>
                <strong>
                  {owner.name} · {owner.role}
                </strong>
              </div>
              <span className={s.chip}>{step === 1 ? 'Contacted' : 'Follow-up'}</span>
              {step === 1 && (
                <span className={s.assignedStatus}>
                  <StoryCheck /> Assigned
                </span>
              )}
            </div>
          )}
          {step === 2 && (
            <div className={s.followFooter} data-follow-footer>
              <CalendarCheck weight="duotone" size={20} /> Walkthrough call, Thursday 11:00 AM
            </div>
          )}
        </article>
        <div className={s.sceneRight} key={step}>
          {step === 0 ? <Capture /> : step === 1 ? <Assign /> : <FollowUp />}
        </div>
        {step === 0 && (
          <svg className={s.captureConnector} viewBox="0 0 130 100" aria-hidden="true">
            <path
              data-capture-path
              d="M122 18C81 18 99 77 8 78"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="4 5"
            />
            <circle data-capture-packet r="4" fill="currentColor" />
          </svg>
        )}
      </div>
    </div>
  )
}
