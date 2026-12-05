import { gsap } from '../components/landing/gsap'

export function buildDashboardStory(element: HTMLElement, timeline: gsap.core.Timeline) {
  const window = element.querySelector('[data-dashboard-window]')
  const counts = Array.from(element.querySelectorAll<HTMLElement>('[data-analytics-count]'))
  const line = element.querySelector<SVGPathElement>('[data-chart-line]')
  const dot = element.querySelector('[data-chart-dot]')
  const segments = Array.from(element.querySelectorAll<SVGCircleElement>('[data-donut-segment]'))
  if (!window || !line || !dot) return
  timeline.fromTo(
    window,
    { y: 12, scale: 0.985 },
    { y: 0, scale: 1, duration: 0.95, ease: 'expo.out' },
    0,
  )
  counts.forEach((node, index) => {
    const value = Number(node.dataset.analyticsCount)
    const count = { value: 0 }
    const update = () => {
      node.textContent = Number.isInteger(value)
        ? String(Math.round(count.value))
        : count.value.toFixed(1)
    }
    timeline.fromTo(
      count,
      { value: 0 },
      {
        value: index === 0 ? value - 1 : value,
        duration: 1.2,
        ease: 'expo.out',
        onUpdate: update,
      },
      0.18 + index * 0.08,
    )
    if (index === 0) timeline.to(count, { value, duration: 0.22, onUpdate: update }, 1.46)
  })
  timeline.fromTo(
    line,
    { drawSVG: '0%' },
    { drawSVG: '100%', duration: 1.4, ease: 'power2.inOut' },
    0.35,
  )
  timeline.fromTo(
    element.querySelector('[data-chart-area]'),
    { autoAlpha: 0 },
    { autoAlpha: 1, duration: 0.45 },
    1.55,
  )
  timeline.fromTo(dot, { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.12 }, 0.35)
  timeline.to(
    dot,
    {
      motionPath: { path: line, align: line, alignOrigin: [0.5, 0.5] },
      ease: 'power2.inOut',
      duration: 1.4,
    },
    0.35,
  )
  timeline.fromTo(
    element.querySelector('[data-chart-tooltip]'),
    { autoAlpha: 0, y: 4 },
    { autoAlpha: 1, y: 0, duration: 0.3 },
    1.7,
  )
  segments.forEach((segment, index) =>
    timeline.fromTo(
      segment,
      { attr: { 'stroke-dasharray': '0 100' } },
      {
        attr: { 'stroke-dasharray': segment.dataset.donutSegment + ' 100' },
        duration: 0.35,
      },
      0.5 + index * 0.23,
    ),
  )
  timeline.fromTo(
    element.querySelectorAll('[data-funnel-bar]'),
    { scaleX: 0, transformOrigin: 'left center' },
    { scaleX: 1, duration: 0.55, stagger: 0.11 },
    0.65,
  )
  return () =>
    counts.forEach((node) => {
      node.textContent = node.dataset.analyticsCount ?? ''
    })
}
