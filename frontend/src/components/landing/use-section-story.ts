'use client'

import type { RefObject } from 'react'
import { gsap, ScrollTrigger, useGSAP } from './gsap'
import { landingMotion } from './motion-config'
import { useReducedMotion } from './use-reduced-motion'

type StoryOptions = {
  start?: string
  end?: string
  enter?: () => void
  leave?: () => void
  playInitially?: boolean
}

export function sectionStory(
  trigger: Element,
  timeline: gsap.core.Timeline,
  options: StoryOptions = {},
) {
  function restart() {
    trigger.setAttribute('data-story-active', 'true')
    timeline.restart(true)
    options.enter?.()
  }
  function reset() {
    trigger.removeAttribute('data-story-active')
    timeline.pause(0, true)
    options.leave?.()
  }
  const observer = ScrollTrigger.create({
    trigger,
    start: options.start ?? landingMotion.storyStart,
    end: options.end ?? landingMotion.storyEnd,
    onEnter: restart,
    onEnterBack: restart,
    onLeave: reset,
    onLeaveBack: reset,
  })
  if (
    !trigger.hasAttribute('data-story-active') &&
    (observer.isActive || (options.playInitially && ScrollTrigger.isInViewport(trigger)))
  )
    restart()
  return observer
}

export function useSectionStory<T extends HTMLElement>(
  ref: RefObject<T | null>,
  buildTimeline: (element: T, timeline: gsap.core.Timeline) => void | (() => void),
  options: StoryOptions = {},
) {
  const reducedMotion = useReducedMotion()
  useGSAP(
    () => {
      const element = ref.current
      if (!element || reducedMotion) return
      const timeline = gsap.timeline({ paused: true })
      const cleanup = buildTimeline(element, timeline)
      sectionStory(element, timeline, options)
      return () => {
        element.removeAttribute('data-story-active')
        cleanup?.()
      }
    },
    { scope: ref, dependencies: [reducedMotion], revertOnUpdate: true },
  )
}
