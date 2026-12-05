import type { ComponentProps, ReactNode } from 'react'
import { GeistMono } from 'geist/font/mono'

export { Button } from './button'

export function LandingTheme({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <div data-landing className={`crm-landing-theme ${GeistMono.variable} ${className}`}>
      {children}
    </div>
  )
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-landing-pill border border-landing-border px-3 py-1 font-landing-mono text-[11px] font-medium tracking-[.08em] text-landing-muted uppercase">
      {children}
    </span>
  )
}

export function SectionContainer({
  children,
  className = '',
  ...props
}: ComponentProps<'section'>) {
  return (
    <section
      {...props}
      className={`mx-auto w-full max-w-[1200px] px-4 py-16 sm:px-6 lg:py-[120px] ${className}`}
    >
      {children}
    </section>
  )
}
