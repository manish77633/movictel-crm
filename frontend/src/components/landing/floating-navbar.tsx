'use client'

import { useRef, useState, useId } from 'react'
import Link from 'next/link'
import { AudioLines, Menu, X } from 'lucide-react'
import { motion, useMotionValueEvent, useScroll } from 'framer-motion'
import { Button } from './primitives'
import { useReducedMotion } from './use-reduced-motion'

type FloatingNavbarProps = {
  links: { product: string; customers: string; pricing: string }
  cta?: { label: string; href: string }
}

export function FloatingNavbar({
  links,
  cta = { label: 'Try demo', href: '/workspace?demo=1' },
}: FloatingNavbarProps) {
  const reducedMotion = useReducedMotion()
  const { scrollY } = useScroll()
  const menuId = useId()
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const [receded, setReceded] = useState(false)
  const [open, setOpen] = useState(false)
  const furthest = useRef(0)
  const destinations = [
    ['Product', links.product],
    ['Customers', links.customers],
    ['Pricing', links.pricing],
  ]

  useMotionValueEvent(scrollY, 'change', (value) => {
    // Require a small reversal before changing direction to avoid jitters.
    if (value <= 64 || (value < furthest.current - 8 && receded)) {
      furthest.current = value
      setReceded(false)
    } else if (value > furthest.current + 8 && !receded) {
      furthest.current = value
      setReceded(true)
    } else if (receded) {
      furthest.current = Math.max(value, furthest.current)
    } else {
      furthest.current = Math.min(value, furthest.current)
    }
  })

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 px-3 sm:px-6">
      <motion.header
        initial={false}
        animate={{ y: receded && !open && !reducedMotion ? -8 : 0 }}
        transition={{ duration: reducedMotion ? 0 : 0.2 }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            setOpen(false)
            menuTrigger.current?.focus()
          }
        }}
        className="pointer-events-auto relative mx-auto flex max-w-[980px] items-center justify-between gap-2 rounded-landing-pill border border-landing-border bg-landing-bg p-1.5 pl-2.5 text-sm shadow-landing-soft motion-reduce:transform-none! sm:gap-4 sm:px-3"
      >
        <Link
          href="/"
          className="inline-flex shrink-0 items-center gap-1.5 font-bold tracking-tight text-landing-ink"
        >
          <span className="grid size-8 place-items-center rounded-xl bg-landing-ink text-white">
            <AudioLines size={18} aria-hidden="true" />
          </span>
          Movictel CRM
        </Link>
        <nav
          aria-label="Main navigation"
          className="hidden items-center gap-6 font-medium text-landing-muted md:flex"
        >
          {destinations.map(([label, href]) => (
            <Link
              className="inline-flex min-h-11 items-center hover:text-landing-ink"
              href={href}
              key={label}
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-1 sm:gap-3">
          <Link
            className="hidden min-h-11 items-center px-1 font-medium hover:text-landing-blue md:inline-flex"
            href="/account"
          >
            Log in
          </Link>
          <Button href={cta.href} className="max-w-[35vw] max-sm:px-2.5">
            {cta.label}
          </Button>
          <button
            ref={menuTrigger}
            type="button"
            className="grid size-11 shrink-0 place-items-center rounded-landing-pill text-landing-ink md:hidden"
            aria-label={open ? 'Close navigation' : 'Open navigation'}
            aria-expanded={open}
            aria-controls={menuId}
            onClick={() => setOpen(!open)}
          >
            {open ? <X size={21} aria-hidden="true" /> : <Menu size={21} aria-hidden="true" />}
          </button>
        </div>
        <nav
          id={menuId}
          aria-label="Mobile navigation"
          hidden={!open}
          className="absolute right-0 top-[calc(100%+8px)] min-w-44 rounded-landing-inner border border-landing-border bg-landing-bg p-2 shadow-landing-soft md:hidden"
        >
          {[...destinations, ['Log in', '/account']].map(([label, href]) => (
            <Link
              className="flex min-h-11 items-center rounded-landing-pill px-3 hover:bg-landing-surface"
              key={label}
              href={href}
              onClick={() => setOpen(false)}
            >
              {label}
            </Link>
          ))}
        </nav>
      </motion.header>
    </div>
  )
}
