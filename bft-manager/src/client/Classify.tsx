/**
 * «Классификация» (ADR-0033): воронка инициатив из источников и заявок, заведённых вручную.
 * Три колонки: «Inbox» (новое — модель лишь подсказывает на карточке), «В мою команду»
 * (заявка встаёт на старт «Проработки БФТ», заметка PO — в историю заявки) и «Не моя зона».
 * Карточку переносят перетаскиванием или кнопками. Данные — customer-form; проработку БФТ
 * заводит bft-manager.intake. Источник настраивается в «Настройки → Источники инициатив».
 */
import { useCallback, useEffect, useState, type DragEvent, type ReactElement } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { FUNNEL_LANES, funnelLane, funnelLanes, percent, SETTINGS_HREF, type FunnelLaneId, type FunnelView, type InitiativeView, type IntakeResult, type Overview } from '../model.js'
import { IconExternal } from './icons.js'
import { goPortal, portalHref } from './portalApi.js'
import type { Call } from './BftPage.js'

const api = (path: string) => new URL(`api/${path}`, document.baseURI).toString()
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const VERDICT: Record<string, string> = { mine: 'похоже на мою зону', not_mine: 'похоже, не моя', unsure: 'не уверен' }
const DRAG_TYPE = 'text/bft-initiative'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(api(path), { cache: 'no-store', ...init })
  const text = await res.text()
  let body: unknown
  try { body = JSON.parse(text) } catch { throw new Error(res.status >= 500 ? 'Портал перезапускается — повторите через минуту' : res.status === 401 || res.status === 302 ? 'Сессия истекла — обновите страницу' : `HTTP ${res.status}`) }
  if (!res.ok && res.status !== 202) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`)
  return body as T
}

/** Ссылка-раздел настроек: открывается в том же окне, обычный клик и «в новой вкладке» работают. */
export function SettingsLink(): ReactElement {
  return <a className="bm-settings-link" href={portalHref(SETTINGS_HREF)} onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return; e.preventDefault(); goPortal(SETTINGS_HREF) }}>Настройки → Источники инициатив</a>
}

/** Перенос, ожидающий заметки PO. */
interface Moving { item: InitiativeView; to: 'team' | 'not_mine' }

export function Classify({ call, data, query, onOpenTask, onOpenBft, onChanged }: {
  call: Call
  /** Доски трекера: по ним карточка «В мою команду» ведёт на проработку БФТ. null — ещё не загружены. */
  data: Overview | null
  query: string
  onOpenTask(taskId: number): void
  onOpenBft(taskId: number): void
  /** Доски изменились (заведена проработка БФТ) — перечитать. */
  onChanged(): void
}): ReactElement {
  const [view, setView] = useState<FunnelView | null>(null)
  const [error, setError] = useState('')
  const [busyKey, setBusyKey] = useState('')
  const [open, setOpen] = useState<string>('')
  const [dragging, setDragging] = useState('')
  const [over, setOver] = useState<FunnelLaneId | ''>('')
  const [moving, setMoving] = useState<Moving | null>(null)

  const load = useCallback(async () => {
    try { setView(await request<FunnelView>('customer-form.initiatives')); setError('') } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [])
  useEffect(() => { void load() }, [load])
  // Пока идёт разбор — опрос чаще: карточки подсказок наполняются на глазах.
  useEffect(() => {
    const timer = setInterval(() => { void load() }, view?.running ? 3000 : 30_000)
    return () => clearInterval(timer)
  }, [load, view?.running])

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e))
  const sync = async () => {
    try { setView(await request<FunnelView>('customer-form.initiativesSync', { method: 'POST' })); setError('') } catch (e) { fail(e) }
  }
  const post = (key: string, action: 'queue' | 'reject' | 'reclassify', note?: string) =>
    request<FunnelView>('customer-form.initiativeDecide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, action, ...(note ? { note } : {}) }) })

  /** Заявка → старт «Проработки БФТ»; ошибка не откатывает перенос — карточка покажет «Завести проработку БФТ». */
  const intake = useCallback(async (taskId: number, note?: string): Promise<boolean> => {
    const res = await call<IntakeResult>('bft-manager.intake', { taskId, ...(note ? { note } : {}) })
    if (!res.ok) { setError(`Заявка #${taskId} в команде, но проработка БФТ не заведена: ${res.message}`); return false }
    onChanged()
    return true
  }, [call, onChanged])

  /** Перенос в колонку: «В мою команду» и «Не моя зона» — с заметкой, «Inbox» — заново на разбор. */
  const decide = async (item: InitiativeView, to: FunnelLaneId, note?: string): Promise<boolean> => {
    setBusyKey(item.key)
    try {
      if (to === 'inbox') {
        setView(await post(item.key, 'reclassify'))
      } else if (to === 'not_mine') {
        setView(await post(item.key, 'reject', note))
      } else {
        const next = await post(item.key, 'queue', note)
        setView(next)
        const taskId = next.items.find((i) => i.key === item.key)?.queued?.taskId
        if (taskId !== undefined && !(await intake(taskId, note))) return false
      }
      setError('')
      return true
    } catch (e) { fail(e); return false } finally { setBusyKey('') }
  }
  /** Куда карточку можно перенести из её колонки. */
  const request_ = (item: InitiativeView, to: FunnelLaneId) => {
    if (funnelLane(item) === to) return
    if (to === 'inbox') { void decide(item, to); return }
    setMoving({ item, to })
  }
  const bftOf = (taskId: number) => data?.requests.columns.flatMap((c) => c.cards).find((c) => c.id === taskId)?.links[0]

  if (!view) return error ? <div className="bm-empty"><b>Классификация недоступна</b><span>{error}</span><Button variant="outline" size="sm" onClick={() => { void load() }}>Повторить</Button></div> : <div className="bm-empty"><span>Загружаю инициативы…</span></div>

  if (!view.configured && !view.items.length) {
    return (
      <div className="bm-empty">
        <b>Источник инициатив не настроен</b>
        <span>Источник и «моя зона» задаются в <SettingsLink />.</span>
        <span>После настройки инициативы попадут сюда сами, раз в час. Заявки, заведённые вручную, появятся в «Inbox».</span>
      </div>
    )
  }
  const lanes = funnelLanes(view.items, query)
  const run = view.lastRun

  const dropProps = (lane: FunnelLaneId) => ({
    onDragOver: (e: DragEvent) => { if (dragging) { e.preventDefault(); setOver(lane) } },
    onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver((v) => (v === lane ? '' : v)) },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      const item = view.items.find((i) => i.key === e.dataTransfer.getData(DRAG_TYPE))
      setOver(''); setDragging('')
      if (item) request_(item, lane)
    },
  })

  return (
    <div className="bm-boardwrap" data-classify>
      <div className="bm-stats" aria-label="Разбор инициатив">
        {view.running
          ? <span className="bm-stat" data-tone="info"><span className="bm-dot bm-dot--pulse" /> {view.phase || 'разбор идёт'}…</span>
          : run ? <span>Разбор {when(run.finishedAt ?? run.at)}: прочитано <b>{run.fetched}</b>, новых <b>{run.added}</b>, подсказок модели <b>{run.classified}</b></span> : <span>Разбора ещё не было</span>}
        {run?.errors.length && !view.running ? <span className="bm-stat" data-tone="danger" title={run.errors.join('\n')}><b>{run.errors.length}</b> ошибок</span> : null}
        <span className="bm-spacer" />
        <SettingsLink />
        {view.sources.filter((s) => s.enabled).map((s) => <a key={s.id} className="bm-muted" href={s.url} target="_blank" rel="noreferrer">{s.title || 'источник'} ↗</a>)}
        <Button variant="outline" size="sm" disabled={view.running} onClick={() => { void sync() }}>{view.running ? 'Разбираю…' : 'Разобрать сейчас'}</Button>
      </div>
      {error ? <div className="bm-banner" role="alert">{error}<button type="button" className="bm-banner-x" onClick={() => setError('')} aria-label="Скрыть">×</button></div> : null}
      <div className="bm-board bm-funnel" data-dragging={dragging ? '' : undefined}>
        {FUNNEL_LANES.map((lane) => (
          <section key={lane.id} className={`bm-lane${over === lane.id ? ' bm-drop' : ''}`} data-lane={lane.id} data-tone={lane.tone} aria-label={lane.title} {...dropProps(lane.id)}>
            <header className="bm-lane-head" title={lane.hint}>
              <span className="bm-dot" data-tone={lane.tone} />
              <span className="bm-lane-title">{lane.title}</span>
              <span className="bm-lane-count">{lanes[lane.id].length}</span>
            </header>
            <div className="bm-lane-body">
              {lanes[lane.id].map((item) => (
                <InitiativeCard
                  key={item.key} item={item} lane={lane.id} open={open === item.key} busy={busyKey === item.key} dragging={dragging === item.key}
                  bft={item.queued ? (data ? bftOf(item.queued.taskId) ?? null : undefined) : undefined}
                  onToggle={() => setOpen(open === item.key ? '' : item.key)}
                  onMove={(to) => request_(item, to)}
                  onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, item.key); e.dataTransfer.effectAllowed = 'move'; setDragging(item.key) }}
                  onDragEnd={() => { setDragging(''); setOver('') }}
                  onOpenTask={onOpenTask} onOpenBft={onOpenBft}
                  onCreateBft={() => { if (item.queued) { setBusyKey(item.key); void intake(item.queued.taskId, item.decided?.note).finally(() => setBusyKey('')) } }}
                />
              ))}
              {!lanes[lane.id].length ? <div className="bm-muted bm-lane-empty">{lane.hint}</div> : null}
            </div>
          </section>
        ))}
      </div>
      {moving ? <NoteDialog moving={moving} onClose={() => setMoving(null)} onConfirm={async (note) => { const ok = await decide(moving.item, moving.to, note); if (ok) setMoving(null); return ok }} /> : null}
    </div>
  )
}

