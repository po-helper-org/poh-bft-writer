import { useCallback, useEffect, useRef, useState } from 'react'
import { runProblem, type FunnelView, type InitiativeView, type Overview } from '../model.js'
import { requirementGroups } from '../requirements.js'
import type { Call } from './BftPage.js'
import { request } from './Classify.js'
import { loadPortalItems } from './portalApi.js'

export function RequirementsSidebar({ call, onClose }: { call: Call; onClose(): void }) {
  const [groups, setGroups] = useState<ReturnType<typeof requirementGroups>>()
  const [running, setRunning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revision = useRef(0)
  const report = (e: unknown) => setError(e instanceof Error ? e.message : String(e))
  const load = useCallback(async () => {
    const version = ++revision.current
    const [funnel, boards, items] = await Promise.all([request<FunnelView>('customer-form.initiatives'), call<Overview>('bft-manager.overview'), loadPortalItems()])
    if (version !== revision.current) return
    if (!boards.ok) throw Error(boards.message)
    if (!items) throw Error('Не удалось загрузить статусы документов.')
    setGroups(requirementGroups(funnel, boards.value, items))
    setRunning(funnel.running)
    return funnel
  }, [call])
  useEffect(() => {
    void load().catch(report)
    return () => { revision.current++ }
  }, [load])
  useEffect(() => {
    if (!running || busy) return
    const timer = setTimeout(() => { void load().then(f => {
      if (f && !f.running) setError(runProblem(f))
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
    try { if (decision === 'queue' && id) await intake(id) } finally { await load() }
  })
  return <aside className="bm-requirements" aria-label="Управление требованиями">
    <header><strong>Требования</strong><button disabled={busy || running} onClick={() => void action(async () => {
      const next = await post('customer-form.initiativesSync', { mode: 'load' })
      setRunning(next.running)
      const f = await load()
      if (f && !f.running) setError(runProblem(f))
    })}>{running ? 'Загружаю…' : 'Обновить'}</button><button aria-label="Закрыть" onClick={onClose}>×</button></header>
    {error && <div role="alert">{error} <button onClick={() => void action(async () => { await load() })}>Повторить загрузку</button></div>}
    <nav aria-label="Заявки по статусу">{!groups && !error && 'Загружаю заявки…'}{groups && [...groups].map(([stage, rows]) =>
      <details key={stage} open><summary>{stage} <small>{rows.length}</small></summary>{rows.map(row =>
        <article key={row.key}>{row.href ? <a href={row.href}>{row.title}</a> : <span>{row.title}</span>}
          {row.taskId && <small>#{row.taskId}</small>}
          {stage === 'NEW' && row.initiative && <footer>
            <button disabled={busy || running} onClick={() => void decide(row.initiative!, 'queue')}>В команду</button>
            <button disabled={busy || running} onClick={() => void decide(row.initiative!, 'reject')}>Скрыть</button>
          </footer>}
          {row.needsIntake && <button disabled={busy} onClick={() => void action(async () => { await intake(row.taskId!); await load() })}>Завести проработку БФТ</button>}
        </article>)}</details>)}</nav>
    <a href="#bft/board">Открыть доску требований</a>
  </aside>
}
