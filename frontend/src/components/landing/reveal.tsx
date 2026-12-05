'use client'

import { Children, type ReactNode } from 'react'
import { motion, type Variants } from 'framer-motion'
import { useReducedMotion } from './use-reduced-motion'

const item: Variants = {
  hidden: { opacity: 0, y: 24 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.7, ease: [0.22, 1, 0.36, 1] },
  },
}

const visibleFallback =
  'motion-reduce:opacity-100! motion-reduce:transform-none! focus-within:opacity-100!'

export function Reveal({
  children,
  className,
  stagger = 0,
}: {
  children: ReactNode
  className?: string
  /** Seconds between direct children. A zero value reveals the wrapper as one unit. */
  stagger?: number
}) {
  const reducedMotion = useReducedMotion()
  if (reducedMotion) return <div className={className}>{children}</div>

  const grouped = stagger > 0
  return (
    <motion.div
      className={[className, visibleFallback].filter(Boolean).join(' ')}
      initial="hidden"
      whileInView="visible"
      viewport={{ once: true, amount: 'some' }}
      variants={grouped ? { visible: { transition: { staggerChildren: stagger } } } : item}
    >
      {grouped
        ? Children.map(children, (child) => (
            <motion.div className={visibleFallback} variants={item}>
              {child}
            </motion.div>
          ))
        : children}
    </motion.div>
  )
}
