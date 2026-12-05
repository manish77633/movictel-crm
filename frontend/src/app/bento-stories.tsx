'use client'

import { useRef, type ReactNode } from 'react'
import { gsap } from '../components/landing/gsap'
import { landingMotion } from '../components/landing/motion-config'
import { useSectionStory } from '../components/landing/use-section-story'
import s from './landing.module.css'

type Story = 'capture' | 'reminder' | 'reply' | 'pipeline'

function storyFor(card: HTMLElement, kind: Story, loop: gsap.core.Timeline) {
  const all = (name: string) => card.querySelectorAll<HTMLElement>(`[data-beat="${name}"]`)
  const reveal = (name: string, when: number, y = 8) => {
    const nodes = all(name)
    if (nodes.length)
      loop.fromTo(
        nodes,
        { autoAlpha: 0, y },
        { autoAlpha: 1, y: 0, duration: 0.35, ease: 'power2.out' },
        when,
      )
  }
  if (kind === 'capture') {
    all('sync-row').forEach((row, index) => {
      const when = index * 0.7
      const ring = row.querySelector('[data-sync-ring]')
      const check = row.querySelector('[data-sync-check]')
      const spinner = row.querySelector('[data-sync-spinner]')
      const completed = row.querySelector('[data-sync-complete]')
      loop.fromTo(
        row.firstElementChild,
        { scale: 1 },
        { scale: 1.14, duration: 0.24, repeat: 1, yoyo: true },
        when,
      )
      loop.fromTo(ring, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.65, ease: 'none' }, when)
      loop.fromTo(
        spinner,
        { rotation: 0, autoAlpha: 1, svgOrigin: '11 11' },
        { rotation: 300, duration: 0.6 },
        when,
      )
      loop.to(spinner, { autoAlpha: 0, duration: 0.1 }, when + 0.56)
      loop.fromTo(
        completed,
        { autoAlpha: 0 },
        { autoAlpha: 1, duration: 0.22 },
        when + 0.62,
      )
      loop.fromTo(ring, { autoAlpha: 1 }, { autoAlpha: 0, duration: 0.18 }, when + 0.65)
      loop.fromTo(check, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.3 }, when + 0.63)
    })
    reveal('result', 2.1)
    loop.fromTo(all('token'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.15 }, 2.2)
    loop.to(
      all('token'),
      {
        motionPath: {
          path: [
            { x: 0, y: 0 },
            { x: 46, y: -35 },
            { x: 110, y: -58 },
          ],
          curviness: 1.5,
        },
        duration: 0.75,
        ease: 'power2.inOut',
      },
      2.25,
    )
    loop.to(all('token'), { autoAlpha: 0, duration: 0.16 }, 2.9)
  }
  if (kind === 'reminder') {
    loop.fromTo(
      all('old-time'),
      { yPercent: 0, autoAlpha: 1 },
      { yPercent: -110, autoAlpha: 0, duration: 0.35 },
      0.45,
    )
    loop.fromTo(
      all('new-time'),
      { yPercent: 110, autoAlpha: 0 },
      { yPercent: 0, autoAlpha: 1, duration: 0.42 },
      0.45,
    )
    loop.fromTo(
      all('owner'),
      { scale: 0.7, autoAlpha: 0 },
      { scale: 1, autoAlpha: 1, ease: 'elastic.out(1,.55)', duration: 0.72 },
      0.85,
    )
    loop.fromTo(
      all('bell'),
      { rotation: -12 },
      { rotation: 12, repeat: 5, yoyo: true, duration: 0.09, transformOrigin: '50% 20%' },
      1.3,
    )
    loop.fromTo(
      card.querySelector('[data-reminder-ring]'),
      { drawSVG: '0%' },
      { drawSVG: '100%', duration: 0.85 },
      1.45,
    )
    loop.fromTo(
      all('day-dot'),
      { x: -22 },
      {
        motionPath: {
          path: [
            { x: -22, y: 0 },
            { x: -11, y: -12 },
            { x: 0, y: 0 },
          ],
        },
        duration: 0.65,
      },
      1.65,
    )
    reveal('result', 2.35)
  }
  if (kind === 'reply') {
    loop.fromTo(all('typing'), { autoAlpha: 1 }, { autoAlpha: 0, duration: 0.22 }, 0.75)
    loop.fromTo(
      all('typing-dot'),
      { y: 0 },
      { y: -3, yoyo: true, repeat: 3, duration: 0.14, stagger: 0.09 },
      0.05,
    )
    loop.fromTo(
      all('incoming'),
      { scale: 0.9, autoAlpha: 0, x: -10 },
      { scale: 1, x: 0, autoAlpha: 1, duration: 0.35, transformOrigin: 'left center' },
      0.8,
    )
    reveal('context', 1.15)
    reveal('composer', 1.45)
    const text = all('draft')[0]
    const copy = text.textContent ?? ''
    const progress = { letters: 0 }
    loop.fromTo(
      progress,
      { letters: 0 },
      {
        letters: copy.length,
        duration: copy.length / 35,
        ease: 'none',
        onUpdate: () => {
          text.textContent = copy.slice(0, Math.round(progress.letters))
        },
      },
      1.55,
    )
    loop.to(all('composer'), { autoAlpha: 0, duration: 0.18 }, 2.7)
    reveal('sent', 2.85)
    reveal('tick', 3.15, 0)
    reveal('double-tick', 3.45, 0)
    reveal('read-tick', 3.75, 0)
    return () => {
      text.textContent = copy
    }
  }
  if (kind === 'pipeline') {
    const number = all('total')[0]
    const target = Number(number.textContent)
    const total = { value: 0 }
    loop.fromTo(
      total,
      { value: 0 },
      {
        value: target,
        duration: 1.15,
        ease: 'expo.out',
        onUpdate: () => {
          number.textContent = String(Math.round(total.value))
        },
      },
      0,
    )
    loop.fromTo(
      all('segment'),
      { scaleX: 0, transformOrigin: 'left center' },
      { scaleX: 1, duration: 0.45, stagger: 0.23 },
      0.25,
    )
    reveal('token', 1.55, 0)
    const travel = (all('segment')[0].parentElement?.clientWidth ?? 240) - 15
    loop.fromTo(
      all('token'),
      { x: 0, y: 0 },
      {
        motionPath: {
          path: [
            { x: 0, y: 0 },
            { x: travel * 0.5, y: -14 },
            { x: travel, y: 0 },
          ],
        },
        duration: 0.68,
      },
      1.65,
    )
    loop.to(all('token'), { autoAlpha: 0, duration: 0.2 }, 2.45)
    const first = all('new-count')[0]
    const last = all('converted-count')[0]
    const initialFirst = first.textContent
    const initialLast = last.textContent
    const reset = () => {
      number.textContent = String(target)
      first.textContent = initialFirst
      last.textContent = initialLast
    }
    loop.call(
      () => {
        first.textContent = initialFirst
        last.textContent = initialLast
      },
      [],
      0,
    )
    loop.call(
      () => {
        first.textContent = '9'
        last.textContent = '3'
      },
      [],
      2.35,
    )
    loop.fromTo(
      all('burst'),
      { scale: 0.55, autoAlpha: 0.9 },
      { scale: 1.65, autoAlpha: 0, duration: 0.5 },
      2.35,
    )
    loop.fromTo(
      all('converted-count'),
      { scale: 0.8 },
      { scale: 1, duration: 0.4, ease: 'back.out(3)' },
      2.35,
    )
    return reset
  }
}

