import type { Icon } from '@phosphor-icons/react'
import Image from 'next/image'
import { avatarPath } from './landing-data'
import styles from './landing-workspace.module.css'

export const sampleOwners = [
  { name: 'Priya Shah', role: 'Sales', photo: 9 },
  { name: 'Aman Verma', role: 'Sales', photo: 10 },
  { name: 'Neha Joshi', role: 'Sales', photo: 11 },
] as const

export function StoryAvatar({ photo, size = 28 }: { photo: number; size?: number }) {
  return (
    <Image
      className={styles.avatar}
      src={avatarPath(photo)}
      alt=""
      width={size}
      height={size}
      unoptimized
    />
  )
}

export function StoryIcon({ icon: Glyph }: { icon: Icon }) {
  return (
    <span className={styles.icon} aria-hidden="true">
      <Glyph weight="duotone" size={23} />
      <svg data-icon-orbit className={styles.iconOrbit} viewBox="0 0 44 44">
        <path
          d="M34 9a17 17 0 0 1 2 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
        <circle cx="34" cy="9" r="1.7" fill="currentColor" />
      </svg>
    </span>
  )
}

export function StoryCheck() {
  return (
    <svg
      className={styles.storyCheck}
      viewBox="0 0 24 24"
      width="24"
      height="24"
      aria-hidden="true"
    >
      <circle
        data-confirm-ring
        cx="12"
        cy="12"
        r="9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        transform="rotate(-90 12 12)"
      />
      <circle data-confirm-fill cx="12" cy="12" r="9" fill="currentColor" />
      <path
        data-confirm-check
        d="m8 12 2.5 2.5L16 9"
        fill="none"
        stroke="white"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
