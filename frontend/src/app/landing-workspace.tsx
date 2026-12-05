'use client'

import { useRef } from 'react'
import {
  BellRinging,
  CalendarCheck,
  ChartLineUp,
  ChatTeardropText,
  Funnel,
  IdentificationBadge,
  Kanban,
  Lightning,
  LockKey,
  LockKeyOpen,
  Notebook,
  PlugsConnected,
  Stack,
} from '@phosphor-icons/react'
import { Flip, gsap, SplitText } from '../components/landing/gsap'
import { landingMotion } from '../components/landing/motion-config'
import { useSectionStory } from '../components/landing/use-section-story'
import { pipelineStages, sampleFollowUpsDue } from './landing-data'
import { sampleOwners, StoryAvatar, StoryIcon } from './landing-story-parts'
import { pulseIcons } from './landing-story-timelines'
import s from './landing-workspace.module.css'

const captions = [
  'New enquiry arrives',
  'Priya Shah owns it',
  'Notes and WhatsApp stay together',
  'Next action is due',
]
const capabilities = [
  { title: 'Lead sources', copy: 'Sheets, Meta and manual entry', node: 0 },
  { title: 'Ownership', copy: 'An owner for each lead', node: 1 },
  { title: 'Activity', copy: 'Notes and inbox conversations', node: 1 },
  { title: 'Pipeline', copy: 'Stages and lead analytics', node: 2 },
]
const totalLeads = pipelineStages.reduce((sum, stage) => sum + stage.count, 0)

function Faces({ markers = false }: { markers?: boolean }) {
  return (
    <div className={s.faces}>
      {sampleOwners.map((person, index) => (
        <span key={person.name} data-face={markers ? index : undefined}>
          <StoryAvatar photo={person.photo} size={30} />
        </span>
      ))}
    </div>
  )
}

function MiniScene({ index }: { index: number }) {
  if (index === 0)
    return (
      <div className={s.miniScene}>
        <div className={s.miniTop}>
          <StoryIcon icon={PlugsConnected} />
          <span className={s.miniChip}>
            +<b data-mini-count>3</b> today
          </span>
        </div>
        <div className={s.sourceMini}>
          <span data-plug>
            <svg viewBox="0 0 20 20" width="20" aria-hidden="true">
              <path d="M2 10h6m0-4v8h4V6Z" stroke="currentColor" fill="none" strokeWidth="1.5" />
            </svg>
          </span>
          <Lightning data-spark weight="duotone" size={15} />
          <span data-plug>
            <svg viewBox="0 0 20 20" width="20" aria-hidden="true">
              <path d="M18 10h-6m0-4v8H8V6Z" stroke="currentColor" fill="none" strokeWidth="1.5" />
            </svg>
          </span>
          <div className={s.miniDots}>
            <i data-mini-dot />
            <i data-mini-dot />
            <i data-mini-dot />
          </div>
          <Funnel weight="duotone" size={20} />
        </div>
      </div>
    )
  if (index === 1)
    return (
      <div className={s.miniScene}>
        <div className={s.miniTop}>
          <StoryIcon icon={IdentificationBadge} />
          <span className={s.miniChip} data-owner-chip>
            Owner
          </span>
        </div>
        <div className={s.miniBottom}>
          <Faces markers />
          <span className={s.lockSwap}>
            <LockKeyOpen weight="duotone" data-open-lock size={20} />
            <LockKey weight="duotone" data-closed-lock size={20} />
          </span>
        </div>
      </div>
    )
  if (index === 2)
    return (
      <div className={s.miniScene}>
        <div className={s.miniTop}>
          <StoryIcon icon={Notebook} />
          <div className={s.noteLines} aria-hidden="true">
            <i data-note-line />
            <i data-note-line />
            <i data-note-line />
          </div>
        </div>
        <div className={s.miniBottom}>
          <span className={s.chatBadge} data-chat>
            <ChatTeardropText weight="duotone" size={19} />
            <i />
            <i />
            <i />
          </span>
          <span data-unread className={s.miniChip}>
            2 unread
          </span>
        </div>
      </div>
    )
  return (
    <div className={s.miniScene}>
      <div className={s.miniTop}>
        <StoryIcon icon={Kanban} />
        <span className={s.miniChip} data-pipe-label>
          Follow-up
        </span>
      </div>
      <div className={s.miniBottom}>
        <div className={s.miniKanban}>
          <span data-column />
          <span data-column />
          <span data-column>
            <i data-pipe-dot />
          </span>
        </div>
        <div className={s.miniChart}>
          <i />
          <i />
          <i />
          <ChartLineUp weight="duotone" size={17} />
        </div>
      </div>
    </div>
  )
}

