'use client'

import { useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'

export function DeletionConfirmation() {
  const code = useSearchParams().get('code') ?? ''
  const valid = /^[A-Za-z0-9_-]{43}$/.test(code)
  const [result, setResult] = useState<{ code: string; text: string }>()
  useEffect(() => {
    if (!valid) return
    const controller = new AbortController()
    void fetch('/api/v1/meta/data-deletion/' + code, { signal: controller.signal }).then(
      (response) =>
        setResult({
          code,
          text: response.ok
            ? 'This Meta data deletion request is complete.'
            : 'Deletion confirmation is unavailable.',
        }),
      () => {
        if (!controller.signal.aborted)
          setResult({ code, text: 'Could not check the deletion confirmation.' })
      },
    )
    return () => controller.abort()
  }, [code, valid])
  if (!code) return null
  return (
    <p role="status">
      {!valid
        ? 'Invalid confirmation code.'
        : result?.code === code
          ? result.text
          : 'Checking deletion confirmation…'}
    </p>
  )
}
