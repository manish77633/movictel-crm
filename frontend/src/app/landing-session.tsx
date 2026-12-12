'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { Button } from '../components/landing/button'
import { apiRequest } from '../lib/api'

const SignedIn = createContext<boolean | null>(null)

export function LandingSession({ children }: { children: ReactNode }) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null)

  useEffect(() => {
    let active = true
    async function checkSession() {
      const signedIn = await apiRequest('/workspaces')
        .then((response) => response.ok)
        .catch(() => false)
      if (active) setSignedIn(signedIn)
    }

    void checkSession()
    function restoreSession(event: PageTransitionEvent) {
      if (event.persisted) void checkSession()
    }
    window.addEventListener('pageshow', restoreSession)
    return () => {
      active = false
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
