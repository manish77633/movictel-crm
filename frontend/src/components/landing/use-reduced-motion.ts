'use client'

import { useSyncExternalStore } from 'react'

const query = '(prefers-reduced-motion: reduce)'

function subscribe(onChange: () => void) {
  const preference = window.matchMedia(query)
  preference.addEventListener('change', onChange)
  return () => preference.removeEventListener('change', onChange)
}

function readPreference() {
  return window.matchMedia(query).matches
}

export function useReducedMotion() {
  // Server-rendered content starts visible with motion off.
  return useSyncExternalStore(subscribe, readPreference, () => true)
}
