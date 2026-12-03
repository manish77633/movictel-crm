'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CircleHelp, MessageCircle, Send } from 'lucide-react'
import { api } from '../lib/api'
import { Avatar } from './dashboard'
import { Empty } from './crm-forms'
import { useApi } from './workspace-data'

type SupportThread = {
  clientId: string
  name: string
  lastMessage?: string
  needsReply: boolean
}
type SupportMessage = {
  _id: string
  sender: 'admin' | 'client'
  text: string
  createdAt: string
}
type SupportPage = { rows: SupportMessage[]; hasMore: boolean }

export function useSupportThreads(scope: string | undefined, enabled: boolean) {
  return useApi<{ rows: SupportThread[] }>(scope, '/support', enabled)
}

function SupportChat({
  thread,
  scope,
  admin,
  refresh,
  onSent,
}: {
  thread: SupportThread
  scope: string
  admin: boolean
  refresh: () => Promise<void>
  onSent: () => void
}) {
  const path = '/support/' + thread.clientId + '/messages'
  const messages = useApi<SupportPage>(scope, path)
  const [older, setOlder] = useState<SupportPage>()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState('')
  const history = useRef<HTMLDivElement>(null)
  const latest = messages.data?.rows.at(-1)?._id
  useEffect(() => {
    if (latest && history.current) history.current.scrollTop = history.current.scrollHeight
  }, [latest])

  const all = new Map(
    [...(older?.rows ?? []), ...(messages.data?.rows ?? [])].map((row) => [row._id, row]),
  )
  const rows = Array.from(all.values())
  async function loadOlder() {
    if (!rows[0] || loadingOlder) return
    setLoadingOlder(true)
    setError('')
    try {
      const result = await api<SupportPage>(path + '?before=' + rows[0]._id, scope)
      setOlder({ rows: [...result.rows, ...(older?.rows ?? [])], hasMore: result.hasMore })
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setLoadingOlder(false)
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!text.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await api(path, scope, 'POST', { text })
      setText('')
      onSent()
      await refresh()
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="surface min-w-0" aria-label="Support conversation">
      <header className="border-b border-crm-border">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={admin ? thread.name : 'CRM Support'} />
          <h2 className="break-words">{admin ? thread.name : 'CRM Support'}</h2>
        </div>
        {admin && thread.needsReply && <span className="status interested">Needs reply</span>}
      </header>
      <div
        ref={history}
        className="h-[min(52vh,31rem)] overflow-y-auto bg-[var(--elevated)] px-4 py-4 sm:px-5"
        role="log"
        aria-label="Messages"
      >
        {(older?.hasMore ?? messages.data?.hasMore) && (
          <div className="mb-3 text-center">
            <button
              type="button"
              className="button"
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
            >
              {loadingOlder ? 'Loading…' : 'Earlier messages'}
            </button>
          </div>
        )}
        {messages.isError ? (
          <p role="alert" className="error">
            {messages.error.message}
          </p>
        ) : messages.isPending ? (
          <Empty loading>Loading messages…</Empty>
        ) : !rows.length ? (
          <Empty icon={MessageCircle}>Tell us what you need help with.</Empty>
        ) : (
          <ul className="grid gap-3">
            {rows.map((row) => {
              const sent = row.sender === (admin ? 'admin' : 'client')
              return (
                <li
                  key={row._id}
                  className={
                    'max-w-[85%] min-w-0 rounded-xl border px-3.5 py-2.5 sm:max-w-[76%] ' +
                    (sent
                      ? 'justify-self-end border-[#dce1ff] bg-crm-lavender'
                      : 'justify-self-start border-crm-border bg-white')
                  }
                >
                  <p className="text-xs font-semibold text-ink">
                    {sent ? 'You' : admin ? thread.name : 'CRM Support'}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] text-ink">
                    {row.text}
                  </p>
                  <time className="mt-1 block text-[11px] text-crm-muted" dateTime={row.createdAt}>
                    {new Date(row.createdAt).toLocaleString([], {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </time>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <form onSubmit={send} className="grid gap-2 border-t border-crm-border p-4">
        <textarea
          aria-label="Support message"
          placeholder={admin ? 'Write a reply…' : 'Describe the issue…'}
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={2}
          maxLength={4000}
          required
        />
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="button primary justify-self-end" disabled={busy || !text.trim()}>
          <Send size={15} /> {busy ? 'Sending…' : 'Send'}
        </button>
      </form>
    </section>
  )
}

export function Support({
  scope,
  admin,
  threads,
  refresh,
  onSent,
}: {
  scope: string
  admin: boolean
  threads: ReturnType<typeof useSupportThreads>
  refresh: () => Promise<void>
  onSent: () => void
}) {
  const [selected, setSelected] = useState('')
  const rows = threads.data?.rows ?? []
  const thread = rows.find((row) => row.clientId === selected) ?? rows[0]
  return (
    <>
      <div className="page-title">
        <div>
          <h1>{admin ? 'Support' : 'Report an issue'}</h1>
          <p>
            {admin
              ? 'Review client issues and reply from your workspace.'
              : 'Send a message to your CRM admin when you need help.'}
          </p>
        </div>
      </div>
      {threads.isError ? (
        <p className="error" role="alert">
          {threads.error.message}
        </p>
      ) : threads.isPending ? (
        <div className="surface">
          <Empty loading>Loading support…</Empty>
        </div>
      ) : !thread ? (
        <div className="surface">
          <Empty icon={CircleHelp}>
            {admin ? 'No client messages yet.' : 'Support is unavailable.'}
          </Empty>
        </div>
      ) : (
        <div
          className={
            admin ? 'grid gap-4 lg:grid-cols-[minmax(13rem,1fr)_minmax(0,2.5fr)]' : 'max-w-4xl'
          }
        >
          {admin && (
            <section className="surface self-start" aria-label="Client conversations">
              <header>
                <h2>Conversations</h2>
              </header>
              <ul className="grid gap-1 p-2">
                {rows.map((row) => (
                  <li key={row.clientId}>
                    <button
                      type="button"
                      aria-pressed={row.clientId === thread.clientId}
                      className={
                        'grid w-full grid-cols-[auto_minmax(0,1fr)] items-center gap-2.5 rounded-lg border p-2.5 text-left ' +
                        (row.clientId === thread.clientId
                          ? 'border-[#dce1ff] bg-crm-lavender'
                          : 'border-transparent hover:bg-crm-lavender')
                      }
                      onClick={() => setSelected(row.clientId)}
                    >
                      <Avatar name={row.name} />
                      <span className="min-w-0">
                        <strong className="block truncate">{row.name}</strong>
                        <small className="truncate">{row.lastMessage}</small>
                        {row.needsReply && (
                          <span className="status interested mt-1">Needs reply</span>
                        )}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <SupportChat
            key={thread.clientId}
            thread={thread}
            scope={scope}
            admin={admin}
            refresh={refresh}
            onSent={onSent}
          />
        </div>
      )}
    </>
  )
}