export function BentoStory({ kind, children }: { kind: Story; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  const loop = useRef<gsap.core.Timeline | null>(null)

  useSectionStory(
    ref,
    (card, entry) => {
      const ambient = gsap.timeline({
        paused: true,
        repeat: -1,
        repeatDelay: landingMotion.bentoRepeatDelay,
      })
      loop.current = ambient
      card.setAttribute('data-bento-motion', '')
      const cleanup = storyFor(card, kind, ambient)
      ambient.progress(0)
      const index = ['capture', 'reminder', 'reply', 'pipeline'].indexOf(kind)
      entry.fromTo(
        card,
        { y: 12, scale: 0.985 },
        { y: 0, scale: 1, duration: 0.72, ease: 'expo.out' },
        index * 0.15,
      )
      entry.call(() => ambient.restart(), [], index * 0.15 + 0.22)

      const art = card.firstElementChild
      const tilt = (event: PointerEvent) => {
        if (event.pointerType === 'touch' || !(art instanceof HTMLElement)) return
        const bounds = card.getBoundingClientRect()
        const x = (event.clientX - bounds.left) / bounds.width
        const y = (event.clientY - bounds.top) / bounds.height
        art.style.setProperty('--tilt-x', 4 - y * 8 + 'deg')
        art.style.setProperty('--tilt-y', x * 8 - 4 + 'deg')
        art.style.setProperty('--glare-x', x * 100 + '%')
      }
      const clear = () => {
        if (!(art instanceof HTMLElement)) return
        for (const name of ['--tilt-x', '--tilt-y', '--glare-x']) art.style.removeProperty(name)
      }
      card.addEventListener('pointermove', tilt)
      card.addEventListener('pointerleave', clear)
      const visibility = () => {
        if (document.hidden) ambient.pause()
        else if (card.hasAttribute('data-story-active') && entry.time() >= index * 0.15 + 0.22)
          ambient.resume()
      }
      document.addEventListener('visibilitychange', visibility)
      return () => {
        cleanup?.()
        card.removeAttribute('data-bento-motion')
        clear()
        card.removeEventListener('pointermove', tilt)
        card.removeEventListener('pointerleave', clear)
        document.removeEventListener('visibilitychange', visibility)
        loop.current = null
      }
    },
    {
      leave: () => {
        loop.current?.pause(0)
      },
    },
  )

  return (
    <article ref={ref} className={s.feature} data-dark={kind === 'pipeline' || undefined}>
      {children}
    </article>
  )
}