function createMini(card: HTMLElement, index: number) {
  const tl = gsap.timeline({ paused: true, repeat: -1 }).timeScale(landingMotion.workspacePlaybackRate)
  const q = (selector: string) => card.querySelector<HTMLElement>(selector)!
  const all = (selector: string) => card.querySelectorAll(selector)
  pulseIcons(tl, card, 0)
  const restores: Array<() => void> = []
  if (index === 0) {
    tl.fromTo(all('[data-plug]'), { x: (i: number) => (i ? 5 : -5) }, { x: 0, duration: 0.55 }, 0.2)
    tl.fromTo(
      q('[data-spark]'),
      { scale: 0.4, opacity: 0 },
      { scale: 1, opacity: 1, duration: 0.18, repeat: 1, yoyo: true },
      0.7,
    )
    tl.fromTo(
      all('[data-mini-dot]'),
      { x: -17, opacity: 0.35 },
      { x: 10, opacity: 1, duration: 0.5, stagger: 0.18 },
      1,
    )
    const count = q('[data-mini-count]')
    const value = { amount: 0 }
    tl.fromTo(
      value,
      { amount: 0 },
      {
        amount: 3,
        duration: 0.85,
        onUpdate: () => {
          count.textContent = String(Math.round(value.amount))
        },
      },
      1.5,
    )
    restores.push(() => {
      count.textContent = '3'
    })
  }
  if (index === 1) {
    const faces = Array.from(card.querySelectorAll<HTMLElement>('[data-face]'))
    faces.forEach((face, i) =>
      tl.fromTo(
        face,
        { scale: 1 },
        { scale: 1.18, duration: 0.3, repeat: 1, yoyo: true },
        0.25 + i * 0.38,
      ),
    )
    tl.fromTo(
      q('[data-owner-chip]'),
      { y: 7, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.35 },
      1.55,
    )
    tl.fromTo(q('[data-open-lock]'), { opacity: 1 }, { opacity: 0, duration: 0.25 }, 2)
    tl.fromTo(q('[data-closed-lock]'), { opacity: 0 }, { opacity: 1, duration: 0.25 }, 2)
  }
  if (index === 2) {
    tl.fromTo(
      all('[data-note-line]'),
      { scaleX: 0, transformOrigin: 'left center' },
      { scaleX: 1, duration: 0.43, stagger: 0.24 },
      0.25,
    )
    tl.fromTo(
      q('[data-chat]'),
      { scale: 0.75, opacity: 0 },
      { scale: 1, opacity: 1, duration: 0.38, ease: 'back.out(2)' },
      1.15,
    )
    tl.fromTo(
      all('[data-chat] i'),
      { y: 0 },
      { y: -3, duration: 0.18, repeat: 4, yoyo: true, stagger: 0.07 },
      1.45,
    )
    const unread = q('[data-unread]')
    tl.call(
      () => {
        unread.textContent = '1 unread'
      },
      [],
      1.6,
    )
    tl.call(
      () => {
        unread.textContent = '2 unread'
      },
      [],
      2.15,
    )
    tl.to(unread, { opacity: 0, duration: 0.3 }, 2.8)
    restores.push(() => {
      unread.textContent = '2 unread'
    })
  }
  if (index === 3) {
    const dot = q('[data-pipe-dot]')
    const columns = Array.from(card.querySelectorAll<HTMLElement>('[data-column]'))
    const label = q('[data-pipe-label]')
    let flight: gsap.core.Timeline | undefined
    const move = (position: number) => {
      const state = Flip.getState(dot)
      columns[position].append(dot)
      flight = Flip.from(state, { duration: 0.45, ease: 'back.out(1.35)' })
      label.textContent = pipelineStages[position].label
    }
    tl.call(() => move(0), [], 0.08)
    tl.call(() => move(1), [], 0.9)
    tl.call(() => move(2), [], 1.75)
    tl.fromTo(
      all('.' + s.miniChart + ' i'),
      { scaleY: 0, transformOrigin: 'center bottom' },
      { scaleY: 1, duration: 0.5, stagger: 0.13 },
      2.05,
    )
    restores.push(() => {
      flight?.revert()
      columns[2].append(dot)
      label.textContent = 'Follow-up'
    })
  }
  tl.to({}, { duration: 0.01 }, landingMotion.workspaceCardSeconds - 0.01)
  return { tl, restore: () => restores.forEach((callback) => callback()) }
}

