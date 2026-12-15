import { useCallback, useEffect, useRef, useState } from 'react'
import { runProblem, type FunnelView, type InitiativeView } from '../model.js'
import { filterRequirementGroups, requirementGroups, type RequirementCards, type RequirementStage } from '../requirements.js'
import { IconRefresh, IconSearch } from './icons.js'
import type { Call } from './BftPage.js'
import { request } from './Classify.js'
import { requirementsCache } from '../requirements-cache.js'

export function createRequirementCache(call: Call) {
  return requirementsCache(async () => {
    const [cards, docs] = await Promise.all([
      call<RequirementCards>('bft-manager.requirementCards'),
      request<{ items: (RequirementStage & { taskId: number })[] }>('customer-form.requirementStages'),
    ])
    if (!cards.ok) throw Error(cards.message)
    return { cards: cards.value, stages: new Map(docs.items.map(item => [item.taskId, item])) }
  })
}

export function RequirementsSidebar({ call, cache, onClose }: { call: Call; cache: ReturnType<typeof createRequirementCache>; onClose(): void }) {
  const [groups, setGroups] = useState<ReturnType<typeof requirementGroups>>()
  const [query, setQuery] = useState('')
  const [running, setRunning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // При возврате из левого меню оболочка асинхронно фокусирует редактор чата.
    // Не перехватываем фокус после клика или перехода на другой элемент с клавиатуры.
    const guard = new AbortController()
    const options = { capture: true, signal: guard.signal }
    const stop = () => guard.abort()
    document.addEventListener('pointerdown', stop, options)
    document.addEventListener('keydown', e => {
      if (e.key === 'Tab' || e.key === 'Escape') stop()
    }, options)
    document.addEventListener('focusin', e => {
      if (e.target instanceof Element && e.target.matches('[data-composer-input]')) {
        searchInput.current?.focus()
      }
    }, options)
    searchInput.current?.focus()
    return stop
  }, [])
  const revision = useRef(0)
  const report = (e: unknown) => setError(e instanceof Error ? e.message : String(e))
  const load = useCallback(async (refresh = false) => {
    const version = ++revision.current
    if (refresh) cache.clear()
    const [funnel, snapshot] = await Promise.all([request<FunnelView>('customer-form.initiatives'), cache.read()])
    if (version !== revision.current) return
    setGroups(requirementGroups(funnel, snapshot.cards, snapshot.stages))
    setRunning(funnel.running)
    return funnel
  }, [cache])
  useEffect(() => {
    void load().catch(report)
    return () => { revision.current++ }
  }, [load])
  useEffect(() => {
    if (!running || busy) return
    const timer = setTimeout(() => { void load().then(f => {
      if (f && !f.running) { setError(runProblem(f)); return load(true) }
    }).catch(e => { setRunning(false); report(e) }) }, 2000)
    return () => clearTimeout(timer)
  }, [running, busy, groups, load])
  useEffect(() => {
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onClose])
  const action = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await work() } catch (e) { report(e) } finally { setBusy(false) }
  }
  const post = (endpoint: string, data: unknown) => request<FunnelView>(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
  const intake = async (taskId: number) => {
    const res = await call('bft-manager.intake', { taskId })
    if (!res.ok) throw Error('Заявка в команде. Не удалось завести проработку БФТ: ' + res.message)
  }
  const decide = (item: InitiativeView, decision: 'queue' | 'reject') => action(async () => {
    const next = await post('customer-form.initiativeDecide', { key: item.key, action: decision })
    const id = next.items.find(i => i.key === item.key)?.queued?.taskId
    try { if (decision === 'queue' && id) await intake(id) } finally { await load(true) }
  })
  const searching = Boolean(query.trim())
  const total = Array.from(groups?.values() ?? []).reduce((n, rows) => n + rows.length, 0)
  const visible = groups ? filterRequirementGroups(groups, query) : []
  return <aside className="bm-requirements" aria-label="Управление требованиями">
    <header><strong>Требования</strong>{groups && <span className="bm-req-count" aria-label={`Всего заявок: ${total}`}>{total}</span>}
      <button type="button" aria-label="Обновить" title={running ? 'Загружаю…' : 'Обновить'} aria-busy={running} disabled={busy || running} onClick={() => void action(async () => {
      const next = await post('customer-form.initiativesSync', { mode: 'load' })
      setRunning(next.running)
      const f = await load(true)
      if (f && !f.running) setError(runProblem(f))
    })}><IconRefresh size={16} /></button><button aria-label="Закрыть" title="Закрыть" onClick={onClose}>×</button></header>
    <label className="bm-req-search"><IconSearch size={14} /><input type="search" ref={searchInput} aria-label="Поиск по номеру, коду или тексту заявки" placeholder="Номер, код или текст заявки" value={query}
      onPaste={e => {
        const text = e.clipboardData.getData('text/plain')
        if (!/[\r\n]/.test(text)) return
        e.preventDefault()
        const input = e.currentTarget
        input.setRangeText(text.replace(/\s+/g, ' '), input.selectionStart ?? 0, input.selectionEnd ?? 0, 'end')
        setQuery(input.value)
      }} onChange={e => setQuery(e.target.value)} /></label>
    {error && <div role="alert">{error} <button onClick={() => void action(async () => { await load(true) })}>Повторить загрузку</button></div>}
    <nav aria-label="Заявки по статусу">{!groups && !error && 'Загружаю заявки…'}{groups && searching && !visible.length && <p role="status">Ничего не найдено</p>}{visible.map(([stage, rows]) =>
      <details key={searching ? `search-${stage}` : stage} data-stage={stage} open><summary><i aria-hidden="true" /><span>{stage}</span><small className="bm-req-count">{rows.length}</small></summary>{rows.map(row =>
        <article key={row.key}>{row.href ? <a href={row.href}>{row.title}</a> : <span>{row.title}</span>}
          {(row.taskId || row.initiative?.ref) && <small>{[row.taskId && `#${row.taskId}`, row.initiative?.ref].filter(Boolean).join(' · ')}</small>}
          {stage === 'PUBLISHED' && row.publication && <footer className="bm-req-publication">
            <a href={row.publication.documentUrl} target="_blank" rel="noopener noreferrer" title="Открыть документ БФТ в Confluence">Документ</a>
            {row.publication.epicUrl && <a href={row.publication.epicUrl} target="_blank" rel="noopener noreferrer" title="Открыть эпик в Jira">Эпик</a>}
          </footer>}
          {stage === 'NEW' && row.initiative && <footer>
            <button disabled={busy || running} onClick={() => void decide(row.initiative!, 'queue')}>В команду</button>
            <button disabled={busy || running} onClick={() => void decide(row.initiative!, 'reject')}>Скрыть</button>
          </footer>}
          {row.needsIntake && <button disabled={busy} onClick={() => void action(async () => { await intake(row.taskId!); await load(true) })}>Завести проработку БФТ</button>}
        </article>)}</details>)}</nav>
    <a href="#bft/board">Открыть доску требований</a>
  </aside>
}
