'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { Button } from '../components/landing/button'
import { apiRequest, getSessionSlot } from '../lib/api'
import { landingSessionDecision } from './landing-session-status'

const SignedIn = createContext<boolean | null>(null)

export function LandingSession({ children }: { children: ReactNode }) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null)

  useEffect(() => {
    let active = true
    let retry: ReturnType<typeof setTimeout> | undefined
    const key = 'movictel-session-confirmed-' + getSessionSlot()
    function remembered(value?: boolean) {
      try {
        if (value === true) sessionStorage.setItem(key, '1')
        if (value === false) sessionStorage.removeItem(key)
        return sessionStorage.getItem(key) === '1'
      } catch {
        return false
      }
    }

    async function checkSession() {
      clearTimeout(retry)
      const status = await apiRequest('/workspaces')
        .then((response) => response.status)
        .catch(() => 0)
      if (!active) return
      const decision = landingSessionDecision(status, remembered())
      if (decision.retry) {
        if (decision.signedIn) setSignedIn(true)
        retry = setTimeout(() => void checkSession(), 5000)
        return
      }
      remembered(decision.signedIn)
      setSignedIn(decision.signedIn)
    }

    void checkSession()
    function restoreSession(event: PageTransitionEvent) {
      if (event.persisted) void checkSession()
    }
    window.addEventListener('pageshow', restoreSession)
    return () => {
      active = false
      clearTimeout(retry)
      window.removeEventListener('pageshow', restoreSession)
    }
  }, [])

  return <SignedIn.Provider value={signedIn}>{children}</SignedIn.Provider>
}

export function LandingAccountLink({
  button,
  onClick,
}: {
  button?: boolean
  onClick?: () => void
}) {
  const signedIn = useContext(SignedIn)
  if (signedIn === null) return null

  const href = signedIn ? '/workspace' : '/account'
  const label = signedIn ? 'Dashboard' : 'Log in'
  if (button) {
    return (
      <Button href={href} onClick={onClick}>
        {label}
      </Button>
    )
  }
  return (
    <Link href={href} onClick={onClick}>
      {label}
    </Link>
  )
}
