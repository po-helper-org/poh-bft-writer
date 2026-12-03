/**
 * «Информация»: «Опубликовать в Confluence» и «Опубликовать в JIRA» (решения — ../info-actions.ts).
 *
 *  - ConfluencePublish — кнопка в карточке «Confluence»: открывает документ полного БФТ в панели с
 *    окном «Отгрузить в прод» (openConfluence → #confluence) — того же окна, что на странице БФТ.
 *  - JiraPublish — кнопка рядом с «Ссылкой на JIRA»: тот же маршрут customer-form.jiraShip и
 *    workflow JiraShip, что «Отгрузить в прод → JIRA», с `once` — второй эпик не заводится.
 *    Ход — по шагам, ошибка — словами; не настроено — ссылка в «Настройки».
 */
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { JIRA_SHIP_PATH, jiraPublishBody, jiraStage, portalError, publishButtons, type JiraShipView, type JiraStage, type PublishInfo } from '../info-actions.js'
import { portalHref } from './url.js'

const button = { marginLeft: 10, cursor: 'pointer', borderRadius: 8, padding: '2px 10px', border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' }
const muted = { opacity: 0.65, fontSize: 13 }
const errorStyle = { ...muted, opacity: 1, color: '#d33', marginTop: 4 }
const ICON: Record<string, string> = { pending: '○', running: '◌', done: '✓', failed: '✕' }

export function ConfluencePublish({ sessionId, info, openConfluence }: { sessionId: string; info: PublishInfo; openConfluence?(sessionId: string): void }): ReactElement | null {
  const state = publishButtons(info).confluence
  if (!state.show || !openConfluence) return null
  return (
    <>
      <button type="button" data-confluence-publish disabled={!state.enabled} onClick={() => openConfluence(sessionId)} style={{ ...button, ...(state.enabled ? {} : { opacity: 0.5, cursor: 'not-allowed' }) }}>Опубликовать в Confluence</button>
      {state.hint ? <div style={muted}>{state.hint}</div> : null}
    </>
  )
}

async function call(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
  let res: Response
  try {
    res = await fetch(portalHref(path), { credentials: 'same-origin', cache: 'no-store', ...init, headers: { accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) } })
  } catch {
    throw new Error('Нет связи с порталом — проверьте сеть и повторите через минуту.')
  }
  const json = (res.headers.get('content-type') ?? '').includes('json')
  const body = json ? await res.json().catch(() => undefined) as Record<string, unknown> | undefined : undefined
  if (!res.ok || !body) throw new Error(portalError(res.status, res.redirected, !!body, typeof body?.error === 'string' ? body.error : undefined))
  return body
}

type Phase = { kind: 'idle' } | { kind: 'busy' } | JiraStage

export function JiraPublish({ sessionId, info, onLinked }: { sessionId: string; info: PublishInfo; onLinked(): void }): ReactElement | null {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [view, setView] = useState<JiraShipView | undefined>()
  const [project, setProject] = useState('')
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const state = publishButtons(info).jira
  const url = `${JIRA_SHIP_PATH}?session=${encodeURIComponent(sessionId)}`

  const stop = () => { if (timer.current) { clearInterval(timer.current); timer.current = undefined } }
  const watch = () => {
    stop()
    setPhase({ kind: 'running' })
    const tick = () => void call(url).then((v) => {
      const view = v as JiraShipView
      setView(view)
      const st = view.progress?.status
      if (st === 'done') { stop(); setPhase({ kind: 'idle' }); onLinked() }
      else if (st === 'failed' || st === 'unknown') { stop(); setPhase({ kind: 'failed', error: view.progress?.error ?? 'Заведение не удалось.' }) }
    }, (e: Error) => { stop(); setPhase({ kind: 'failed', error: e.message }) })
    tick()
    timer.current = setInterval(tick, 2000)
  }
  // Заведение уже идёт (начато здесь или на странице БФТ) — сразу показать ход.
  useEffect(() => {
    if (!state.show) return
    void call(url).then((v) => { if ((v as JiraShipView).progress?.status === 'running') watch() }, () => undefined)
    return stop
  }, [sessionId, state.show])

  if (!state.show) return null

  const start = (chosen?: string) => {
    setPhase({ kind: 'busy' })
    void call(JIRA_SHIP_PATH, { method: 'POST', body: JSON.stringify(jiraPublishBody(sessionId, chosen)) }).then((res) => {
      if (res.already && res.jira) { setPhase({ kind: 'idle' }); onLinked(); return }
      watch()
    }, (e: Error) => setPhase({ kind: 'failed', error: e.message }))
  }
  const publish = () => {
    setPhase({ kind: 'busy' })
    void call(url).then((v) => {
      const view = v as JiraShipView
      setView(view)
      const next = jiraStage(view)
      if (next.kind === 'running') watch()
      else if (next.kind === 'ready') start(next.project)
      else setPhase(next)
    }, (e: Error) => setPhase({ kind: 'failed', error: e.message }))
  }

  const busy = phase.kind === 'busy' || phase.kind === 'running'
  return (
    <div data-jira-publish style={{ marginTop: 6 }}>
      <button type="button" data-jira-publish-go disabled={!state.enabled || busy} onClick={publish} style={{ ...button, marginLeft: 0, ...(state.enabled && !busy ? {} : { opacity: 0.5, cursor: 'not-allowed' }) }}>
        {busy ? 'Заводим эпик в JIRA…' : phase.kind === 'failed' ? 'Повторить в JIRA' : 'Опубликовать в JIRA'}
      </button>
      {state.hint ? <div style={muted}>{state.hint}</div> : null}
      {phase.kind === 'setup'
        ? <div role="alert" data-jira-setup style={errorStyle}>
            JIRA не готова: {phase.missing.join('; ')}.
            {phase.href ? <> <a href={phase.href} target="_top" style={{ color: 'inherit', fontWeight: 600 }}>Открыть настройки</a></> : ' Настройку делает администратор портала.'}
          </div>
        : null}
      {phase.kind === 'pick'
        ? <div style={{ marginTop: 6 }}>
            <select value={project} onChange={(e) => setProject(e.target.value)} aria-label="Проект JIRA" style={{ font: 'inherit', fontSize: 14, borderRadius: 8, padding: '2px 6px', background: 'transparent', color: 'inherit' }}>
              <option value="">Проект…</option>
              {phase.projects.map((p) => <option key={p.id || p.key} value={p.id || p.key}>{p.key}{p.name && p.name !== p.key ? ` — ${p.name}` : ''}</option>)}
            </select>
            <button type="button" disabled={!project} onClick={() => start(project)} style={button}>Завести эпик</button>
          </div>
        : null}
      {(phase.kind === 'running' || phase.kind === 'failed') && view?.progress?.steps?.length
        ? <ol data-jira-steps style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, fontSize: 13 }}>
            {view.progress.steps.map((s) => <li key={s.key} style={{ opacity: s.status === 'pending' ? 0.6 : 1 }}>{ICON[s.status] ?? '○'} {s.label}{s.detail ? <span style={muted}> — {s.detail}</span> : null}</li>)}
          </ol>
        : null}
      {phase.kind === 'failed' ? <div role="alert" data-jira-error style={errorStyle}>{phase.error}</div> : null}
    </div>
  )
}
