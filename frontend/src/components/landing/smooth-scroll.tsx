'use client'

import Lenis from 'lenis'
import 'lenis/dist/lenis.css'
import { gsap, ScrollTrigger, useGSAP } from './gsap'
import { landingMotion } from './motion-config'
import { useReducedMotion } from './use-reduced-motion'

export let landingScrollVelocity = 0

export function LandingSmoothScroll() {
  const reducedMotion = useReducedMotion()
  useGSAP(
    () => {
      if (reducedMotion) return
      const lenis = new Lenis({
        autoRaf: false,
        lerp: landingMotion.scrollLerp,
        wheelMultiplier: landingMotion.wheelMultiplier,
        smoothWheel: true,
      })
      const onAnchor = (event: MouseEvent) => {
        if (
          event.defaultPrevented ||
          event.button ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey ||
          !(event.target instanceof Element)
        )
          return
        const link = event.target.closest<HTMLAnchorElement>('[data-landing] a[href^="#"]')
        if (!link?.hash || link.target || link.hasAttribute('download')) return
        const target = document.getElementById(decodeURIComponent(link.hash.slice(1)))
        if (!target) return
        event.preventDefault()
        if (location.hash !== link.hash) history.pushState(null, '', link.hash)
        lenis.scrollTo(target, {
          duration: landingMotion.anchorDuration,
          onComplete: () => {
            if (!target.hasAttribute('tabindex')) {
              target.tabIndex = -1
              target.addEventListener('blur', () => target.removeAttribute('tabindex'), {
                once: true,
              })
            }
            target.focus({ preventScroll: true })
          },
        })
      }
      document.addEventListener('click', onAnchor, true)
      const unsubscribe = lenis.on('scroll', (scroll) => {
        landingScrollVelocity = scroll.velocity
        ScrollTrigger.update()
      })
      const tick = (time: number) => lenis.raf(time * 1000)
      gsap.ticker.lagSmoothing(0)
      gsap.ticker.add(tick)
      return () => {
        document.removeEventListener('click', onAnchor, true)
        unsubscribe()
        gsap.ticker.remove(tick)
        gsap.ticker.lagSmoothing(500, 33)
        lenis.destroy()
        landingScrollVelocity = 0
      }
    },
    { dependencies: [reducedMotion], revertOnUpdate: true },
  )
  return null
}
