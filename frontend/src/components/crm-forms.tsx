'use client'
import { Button } from './landing/button'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, Inbox, PanelsTopLeft, X, type LucideIcon } from 'lucide-react'
import { stages, type Lead } from '../lib/demo'
export function Dialog({
  title,
  onClose,
  children,
  className,
  hideHeader = false,
  mobilePageTitle,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  className?: string
  hideHeader?: boolean
  mobilePageTitle?: string
}) {
  const node = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    node.current?.showModal()
  }, [])
  return (
    <dialog
      ref={node}
      className={
        ['crm-dialog', className, mobilePageTitle && 'mobile-page-dialog']
          .filter(Boolean)
          .join(' ') || undefined
      }
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="dialog-content">
        {hideHeader ? (
          <h2 id={titleId} className="sr-only">
            {title}
          </h2>
        ) : (
          <header>
            {mobilePageTitle && (
              <button className="icon-button mobile-page-back" aria-label="Back" onClick={onClose}>
                <ArrowLeft size={21} aria-hidden="true" />
              </button>
            )}
            {!mobilePageTitle && (
              <span className="crm-dialog-icon">
                <PanelsTopLeft size={18} aria-hidden="true" />
              </span>
            )}
            <h2 id={titleId}>
              {mobilePageTitle ? (
                <>
                  <span className="desktop-page-title">{title}</span>
                  <span className="mobile-page-title">{mobilePageTitle}</span>
                </>
              ) : (
                title
              )}
            </h2>
            <button className="icon-button" aria-label="Close" title="Close" onClick={onClose}>
              <X size={20} />
            </button>
          </header>
        )}
        {children}
      </div>
    </dialog>
  )
}
export function ActionForm({
  children,
  label = 'Save',
  icon,
  onSave,
  className = 'form',
}: {
  children: ReactNode
  label?: string
  icon?: ReactNode
  onSave: (input: Record<string, string>) => Promise<void>
  className?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    const form = event.currentTarget
    try {
      await onSave(Object.fromEntries(new FormData(form)) as Record<string, string>)
      if (form.dataset.reset === 'yes') form.reset()
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className={className}
      onSubmit={submit}
      data-reset={className === 'inline-form' ? 'yes' : undefined}
    >
      {children}
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
      <Button size="compact" type="submit" className="button primary" disabled={busy}>
        {icon}
        {busy ? 'Saving…' : label}
      </Button>
    </form>
  )
}
export function LeadFields({ row }: { row?: Lead }) {
  return (
    <>
      <label>
        Full name
        <input name="name" required maxLength={160} defaultValue={row?.name} />
      </label>
      <div className="form-grid">
        <label>
          Phone
          <input
            name="phone"
            type="tel"
            placeholder="+91 98765 43210"
            defaultValue={row?.phone}
            autoComplete="tel"
            maxLength={30}
          />
        </label>
        <label>
          Email
          <input name="email" type="email" defaultValue={row?.email} />
        </label>
      </div>
      <div className="form-grid">
        <label>
          Company
          <input name="company" defaultValue={row?.company} />
        </label>
        <label>
          Campaign
          <input name="campaign" defaultValue={row?.campaign} />
        </label>
      </div>
      <div className="form-grid">
        <label>
          Status
          <select name="status" defaultValue={row?.status ?? 'New'}>
            {stages.map((status) => (
              <option key={status}>{status}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Tags
        <input
          name="tags"
          defaultValue={row?.tags?.join(', ')}
          placeholder="Comma-separated tags"
        />
      </label>
    </>
  )
}
export function FollowUpFields() {
  return (
    <>
      <label>
        What needs to happen?
        <input name="description" maxLength={1000} required />
      </label>
      <div className="form-grid">
        <label>
          Due date and time
          <input type="datetime-local" name="dueAt" required />
        </label>
        <label>
          Priority
          <select name="priority">
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
        </label>
      </div>
    </>
  )
}
export function Empty({
  children,
  icon: Icon = Inbox,
  loading = false,
}: {
  children: ReactNode
  icon?: LucideIcon
  loading?: boolean
}) {
  return (
    <p className={loading ? 'empty loading-state' : 'empty'}>
      {!loading && (
        <span className="empty-illustration" aria-hidden="true">
          <Icon size={24} />
        </span>
      )}
      <span>{children}</span>
    </p>
  )
}
