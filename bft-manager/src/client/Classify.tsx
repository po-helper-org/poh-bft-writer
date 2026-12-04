/**
 * «Классификация» (ADR-0033): воронка инициатив из источников («Настройки → Источники
 * инициатив»). Колонки — вывод модели «относится ли к моей зоне»; PO решает спорные:
 * «В очередь» (заявка во «Входящих запросах») или «Не моё». Данные — customer-form.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { FUNNEL_LANES, funnelLanes, percent, type FunnelView, type InitiativeView } from '../model.js'
import { IconExternal } from './icons.js'

const api = (path: string) => new URL(`api/${path}`, document.baseURI).toString()
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const VERDICT: Record<string, string> = { mine: 'моя зона', not_mine: 'не моя', unsure: 'не уверен' }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(api(path), { cache: 'no-store', ...init })
  const text = await res.text()
  let body: unknown
  try { body = JSON.parse(text) } catch { throw new Error(res.status >= 500 ? 'Портал перезапускается — повторите через минуту' : res.status === 401 || res.status === 302 ? 'Сессия истекла — обновите страницу' : `HTTP ${res.status}`) }
  if (!res.ok && res.status !== 202) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`)
  return body as T
}

export function Classify({ query, onOpenTask }: { query: string; onOpenTask(taskId: number): void }): ReactElement {
  const [view, setView] = useState<FunnelView | null>(null)
  const [error, setError] = useState('')
  const [busyKey, setBusyKey] = useState('')
  const [open, setOpen] = useState<string>('')

  const load = useCallback(async () => {
    try { setView(await request<FunnelView>('customer-form.initiatives')); setError('') } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [])
  useEffect(() => { void load() }, [load])
  // Пока идёт разбор — опрос чаще: колонки наполняются на глазах.
  useEffect(() => {
    const timer = setInterval(() => { void load() }, view?.running ? 3000 : 30_000)
    return () => clearInterval(timer)
  }, [load, view?.running])

  const sync = async () => {
    try { setView(await request<FunnelView>('customer-form.initiativesSync', { method: 'POST' })); setError('') } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  const decide = async (key: string, action: 'queue' | 'reject' | 'reclassify') => {
    setBusyKey(key)
    try { setView(await request<FunnelView>('customer-form.initiativeDecide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, action }) })); setError('') } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusyKey('') }
  }

  if (!view) return error ? <div className="bm-empty"><b>Классификация недоступна</b><span>{error}</span><Button variant="outline" size="sm" onClick={() => { void load() }}>Повторить</Button></div> : <div className="bm-empty"><span>Загружаю инициативы…</span></div>

  const settingsHint = <span>Источник и «моя зона» задаются в <b>Настройки → Источники инициатив</b>.</span>
  if (!view.configured && !view.items.length) {
    return <div className="bm-empty"><b>Источник инициатив не настроен</b>{settingsHint}<span>После настройки инициативы попадут сюда сами, раз в час.</span></div>
  }
  const lanes = funnelLanes(view.items, query)
  const run = view.lastRun

  return (
    <div className="bm-boardwrap" data-classify>
      <div className="bm-stats" aria-label="Разбор инициатив">
        {view.running
          ? <span className="bm-stat" data-tone="info"><span className="bm-dot bm-dot--pulse" /> {view.phase || 'разбор идёт'}…</span>
          : run ? <span>Разбор {when(run.finishedAt ?? run.at)}: прочитано <b>{run.fetched}</b>, новых <b>{run.added}</b>, классифицировано <b>{run.classified}</b>, в очередь <b>{run.queued}</b></span> : <span>Разбора ещё не было</span>}
        {run?.errors.length && !view.running ? <span className="bm-stat" data-tone="danger" title={run.errors.join('\n')}><b>{run.errors.length}</b> ошибок</span> : null}
        <span className="bm-spacer" />
        <span className="bm-muted">{view.autoQueue ? `«Моя зона» от ${percent(view.threshold)} — в очередь сама` : 'Авто-очередь выключена'}</span>
        {view.sources.filter((s) => s.enabled).map((s) => <a key={s.id} className="bm-muted" href={s.url} target="_blank" rel="noreferrer">{s.title || 'источник'} ↗</a>)}
        <Button variant="outline" size="sm" disabled={view.running} onClick={() => { void sync() }}>{view.running ? 'Разбираю…' : 'Разобрать сейчас'}</Button>
      </div>
      {error ? <div className="bm-banner" role="alert">{error}</div> : null}
      <div className="bm-board bm-funnel">
        {FUNNEL_LANES.map((lane) => (
          <section key={lane.id} className="bm-lane" data-lane={lane.id} aria-label={lane.title}>
            <header className="bm-lane-head" title={lane.hint}>
              <span className="bm-dot" data-tone={lane.tone} />
              <span className="bm-lane-title">{lane.title}</span>
              <span className="bm-lane-count">{lanes[lane.id].length}</span>
            </header>
            <div className="bm-lane-body">
              {lanes[lane.id].map((item) => (
                <InitiativeCard key={item.key} item={item} open={open === item.key} busy={busyKey === item.key}
                  onToggle={() => setOpen(open === item.key ? '' : item.key)} onDecide={(a) => { void decide(item.key, a) }} onOpenTask={onOpenTask} />
              ))}
              {!lanes[lane.id].length ? <div className="bm-muted bm-lane-empty">{lane.hint}</div> : null}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

function InitiativeCard({ item, open, busy, onToggle, onDecide, onOpenTask }: {
  item: InitiativeView; open: boolean; busy: boolean
  onToggle(): void; onDecide(action: 'queue' | 'reject' | 'reclassify'): void; onOpenTask(taskId: number): void
}): ReactElement {
  const c = item.classification
  const tone = !c ? 'neutral' : c.verdict === 'mine' ? 'success' : c.verdict === 'unsure' ? 'warning' : 'neutral'
  const fields = Object.entries(item.fields).filter(([, v]) => v)
  return (
    <article className="bm-card bm-icard" data-open={open || undefined} data-gone={item.gone || undefined}>
      <button type="button" className="bm-icard-main" onClick={onToggle} aria-expanded={open}>
        <span className="bm-card-top">
          <span className="bm-card-id">{item.ref ?? `стр. ${item.row}`}</span>
          {c ? <span className="bm-pill" data-tone={tone}>{VERDICT[c.verdict]} · {percent(c.confidence)}</span> : item.status === 'failed' ? <span className="bm-pill" data-tone="danger">ошибка</span> : <span className="bm-pill" data-tone="neutral">ждёт модели</span>}
        </span>
        <span className="bm-card-title">{item.title}</span>
        {c?.reason ? <span className="bm-icard-reason">{c.reason}</span> : null}
        {item.error && !c ? <span className="bm-icard-reason" data-tone="danger">{item.error}</span> : null}
        {fields.length ? <span className="bm-muted bm-icard-meta">{fields.map(([k, v]) => `${k}: ${v}`).join(' · ')}</span> : null}
        {item.gone ? <span className="bm-muted">пропала из источника</span> : item.changed ? <span className="bm-muted">изменилась в источнике</span> : null}
      </button>
      {open ? (
        <div className="bm-icard-more">
          {c?.signals.length ? <div className="bm-muted">Признаки: {c.signals.join(' · ')}</div> : null}
          <pre className="bm-icard-text">{item.text}</pre>
          <div className="bm-muted">{c ? `${c.model} · ${when(c.at)}` : ''}{item.decided ? ` · решение: ${item.decided.action === 'queue' ? 'в очередь' : 'не моё'}${item.decided.by ? `, ${item.decided.by}` : ''}` : ''}</div>
          {item.link ? <a className="bm-muted" href={item.link} target="_blank" rel="noreferrer"><IconExternal size={12} /> документ из источника</a> : null}
        </div>
      ) : null}
      <div className="bm-icard-actions">
        {item.queued
          ? <Button variant="ghost" size="sm" onClick={() => onOpenTask(item.queued!.taskId)}>Заявка #{item.queued.taskId}{item.queued.auto ? ' · авто' : ''}</Button>
          : <>
              {item.status !== 'rejected' ? <Button variant="outline" size="sm" disabled={busy} onClick={() => onDecide('queue')}>В очередь</Button> : null}
              {item.status !== 'rejected' ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDecide('reject')}>Не моё</Button> : null}
              {item.status === 'rejected' || item.status === 'failed' || item.changed ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDecide('reclassify')}>Ещё раз</Button> : null}
            </>}
      </div>
    </article>
  )
}
