import { useEffect, useRef, useState } from 'react'

import { releaseBriefQuestion } from './portalApi.js'

type Store<T> = { getSnapshot(): T; subscribe(listener: () => void): () => void }
type Content = { content?: { type: string; text?: string }[]; source?: { kind?: string } }
interface Entry {
  event: { seq: number; type: string; data: Content & { message?: Content } }
}
interface Binding {
  session: Store<{ running: boolean; lastAgentError: string | null }> & {
    prompt(parts: { type: 'text'; text: string }[], mode: 'queue'): Promise<{ ok: boolean; error?: { message: string } }>
  }
  eventSource: Store<{ entries: Entry[] }>
}
export interface ChatSessions {
  list: Store<{ phase: 'pending' | 'ready'; byId: Record<string, unknown> }>
  retain(id: string, options: { source: string }): { ready: Promise<Binding>; release(): void }
  /** session/create оболочки: под незанятым идентификатором хост заводит новую сессию с тем же id. */
  create(opts?: { sessionId?: string }): Promise<{ ok: boolean; value?: { sessionId?: string }; error?: { message?: string } }>
}
export type GetChatSessions = () => ChatSessions

export function SessionChat({
  sessionId,
  getSessions,
  onFinished,
  frame,
  onCompose,
}: {
  frame: HTMLIFrameElement | null
  onCompose(): void
  sessionId: string
  getSessions: GetChatSessions
  onFinished(): void
}) {
  const [binding, setBinding] = useState<Binding>()
  const [entries, setEntries] = useState<Entry[]>([])
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [receipt, setReceipt] = useState('')
  const editor = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const finished = useRef(onFinished)
  finished.current = onFinished
  useEffect(() => {
    let alive = true
    let dispose: (() => void) | undefined
    let release: (() => void) | undefined
    const sessions = getSessions()
    let acquiring = false
    // Заявка без чата в DSH — сессия src-… из воронки (ADR-0033): чата у неё никогда не было.
    // Каталог готов, а сессии нет — заводим её под тем же идентификатором, чтобы чат заявки
    // работал; портал узнает заявку по этому id (backlog.find). Заявки MCP (ADR-0023) ведёт
    // внешний агент — чат портала для них не создаем.
    let ensured = false
    const ensureSession = () => {
      if (ensured) return
      ensured = true
      void sessions.create({ sessionId })
        .then((result) => {
          if (!alive) return
          if (!result.ok) throw new Error(result.error?.message || 'DSH не смог завести чат заявки')
          if (result.value?.sessionId !== sessionId) throw new Error('DSH завёл чат под другим идентификатором')
          connect()
        })
        .catch((e: Error) => {
          ensured = false
          if (alive) setError(`Связанная сессия недоступна в DSH: ${e.message}`)
        })
    }
    const connect = () => {
      if (acquiring) return
      const catalog = sessions.list.getSnapshot()
      if (!catalog.byId[sessionId]) {
        if (catalog.phase !== 'ready') return
        if (sessionId.startsWith('mcp-')) {
          setError('Заявку ведёт внешний агент через MCP — чат портала недоступен.')
          return
        }
        ensureSession()
        return
      }
      acquiring = true
      setError('')
      try {
        const ref = sessions.retain(sessionId, { source: 'bftDetail' })
        release = () => ref.release()
        void ref.ready
          .then((b) => {
            if (!alive) return
            setBinding(b)
            let running = false
            const state = () => {
              const next = b.session.getSnapshot()
              if (running && !next.running) finished.current()
              running = next.running
              setBusy(running)
              if (next.lastAgentError) setError(next.lastAgentError)
            }
            const read = () => setEntries(b.eventSource.getSnapshot().entries)
            const offState = b.session.subscribe(state)
            const offEvents = b.eventSource.subscribe(read)
            dispose = () => {
              offState()
              offEvents()
            }
            state()
            read()
          })
          .catch((e: Error) => {
            if (alive) setError(e.message)
          })
      } catch (e) {
        setError(String(e))
      }
    }
    const unsubscribe = sessions.list.subscribe(connect)
    connect()
    return () => {
      unsubscribe()
      alive = false
      dispose?.()
      release?.()
    }
  }, [getSessions, sessionId])
  useEffect(() => {
    const source = frame?.contentWindow
    if (!source) return
    const receive = (event: MessageEvent) => {
      const data = event.data
      if (event.origin !== location.origin || event.source !== source || !data || typeof data.text !== 'string') return
      if (data.type !== 'customer-form/compose' && data.type !== 'customer-form/say') return
      const ack = (ok: boolean) => source.postMessage({ type: 'customer-form/say-ack', id: data.id, ok }, location.origin)
      if (!binding) {
        ack(false)
        return
      }
      onCompose()
      if (data.type === 'customer-form/compose') {
        setDraft((previous) => previous || data.text)
        requestAnimationFrame(() => editor.current?.focus())
        ack(true)
      } else {
        void releaseBriefQuestion(sessionId)
          .then(() => binding.session.prompt([{ type: 'text', text: data.text }], 'queue'))
          .then((result) => ack(result.ok))
          .catch(() => ack(false))
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [binding, frame, sessionId, onCompose])
  const messages = entries.flatMap(({ event }) => {
    if (event.type !== 'assistant/message' && event.type !== 'user/message') return []
    // Служебные инъекции (runtime-context, «Текущий контекст…») чат dsh прячет —
    // здесь так же: показываем только сообщения настоящего автора. Портальные
    // «📌 …» остаются (их источник намеренно kind: 'user', portal-note.ts).
    if (event.type === 'user/message' && event.data.source?.kind !== undefined && event.data.source.kind !== 'user') return []
    const fromUser = event.type === 'user/message'
    const content = fromUser ? event.data.content : event.data.message?.content
    const text = content
      ?.filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim()
    return text ? [{ key: event.seq, fromUser, text }] : []
  })
  useEffect(() => {
    const el = transcript.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length])
  const send = async () => {
    const text = draft.trim()
    if (!text || !binding || sending) return
    setSending(true)
    setError('')
    setReceipt('')
    try {
      await releaseBriefQuestion(sessionId)
      const result = await binding.session.prompt([{ type: 'text', text }], 'queue')
      if (!result.ok) throw new Error(result.error?.message || 'Не удалось отправить сообщение')
      setDraft((v) => (v.trim() === text ? '' : v))
      setReceipt('Сообщение принято')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSending(false)
    }
  }
  return (
    <>
      <div className="bm-thread" ref={transcript} role="log" aria-label="Чат заявки">
        {messages.map((m) => (
          <div key={m.key} className={'bm-message' + (m.fromUser ? ' bm-message--user' : '')}>
            {m.text}
          </div>
        ))}
        {!messages.length && (
          <p className="bm-muted">{binding ? 'Здесь можно обсудить требования к заявке.' : 'Подключаю чат заявки…'}</p>
        )}
      </div>
      {error && (
        <p role="alert" className="bm-err">
          {error}
        </p>
      )}
      <small className="bm-muted" role="status">
        {busy ? 'Агент работает…' : receipt}
      </small>
      <form
        className="bm-compose"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <textarea
          ref={editor}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Сообщение агенту"
          placeholder="Сообщение агенту…"
          rows={2}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <button className="bm-chip" disabled={!binding || !draft.trim() || sending}>
          Отправить
        </button>
      </form>
    </>
  )
}