/** Окно переноса: заметка PO уходит в историю заявки. */
function NoteDialog({ moving, onClose, onConfirm }: { moving: Moving; onClose(): void; onConfirm(note: string): Promise<boolean> }): ReactElement {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const team = moving.to === 'team'
  const lane = FUNNEL_LANES.find((l) => l.id === moving.to)!
  return (
    <Modal
      open
      onClose={onClose}
      title={`Перенести в «${lane.title}»`}
      description={`${moving.item.ref ? `${moving.item.ref} · ` : ''}${moving.item.title}${team ? ' — заявка встанет на старт воронки «Проработка БФТ».' : ''}`}
      closeLabel="Закрыть"
      className="bm-modal"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Отмена</Button>
          <Button variant="primary" disabled={busy} onClick={async () => { setBusy(true); if (!(await onConfirm(note.trim()))) setBusy(false) }}>{busy ? 'Переношу…' : 'Перенести'}</Button>
        </>
      )}
    >
      <label className="bm-field">
        <span>Заметка — попадёт в историю заявки</span>
        <textarea className="bm-note" rows={4} autoFocus value={note} placeholder={team ? 'Почему берём, кто смотрит, что важно…' : 'Почему не ваша зона, чья она…'} onChange={(e) => setNote(e.target.value)} />
      </label>
    </Modal>
  )
}

