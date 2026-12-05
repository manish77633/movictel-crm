'use client'

import { useRef } from 'react'
import { gsap, ScrollTrigger, SplitText, useGSAP } from './gsap'
import { landingMotion } from './motion-config'
import { sectionStory } from './use-section-story'
import { useReducedMotion } from './use-reduced-motion'

export function LandingStories() {
  const marker = useRef<HTMLSpanElement>(null)
  const reducedMotion = useReducedMotion()
  useGSAP(
    (_, contextSafe) => {
      const root = marker.current?.closest('[data-landing]')
      if (!root || reducedMotion || !contextSafe) return
      const nav = root.querySelector('[data-landing-nav]')
      if (nav) {
        gsap.to(nav, {
          '--nav-morph': 1,
          ease: 'none',
          scrollTrigger: {
            start: 0,
            end: landingMotion.navDistance,
            scrub: landingMotion.navScrub,
          },
        })
      }

      let cancelled = false
      const splits: SplitText[] = []
      const setup = contextSafe(() => {
        for (const section of root.querySelectorAll<HTMLElement>('[data-landing-story]')) {
          const timeline = gsap.timeline({ paused: true })
          const heading = section.querySelector<HTMLElement>('h2')
          const intro =
            heading?.parentElement?.querySelector(':scope > p') ??
            section.querySelector('[data-story-intro]')
          if (heading) {
            const split = SplitText.create(heading, { type: 'lines' })
            splits.push(split)
            timeline.fromTo(
              split.lines,
              { y: 10 },
              { y: 0, duration: 1.1, ease: 'expo.out', stagger: 0.08 },
              0,
            )
          }
          if (intro)
            timeline.fromTo(
              intro,
              { y: 10 },
              { y: 0, duration: 0.55 },
              0.2,
            )
          const panels = section.querySelectorAll('[data-story-panel]')
          if (panels.length)
            timeline.fromTo(
              panels,
              { y: 12, scale: 0.985 },
              { y: 0, scale: 1, duration: 0.75, stagger: 0.1, ease: 'expo.out' },
              0.15,
            )
          const lines = section.querySelectorAll('[data-story-line] :is(path, line, polyline)')
          if (lines.length)
            timeline.fromTo(
              lines,
              { drawSVG: '0%' },
              { drawSVG: '100%', stagger: 0.1, duration: 0.45 },
              0.4,
            )
          const mark = section.querySelector('[data-closing-mark]')
          if (mark)
            timeline.fromTo(
              mark,
              { scale: 0.7, y: 20 },
              { scale: 1, y: 0, duration: 0.65, ease: 'back.out(2)' },
              0,
            )
          sectionStory(section, timeline)
        }
        ScrollTrigger.refresh()
      })
      void document.fonts.ready.then(() => {
        if (!cancelled) setup()
      })
      let refreshFrame = 0
      const refresh = () => {
        cancelAnimationFrame(refreshFrame)
        refreshFrame = requestAnimationFrame(() => ScrollTrigger.refresh())
      }
      const imageLoaded = (event: Event) => {
        if (event.target instanceof HTMLImageElement) refresh()
      }
      window.addEventListener('load', refresh)
      root.addEventListener('load', imageLoaded, true)
      return () => {
        cancelled = true
        cancelAnimationFrame(refreshFrame)
        window.removeEventListener('load', refresh)
        root.removeEventListener('load', imageLoaded, true)
        splits.forEach((split) => split.revert())
        root
          .querySelectorAll('[data-landing-story]')
          .forEach((section) => section.removeAttribute('data-story-active'))
      }
    },
    { scope: marker, dependencies: [reducedMotion], revertOnUpdate: true },
  )
  return <span hidden ref={marker} />
}
