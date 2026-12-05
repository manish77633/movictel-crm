import { gsap } from '../components/landing/gsap'

export function streamText(
  timeline: gsap.core.Timeline,
  element: HTMLElement | null,
  at: number,
  charsPerSecond = 40,
) {
  if (!element) return
  const text = element.textContent ?? ''
  const state = { letters: 0 }
  timeline.fromTo(
    state,
    { letters: 0 },
    {
      letters: text.length,
      duration: text.length / charsPerSecond,
      ease: 'none',
      onStart: () => element.setAttribute('data-typing', ''),
      onUpdate: () => {
        element.textContent = text.slice(0, Math.round(state.letters))
      },
      onComplete: () => element.removeAttribute('data-typing'),
    },
    at,
  )
  return () => {
    element.textContent = text
    element.removeAttribute('data-typing')
  }
}

export function drawCheck(timeline: gsap.core.Timeline, root: Element, at: number) {
  const ring = root.querySelector('[data-confirm-ring]')
  const fill = root.querySelector('[data-confirm-fill]')
  const check = root.querySelector('[data-confirm-check]')
  if (!ring || !fill || !check) return
  timeline.fromTo(ring, { drawSVG: '0%', opacity: 1 }, { drawSVG: '100%', duration: 0.5 }, at)
  timeline.fromTo(fill, { opacity: 0 }, { opacity: 1, duration: 0.18 }, at + 0.42)
  timeline.fromTo(check, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.32 }, at + 0.5)
}

export function pulseIcons(timeline: gsap.core.Timeline, root: Element, at: number) {
  const orbits = root.querySelectorAll('[data-icon-orbit] path')
  if (orbits.length)
    timeline.fromTo(
      orbits,
      { drawSVG: '0%' },
      { drawSVG: '100%', duration: 0.55, stagger: 0.08 },
      at,
    )
}