export function LandingWorkspace() {
  const ref = useRef<HTMLDivElement>(null)
  const controls = useRef<{ start: () => void; stop: () => void } | null>(null)

  useSectionStory(
    ref,
    (root, entry) => {
      const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-capability]'))
      const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-workspace-node]'))
      const mini = cards.map(createMini)
      function settle(index: number) {
        const { tl, restore } = mini[index]
        tl.pause(landingMotion.workspaceCardSeconds - 0.02, true)
        restore()
      }
      mini.forEach((_, index) => settle(index))
      const diagram = gsap.timeline({ paused: true, repeat: -1 }).timeScale(landingMotion.workspacePlaybackRate)
      const captionNodes = Array.from(root.querySelectorAll<HTMLElement>('[data-caption]'))
      const split = captionNodes.map((node) => SplitText.create(node, { type: 'lines' }))
      const spotlight = gsap.timeline({ paused: true, repeat: -1 }).timeScale(landingMotion.workspacePlaybackRate)
      let selected = -1
      let inView = false
      function activate(index: number) {
        if (selected >= 0) settle(selected)
        selected = index
        cards.forEach((card, position) =>
          card.toggleAttribute('data-spotlight', position === index),
        )
        nodes.forEach((node, position) =>
          node.toggleAttribute('data-lit', position === capabilities[index].node),
        )
        mini[index].tl.restart().paused(document.hidden)
      }
      cards.forEach((_, index) =>
        spotlight.call(() => activate(index), [], index * landingMotion.workspaceSpotlightSeconds),
      )
      spotlight.to(
        {},
        { duration: 0.01 },
        cards.length * landingMotion.workspaceSpotlightSeconds - 0.01,
      )
      entry.timeScale(landingMotion.workspacePlaybackRate).fromTo(
        cards,
        { y: 12, scale: 0.985 },
        { y: 0, scale: 1, duration: 0.7, stagger: 0.12, ease: 'expo.out' },
      )
      const diagramSurface = root.querySelector('.' + s.diagram)
      if (diagramSurface) pulseIcons(diagram, diagramSurface, 0)
      const paths = root.querySelectorAll<SVGPathElement>('[data-workspace-path]')
      const packets = root.querySelectorAll<SVGCircleElement>('[data-workspace-packet]')
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i]
        const packet = packets[i]
        diagram.fromTo(path, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.55 }, i * 0.2)
        diagram.fromTo(
          packet,
          { opacity: 0 },
          { opacity: 1, duration: 0.15 },
          0.35 + i * landingMotion.workspaceHopSeconds,
        )
        diagram.to(
          packet,
          {
            motionPath: { path, align: path, alignOrigin: [0.5, 0.5] },
            duration: landingMotion.workspaceHopSeconds,
            ease: 'none',
          },
          0.35 + i * landingMotion.workspaceHopSeconds,
        )
        diagram.to(
          packet,
          { opacity: 0, duration: 0.2 },
          0.35 + (i + 1) * landingMotion.workspaceHopSeconds,
        )
      }
      captionNodes.forEach((node, index) => {
        const at = index * (landingMotion.workspaceDiagramSeconds / captions.length)
        if (index > 0) diagram.fromTo(node, { opacity: 0 }, { opacity: 1, duration: 0.26 }, at)
        diagram.fromTo(split[index].lines, { y: 7 }, { y: 0, duration: 0.35 }, at)
        diagram.to(
          node,
          { opacity: 0, duration: 0.24 },
          at + landingMotion.workspaceDiagramSeconds / captions.length - 0.24,
        )
      })
      const count = root.querySelector('[data-workspace-count]')!
      const value = { count: 0 }
      diagram.fromTo(
        value,
        { count: 0 },
        {
          count: totalLeads,
          duration: 0.75,
          onUpdate: () => {
            count.textContent = String(Math.round(value.count))
          },
        },
        3.1,
      )
      diagram.fromTo(
        root.querySelector('[data-workspace-bell]'),
        { rotation: -12 },
        { rotation: 12, duration: 0.11, repeat: 3, yoyo: true },
        6.5,
      )
      diagram.set(root.querySelector('[data-workspace-bell]'), { rotation: 0 }, 7)
      controls.current = {
        start() {
          inView = true
          activate(0)
          diagram.restart().paused(document.hidden)
          spotlight.restart().paused(document.hidden)
        },
        stop() {
          inView = false
          diagram.pause(0, true)
          spotlight.pause(0, true)
          if (selected >= 0) settle(selected)
          selected = -1
          cards.forEach((card) => card.removeAttribute('data-spotlight'))
          nodes.forEach((node) => node.removeAttribute('data-lit'))
        },
      }
      function visibility() {
        if (!inView) return
        diagram.paused(document.hidden)
        spotlight.paused(document.hidden)
        if (selected >= 0) mini[selected].tl.paused(document.hidden)
      }
      document.addEventListener('visibilitychange', visibility)
      return () => {
        controls.current?.stop()
        controls.current = null
        document.removeEventListener('visibilitychange', visibility)
        mini.forEach(({ restore }) => restore())
        split.forEach((instance) => instance.revert())
        count.textContent = String(totalLeads)
      }
    },
    { enter: () => controls.current?.start(), leave: () => controls.current?.stop() },
  )

  return (
    <div className={s.workspace} ref={ref}>
      <div className={s.workspaceTop}>
        <div>
          <h2>One workspace from intake to action.</h2>
          <p>
            Connect lead sources, keep conversations close, and choose who can access each client
            workspace.
          </p>
        </div>
        <div className={s.diagram}>
          <div className={s.nodes}>
            <svg className={s.diagramPaths} viewBox="0 0 100 244" aria-hidden="true">
              <path data-workspace-path d="M50 56v37" />
              <path d="m46 87 4 6 4-6" />
              <path data-workspace-path d="M50 149v37" />
              <path d="m46 180 4 6 4-6" />
              <circle data-workspace-packet cx="50" cy="56" r="2.2" />
              <circle data-workspace-packet cx="50" cy="149" r="2.2" />
            </svg>
            <div className={s.node} data-workspace-node>
              <StoryIcon icon={PlugsConnected} />
              <div>
                <strong>Lead sources</strong>
                <small>Sheets, Meta and manual</small>
              </div>
              <span className={s.nodeDots} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </div>
            <div className={s.node} data-workspace-node>
              <StoryIcon icon={Stack} />
              <div>
                <strong>Lead workspace</strong>
                <small>
                  <b data-workspace-count>{totalLeads}</b> leads
                </small>
              </div>
              <Faces />
            </div>
            <div className={s.node} data-workspace-node>
              <StoryIcon icon={CalendarCheck} />
              <div>
                <strong>Next action due</strong>
                <small>{sampleFollowUpsDue} due today</small>
              </div>
              <BellRinging data-workspace-bell weight="duotone" size={22} aria-hidden="true" />
            </div>
          </div>
          <div className={s.caption}>
            {captions.map((caption, index) => (
              <span key={caption} data-caption aria-hidden={index !== 0 || undefined}>
                {caption}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className={s.capabilities}>
        {capabilities.map(({ title, copy }, index) => (
          <article className={s.capability} data-capability key={title}>
            <MiniScene index={index} />
            <h3>{title}</h3>
            <p>{copy}</p>
          </article>
        ))}
      </div>
    </div>
  )
}