function InitiativeCard({ item, lane, open, busy, dragging, bft, onToggle, onMove, onDragStart, onDragEnd, onOpenTask, onOpenBft, onCreateBft }: {
  item: InitiativeView; lane: FunnelLaneId; open: boolean; busy: boolean; dragging: boolean
  /** Проработка БФТ заявки: объект — есть, null — нет, undefined — не знаем (нет данных досок или не в команде). */
  bft: { id: number; title: string } | null | undefined
  onToggle(): void; onMove(to: FunnelLaneId): void
  onDragStart(e: DragEvent): void; onDragEnd(): void
  onOpenTask(taskId: number): void; onOpenBft(taskId: number): void; onCreateBft(): void
}): ReactElement {
  const c = item.classification
  const tone = !c ? 'neutral' : c.verdict === 'mine' ? 'success' : c.verdict === 'unsure' ? 'warning' : 'neutral'
  const fields = Object.entries(item.fields).filter(([, v]) => v)
  const decided = item.decided
  return (
    <article className={`bm-card bm-icard${dragging ? ' bm-card--dragging' : ''}`} data-open={open || undefined} data-gone={item.gone || undefined} draggable={!busy && !item.queued} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <button type="button" className="bm-icard-main" onClick={onToggle} aria-expanded={open}>
        <span className="bm-card-top">
          <span className="bm-card-id">{item.ref ?? (item.manual ? `заявка #${item.manual.taskId}` : `стр. ${item.row}`)}</span>
          {lane === 'inbox'
            ? c ? <span className="bm-pill" data-tone={tone} title="Подсказка модели — решаете вы">{VERDICT[c.verdict]} · {percent(c.confidence)}</span> : item.status === 'failed' ? <span className="bm-pill" data-tone="danger">ошибка</span> : <span className="bm-pill" data-tone="neutral">ждёт модели</span>
            : null}
        </span>
        <span className="bm-card-title">{item.title}</span>
        {lane === 'inbox' && c?.reason ? <span className="bm-icard-reason">{c.reason}</span> : null}
        {item.error && !c ? <span className="bm-icard-reason" data-tone="danger">{item.error}</span> : null}
        {decided?.note ? <span className="bm-icard-reason">📝 {decided.note}</span> : null}
        {fields.length ? <span className="bm-muted bm-icard-meta">{fields.map(([k, v]) => `${k}: ${v}`).join(' · ')}</span> : null}
        {item.gone ? <span className="bm-muted">пропала из источника</span> : item.changed ? <span className="bm-muted">изменилась в источнике</span> : null}
      </button>
      {open ? (
        <div className="bm-icard-more">
          {c?.signals.length ? <div className="bm-muted">Признаки: {c.signals.join(' · ')}</div> : null}
          <pre className="bm-icard-text">{item.text}</pre>
          <div className="bm-muted">{c ? `${c.model} · ${when(c.at)}` : ''}{decided ? ` · ${decided.action === 'queue' ? 'в мою команду' : 'не моя зона'}${decided.by ? `, ${decided.by}` : ''}, ${when(decided.at)}` : ''}</div>
          {item.link ? <a className="bm-muted" href={item.link} target="_blank" rel="noreferrer"><IconExternal size={12} /> документ из источника</a> : null}
        </div>
      ) : null}
      <div className="bm-icard-actions">
        {item.queued ? (
          <>
            {bft ? <Button variant="ghost" size="sm" onClick={() => onOpenBft(bft.id)}>Проработка БФТ #{bft.id}</Button> : null}
            {bft === null ? <Button variant="outline" size="sm" disabled={busy} onClick={onCreateBft}>Завести проработку БФТ</Button> : null}
            <Button variant="ghost" size="sm" onClick={() => onOpenTask(item.queued!.taskId)}>Заявка #{item.queued.taskId}</Button>
          </>
        ) : (
          <>
            {lane !== 'team' ? <Button variant="outline" size="sm" disabled={busy} onClick={() => onMove('team')}>В мою команду</Button> : null}
            {lane !== 'not_mine' ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => onMove('not_mine')}>Не моя зона</Button> : null}
            {lane === 'not_mine' ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => onMove('inbox')}>В Inbox</Button> : null}
          </>
        )}
      </div>
    </article>
  )
}
