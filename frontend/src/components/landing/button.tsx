'use client'

import type { ButtonHTMLAttributes, ComponentProps, PointerEvent, ReactNode } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

type Appearance = {
  variant?: 'primary-dark' | 'secondary-grey' | 'primary-blue'
  size?: 'compact' | 'default' | 'large'
  children: ReactNode
  className?: string
  trailingIcon?: ReactNode
}

type ButtonProps = Appearance &
  (
    | ({ href: ComponentProps<typeof Link>['href'] } & Omit<
        ComponentProps<typeof Link>,
        'href' | keyof Appearance
      >)
    | ({ href?: never } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof Appearance>)
  )

function moveGlow(event: PointerEvent<HTMLElement>) {
  if (
    event.pointerType === 'touch' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return
  const { left, top, width, height } = event.currentTarget.getBoundingClientRect()
  const x = Math.max(0, Math.min(100, ((event.clientX - left) / width) * 100))
  // CSS eases this transform on a separate glow layer without a React render.
  event.currentTarget.style.setProperty('--mx', x + '%')
  const pullX = (x / 100 - 0.5) * 12
  const pullY = ((event.clientY - top) / height - 0.5) * 12
  const limit = Math.max(1, Math.hypot(pullX, pullY) / 6)
  event.currentTarget.style.setProperty('--magnet-x', pullX / limit + 'px')
  event.currentTarget.style.setProperty('--magnet-y', pullY / limit + 'px')
}

function resetGlow(target: HTMLElement) {
  for (const property of ['--mx', '--magnet-x', '--magnet-y']) target.style.removeProperty(property)
}

export function Button(props: ButtonProps) {
  const {
    variant = 'primary-dark',
    size = 'default',
    children,
    trailingIcon,
    className = '',
  } = props
  const classes = `crm-landing-button ${className}`
  const content = (
    <>
      {variant === 'primary-dark' && <span className="crm-button-glow" aria-hidden="true" />}
      <span className="crm-button-content">
        {children}
        <span className="crm-button-arrow" aria-hidden="true">
          {trailingIcon ?? (variant === 'secondary-grey' ? <ArrowRight size={16} /> : null)}
        </span>
      </span>
    </>
  )

  if (props.href !== undefined) {
    const {
      href,
      variant: _variant,
      size: _size,
      children: _children,
      trailingIcon: _icon,
      className: _className,
      ...linkProps
    } = props
    return (
      <Link
        {...linkProps}
        href={href}
        className={classes}
        data-variant={variant}
        data-size={size}
        onPointerMove={(event) => {
          if (variant === 'primary-dark') moveGlow(event)
          linkProps.onPointerMove?.(event)
        }}
        onPointerLeave={(event) => {
          resetGlow(event.currentTarget)
          linkProps.onPointerLeave?.(event)
        }}
      >
        {content}
      </Link>
    )
  }
  const {
    href: _href,
    variant: _variant,
    size: _size,
    children: _children,
    trailingIcon: _icon,
    className: _className,
    type = 'button',
    ...buttonProps
  } = props
  return (
    <button
      {...buttonProps}
      type={type}
      className={classes}
      data-variant={variant}
      data-size={size}
      onPointerMove={(event) => {
        if (variant === 'primary-dark') moveGlow(event)
        buttonProps.onPointerMove?.(event)
      }}
      onPointerLeave={(event) => {
        resetGlow(event.currentTarget)
        buttonProps.onPointerLeave?.(event)
      }}
    >
      {content}
    </button>
  )
}
