'use client'

import { useRef, type ReactNode } from 'react'
import { gsap } from '../components/landing/gsap'
import { landingMotion } from '../components/landing/motion-config'
import { landingScrollVelocity } from '../components/landing/smooth-scroll'
import { useSectionStory } from '../components/landing/use-section-story'
import s from './landing.module.css'

export function LeadWheel({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const playing = useRef(false)
  const stopStories = useRef<(() => void) | null>(null)

  useSectionStory(
    ref,
    (stage, entry) => {
      const cards = Array.from(stage.querySelectorAll<HTMLElement>('article'))
      const stories = cards.map((card) => {
        const story = gsap.timeline({ paused: true })
        const beats = card.querySelectorAll('[data-wheel-beat]')
        const ring = card.querySelector('[data-wheel-avatar]')
        gsap.set(beats, { autoAlpha: 0, y: 5 })
        if (ring)
          story.fromTo(
            ring,
            { scale: 1 },
            { scale: 1.18, duration: 0.22, repeat: 1, yoyo: true },
            0,
          )
        const check = card.querySelector('[data-wheel-check] path')
        const typing = card.querySelectorAll('[data-wheel-beat] span i')
        if (typing.length) {
          story.fromTo(
            typing,
            { y: 0 },
            { y: -3, repeat: 3, yoyo: true, duration: 0.13, stagger: 0.1 },
            0.1,
          )
          const bubble = card.querySelector('[data-wheel-bubble]')
          if (bubble) {
            story.to(bubble, { autoAlpha: 0, y: 5, duration: 0.15 }, 0)
            story.to(bubble, { autoAlpha: 1, y: 0, duration: 0.35 }, 1.05)
          }
        }
        beats.forEach((beat, index) => {
          story.to(beat, { autoAlpha: 1, y: 0, duration: 0.22 }, index * 1.05)
          if (index < beats.length - 1)
            story.to(beat, { autoAlpha: 0, y: -4, duration: 0.18 }, (index + 1) * 1.05 - 0.18)
        })
        if (check)
          story.fromTo(
            check,
            { drawSVG: '0%' },
            { drawSVG: '100%', duration: 0.35 },
            Math.max(0, beats.length - 1) * 1.05,
          )
        return story
      })
      const radius = landingMotion.wheelRadius
      const fan = { value: 1 }
      let spacing = 0
      let angle = 0
      let speed = 1
      let boost = 0
      let momentum = 0
      let hover = false
      let pointer: { id: number; x: number; time: number } | undefined
      let current = -1
      stopStories.current = () => {
        stories.forEach((story) => story.pause(0))
        if (current >= 0) cards[current].removeAttribute('data-centered')
        current = -1
      }

      function draw() {
        const wrap = gsap.utils.wrap((-spacing * cards.length) / 2, (spacing * cards.length) / 2)
        let next = -1
        cards.forEach((card, index) => {
          const a = wrap(index * spacing + angle + fan.value * (spacing * 2 + index * 0.027))
          const x = radius * Math.sin(a)
          const y = radius * (1 - Math.cos(a))
          const deg = (a * 180) / Math.PI
          card.style.transform = `translate3d(${x}px,${y}px,0) rotateZ(${deg}deg) rotateY(${deg * -0.35}deg) scale(${1 - Math.min(Math.abs(x) / 2400, 0.08)})`
          card.style.opacity = String(1 - Math.min(Math.abs(x) / 1500, 0.6))
          if (Math.abs(a) < spacing / 2) next = index
        })
        if (next === current) return
        if (current >= 0) {
          cards[current].removeAttribute('data-centered')
          stories[current].pause(0)
        }
        current = next
        if (next >= 0 && playing.current) {
          cards[next].setAttribute('data-centered', '')
          stories[next].restart()
        }
      }
      function resize() {
        spacing = (cards[0].offsetWidth + landingMotion.wheelGap) / radius
        draw()
      }
      function tick(_time: number, delta: number) {
        if (!playing.current || document.hidden) return
        const frame = Math.min(delta, 32) / 1000
        speed += ((hover || pointer ? 0 : 1) - speed) * Math.min(frame * 9, 1)
        if (!pointer) {
          boost +=
            ((hover ? 0 : Math.min(Math.abs(landingScrollVelocity), 60) * 0.0014) - boost) *
            Math.min(frame * 4, 1)
          momentum *= Math.exp(-frame * 3)
        }
        if (!pointer)
          angle +=
            (momentum - ((landingMotion.wheelDegreesPerSecond * Math.PI) / 180 + boost) * speed) *
            frame
        draw()
      }
      const enter = () => {
        hover = true
      }
      const leave = () => {
        hover = false
      }
      const press = (event: PointerEvent) => {
        if (
          event.button !== 0 ||
          !window.matchMedia('(pointer: fine) and (min-width: 800px)').matches
        )
          return
        pointer = { id: event.pointerId, x: event.clientX, time: event.timeStamp }
        momentum = 0
        stage.setPointerCapture(event.pointerId)
      }
      const move = (event: PointerEvent) => {
        if (!pointer || event.pointerId !== pointer.id) return
        const shift = (event.clientX - pointer.x) / radius
        angle += shift
        momentum = gsap.utils.clamp(
          -1.4,
          1.4,
          shift / Math.max((event.timeStamp - pointer.time) / 1000, 0.008),
        )
        pointer = { id: event.pointerId, x: event.clientX, time: event.timeStamp }
        draw()
      }
      const release = (event: PointerEvent) => {
        if (pointer?.id !== event.pointerId) return
        if (event.timeStamp - pointer.time > 90) momentum = 0
        pointer = undefined
      }
      const keyboard = (event: KeyboardEvent) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        angle += event.key === 'ArrowLeft' ? spacing : -spacing
        draw()
      }
      stage.setAttribute('data-wheel-motion', '')
      const observer = new ResizeObserver(resize)
      observer.observe(stage)
      resize()
      entry.fromTo(
        fan,
        { value: 1 },
        { value: 0, duration: 1.25, ease: 'expo.out', onUpdate: draw },
      )
      gsap.ticker.add(tick)
      stage.addEventListener('pointerenter', enter)
      stage.addEventListener('pointerleave', leave)
      stage.addEventListener('pointerdown', press)
      stage.addEventListener('pointermove', move)
      stage.addEventListener('pointerup', release)
      stage.addEventListener('lostpointercapture', release)
      stage.addEventListener('focusin', enter)
      stage.addEventListener('focusout', leave)
      stage.addEventListener('keydown', keyboard)
      return () => {
        observer.disconnect()
        stopStories.current = null
        gsap.ticker.remove(tick)
        stage.removeAttribute('data-wheel-motion')
        stage.removeEventListener('pointerenter', enter)
        stage.removeEventListener('pointerleave', leave)
        stage.removeEventListener('pointerdown', press)
        stage.removeEventListener('pointermove', move)
        stage.removeEventListener('pointerup', release)
        stage.removeEventListener('lostpointercapture', release)
        stage.removeEventListener('focusin', enter)
        stage.removeEventListener('focusout', leave)
        stage.removeEventListener('keydown', keyboard)
        cards.forEach((card) => {
          card.removeAttribute('data-centered')
          card.style.removeProperty('transform')
          card.style.removeProperty('opacity')
        })
      }
    },
    {
      enter: () => {
        playing.current = true
      },
      leave: () => {
        playing.current = false
        stopStories.current?.()
      },
    },
  )

  return (
    <div ref={ref} className={s.events} tabIndex={0} role="region" aria-label="Sample lead events">
      {children}
    </div>
  )
}
