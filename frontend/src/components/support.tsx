'use client'

import { Button } from './landing/button'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, CircleHelp, MessageCircle, Send } from 'lucide-react'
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
  back,
}: {
  thread: SupportThread
  scope: string
  admin: boolean
  refresh: () => Promise<void>
  back?: () => void
}) {
  const path = '/support/' + thread.clientId + '/messages'
  const messages = useApi<SupportPage>(scope, path)
  const [older, setOlder] = useState<SupportPage>()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [error, setError] = useState('')
  const history = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const prependFrom = useRef<{ height: number; top: number } | null>(null)
  const latestPage = messages.data
  const previousPage = useRef<SupportPage | undefined>(undefined)

  useLayoutEffect(() => {
    const previous = previousPage.current
    previousPage.current = latestPage
    if (!previous || !latestPage?.rows.length) return
    const firstId = latestPage.rows[0]._id
    const overlap = previous.rows.findIndex((row) => row._id === firstId)
    if (overlap === 0) return
    if (overlap < 0) {
      if (!latestPage.rows.some((row) => row._id === previous.rows.at(-1)?._id)) setOlder(undefined)
      return
    }
    setOlder((current) => ({
      rows: [...(current?.rows ?? []), ...previous.rows.slice(0, overlap)],
      hasMore: current?.hasMore ?? previous.hasMore,
    }))
  }, [latestPage])

  useLayoutEffect(() => {
    const list = history.current
    if (!list) return
    if (prependFrom.current) {
      const { height, top } = prependFrom.current
      prependFrom.current = null
      list.scrollTop = top + list.scrollHeight - height
    } else if (followLatest.current) {
      list.scrollTop = list.scrollHeight
    }
  }, [latestPage, older])

  useEffect(() => {
    const list = history.current
    if (!list) return
    const observer = new ResizeObserver(() => {
      if (followLatest.current) list.scrollTop = list.scrollHeight
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [])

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
      const list = history.current
      if (list) prependFrom.current = { height: list.scrollHeight, top: list.scrollTop }
      setOlder((current) => ({
        rows: [...result.rows, ...(current?.rows ?? [])],
        hasMore: result.hasMore,
      }))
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
      setText((current) => (current === text ? '' : current))
      followLatest.current = true
      await refresh()
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="surface support-chat min-w-0" aria-label="Support conversation">
      <header className="border-b border-crm-border">
        <div className="flex min-w-0 items-center gap-3">
          {back && (
            <button
              type="button"
              className="icon-button support-thread-back"
              aria-label="Back to conversations"
              onClick={back}
            >
              <ArrowLeft size={20} />
            </button>
          )}
          <Avatar name={admin ? thread.name : 'CRM Support'} />
          <h2 className="break-words">{admin ? thread.name : 'CRM Support'}</h2>
        </div>
        {admin && thread.needsReply && <span className="status interested">Needs reply</span>}
      </header>
      <div
        ref={history}
        className="support-history"
        onScroll={(event) => {
          const list = event.currentTarget
          followLatest.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48
        }}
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
        {messages.isError && (
          <SupportRetry
            error={messages.error.message}
            retrying={messages.isFetching}
            retry={() => void messages.refetch()}
          />
        )}
        {messages.isPending ? (
          <Empty loading>Loading messages…</Empty>
        ) : !rows.length ? (
          !messages.isError && <Empty icon={MessageCircle}>Tell us what you need help with.</Empty>
        ) : (
          <ul className="support-messages">
            {rows.map((row) => {
              const sent = row.sender === (admin ? 'admin' : 'client')
              return (
                <li
                  key={row._id}
                  className={
                    'support-message ' +
                    (sent ? 'support-message-sent' : 'support-message-received')
                  }
                >
                  <p className="support-message-sender">
                    {sent ? 'You' : admin ? thread.name : 'CRM Support'}
                  </p>
                  <p className="support-message-text">{row.text}</p>
                  <time className="support-message-time" dateTime={row.createdAt}>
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
      <form onSubmit={send} className="support-composer">
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="support-composer-controls">
          <textarea
            aria-label="Support message"
            placeholder={admin ? 'Write a reply…' : 'Describe the issue…'}
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={1}
            maxLength={4000}
            required
          />
          <Button
            size="compact"
            type="submit"
            className="button primary support-send"
            onPointerDown={(event) => event.preventDefault()}
            aria-label={busy ? 'Sending message' : 'Send message'}
            disabled={busy || !text.trim()}
          >
            <Send size={17} aria-hidden="true" />
            <span className="support-send-label">{busy ? 'Sending…' : 'Send'}</span>
          </Button>
        </div>
      </form>
    </section>
  )
}

function SupportRetry({
  error,
  retrying,
  retry,
}: {
  error: string
  retrying: boolean
  retry: () => void
}) {
  return (
    <div className="support-retry">
      <p role="alert" className="error">
        {error}
      </p>
      <button type="button" className="button" onClick={retry} disabled={retrying}>
        Try again
      </button>
    </div>
  )
}

export function Support({
  scope,
  admin,
  threads,
  refresh,
}: {
  scope: string
  admin: boolean
  threads: ReturnType<typeof useSupportThreads>
  refresh: () => Promise<void>
}) {
  const [selected, setSelected] = useState('')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const shell = root.current?.closest<HTMLElement>('.support-workspace')
    const viewport = window.visualViewport
    if (!shell || !viewport) return
    function update() {
      if (!shell || !viewport) return
      shell.style.setProperty('--support-viewport-height', viewport.height + 'px')
      shell.style.setProperty('--support-viewport-top', viewport.offsetTop + 'px')
      shell.toggleAttribute(
        'data-support-keyboard',
        viewport.scale === 1 &&
          (window.innerHeight - viewport.height > 100 ||
            (document.activeElement instanceof HTMLTextAreaElement &&
              Boolean(document.activeElement.closest('.support-composer')))),
      )
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    shell.addEventListener('focusin', update)
    const updateAfterFocus = () => queueMicrotask(update)
    shell.addEventListener('focusout', updateAfterFocus)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      shell.removeEventListener('focusin', update)
      shell.removeEventListener('focusout', updateAfterFocus)
      shell.style.removeProperty('--support-viewport-height')
      shell.style.removeProperty('--support-viewport-top')
      shell.removeAttribute('data-support-keyboard')
    }
  }, [])
  const rows = threads.data?.rows ?? []
  const thread = rows.find((row) => row.clientId === selected) ?? rows[0]
  return (
    <div className="support-page" ref={root}>
      <div className="page-title support-page-title">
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
        <SupportRetry
          error={threads.error.message}
          retrying={threads.isFetching}
          retry={() => void threads.refetch()}
        />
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
            admin
              ? 'support-inbox support-inbox-admin'
              : 'support-inbox support-inbox-client max-w-4xl'
          }
          data-thread-open={admin && selected === thread.clientId ? '' : undefined}
        >
          {admin && (
            <section
              className="surface support-conversation-list"
              aria-label="Client conversations"
            >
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
            back={admin ? () => setSelected('') : undefined}
          />
        </div>
      )}
    </div>
  )
}
