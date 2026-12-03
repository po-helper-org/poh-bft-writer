/**
 * «Информация» → карточка «Форма запросов»: форма вопросов заказчику и командам (ADR-0018)
 * и входящие по ней (ADR-0027) — без перехода на страницу полного БФТ.
 *
 * Данные — поле `form` ответа customer-form.sessionInfo (src/info-form.ts); действия — те же
 * маршруты, что у панели «Вопросы»: «Сформировать форму» — formCreate. «К вопросам» открывает
 * документ БФТ в правой панели сразу с панелью «Вопросы» (страница помнит открытую панель в
 * localStorage «bft-sidebar» — тот же источник, что у портала).
 *
 * FormCardView — чистая отрисовка (тесты зовут её без React DOM), FormCard — состояние кнопок.
 */
import { useState, type ReactElement } from 'react'
import type { FormInfo } from '../info-form.js'
import { portalHref } from './url.js'

declare module './panels.js' {
  interface SessionInfo {
    /** Форма запросов заявки (карточка «Форма запросов»); заявки ещё нет — null. */
    form?: FormInfo | null
  }
}

export const FORM_CREATE_PATH = '/api/customer-form.formCreate'
/** Ключ страницы полного БФТ: какая боковая панель открыта (form-page.ts, deepFormSidebar). */
export const SIDEBAR_KEY = 'bft-sidebar'

const muted = { opacity: 0.65, fontSize: 13 }
const card = { border: '1px solid rgba(127,127,127,.28)', borderRadius: 12, padding: '12px 14px', margin: '0 0 14px' }
const button = { marginLeft: 10, cursor: 'pointer', borderRadius: 8, padding: '2px 10px', border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 14 }
const linkStyle = { color: 'inherit', fontWeight: 600 }
/** Статус пересборки — полупрозрачный фон: читается и в тёмной, и в светлой теме. */
const STATUS_BG: Record<string, string> = {
  waiting: 'rgba(230,160,0,.18)', building: 'rgba(26,115,232,.18)', ready: 'rgba(30,140,60,.18)',
  failed: 'rgba(210,40,40,.2)', skipped: 'rgba(127,127,127,.18)', unknown: 'rgba(127,127,127,.18)',
}
const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

export interface FormCardUi {
  /** Открытые ответы отправок (id входящего). */
  open: Record<string, boolean>
  copied: boolean
  busy: boolean
  error: string
  /** Ссылка, выданная только что из карточки (до следующего опроса sessionInfo). */
  created: string | null
}

export interface FormCardActions {
  toggle(id: string): void
  copy(url: string): void
  create(): void
  toQuestions(): void
}

const stateLine = (form: FormInfo, link: string | null): string => {
  if (link) return form.publishedAt ? `Отправлена — ссылка выдана ${when(form.publishedAt)}` : 'Отправлена — ссылка выдана'
  if (form.state === 'revoked') return `Ссылка отозвана${form.revokedAt ? ` ${when(form.revokedAt)}` : ''}`
  return 'Форма ещё не отправлена'
}

export function FormCardView({ form, loaded, ui, act }: { form: FormInfo | null | undefined; loaded: boolean; ui: FormCardUi; act: FormCardActions }): ReactElement {
  if (!form) {
    return (
      <div style={card} data-form-card="none">
        <div style={muted}>Форма запросов</div>
        <div style={{ marginTop: 4 }}>{loaded ? 'Форма ещё не отправлена' : 'Загружаю…'}</div>
        {loaded ? <div style={muted}>Вопросы заказчику соберутся из полного БФТ.</div> : null}
      </div>
    )
  }
  const link = form.link ?? ui.created
  const state = link ? 'sent' : form.state
  const pct = form.total ? Math.round((form.answered / form.total) * 100) : 0
  return (
    <div style={card} data-form-card={state}>
      <div style={muted}>Форма запросов</div>
      <div style={{ marginTop: 4 }} data-form-state>{stateLine(form, link)}</div>
      {form.to.length ? <div style={muted} data-form-to>Кому: {form.to.join(', ')}</div> : null}

      {link
        ? <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 8 }} data-form-link>
            <input
              readOnly value={link} aria-label="Ссылка на форму" onFocus={(e) => e.currentTarget.select()}
              style={{ flex: '1 1 220px', minWidth: 0, font: 'inherit', fontSize: 13, padding: '3px 8px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' }}
            />
            <button type="button" data-form-copy onClick={() => act.copy(link)} style={{ ...button, marginLeft: 0 }}>{ui.copied ? 'Скопировано' : 'Копировать'}</button>
            <a href={link} target="_blank" rel="noreferrer" style={linkStyle} data-form-open>Открыть форму</a>
          </div>
        : form.canCreate
          ? <div style={{ marginTop: 8 }}>
              <button type="button" data-form-create disabled={ui.busy} onClick={act.create} style={{ ...button, marginLeft: 0 }}>{ui.busy ? 'Формирую форму…' : 'Сформировать форму'}</button>
            </div>
          : form.state === 'none' ? <div style={muted}>Вопросы заказчику соберутся из полного БФТ.</div> : null}
      {ui.error ? <div role="alert" style={{ ...muted, opacity: 1, color: '#d33', marginTop: 4 }}>{ui.error}</div> : null}

      {form.total
        ? <div style={{ marginTop: 10 }} data-form-progress>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span>Отвечено <b>{form.answered} из {form.total}</b>{form.unknown ? <span style={muted}> · не знают — {form.unknown}</span> : null}</span>
              <span style={muted}>{pct}%</span>
            </div>
            <div role="progressbar" aria-label="Отвечено" aria-valuemin={0} aria-valuemax={form.total} aria-valuenow={form.answered} style={{ height: 4, borderRadius: 2, background: 'rgba(127,127,127,.25)', marginTop: 4, overflow: 'hidden' }}>
              <div style={{ width: `${pct}%`, height: '100%', background: 'currentColor', opacity: 0.6 }} />
            </div>
            {form.requiredOpen.length
              ? <details style={{ marginTop: 6 }} data-form-required>
                  <summary style={{ cursor: 'pointer' }}>Обязательные без ответа: {form.requiredOpen.length}</summary>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {form.requiredOpen.map((q) => <li key={q.qid} style={{ margin: '2px 0' }}>{q.text} <span style={muted}>· для: {q.addressee}</span></li>)}
                  </ul>
                </details>
              : <div style={{ ...muted, marginTop: 6 }} data-form-required>Обязательные — все с ответом.</div>}
            <div style={{ marginTop: 8 }}>
              <button type="button" data-form-questions onClick={act.toQuestions} style={{ ...button, marginLeft: 0 }}>К панели «Вопросы»</button>
            </div>
          </div>
        : null}

      <div style={{ marginTop: 12 }} data-form-inbox>
        <div style={muted}>Входящие ({form.inbox.items.length})</div>
        {form.inbox.items.length
          ? <ul style={{ listStyle: 'none', margin: '4px 0 0', padding: 0 }}>
              {form.inbox.items.map((it) => (
                <li key={it.id} data-inbox-item={it.id} style={{ borderLeft: '3px solid rgba(26,115,232,.7)', padding: '4px 0 4px 10px', margin: '6px 0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <b>Форма заполнена</b>
                    <span style={muted}>{when(it.at)}</span>
                  </div>
                  <div style={muted}>
                    От: {it.author ?? 'без подписи'}{it.addressees.length ? ` · вопросы для: ${it.addressees.join(', ')}` : ''}
                  </div>
                  <div style={muted}>ответов {it.saved}{it.unknown ? ` (не знают — ${it.unknown})` : ''}</div>
                  <span data-rebuild={it.rebuild.state} title="Пересборка документа по этим ответам — из процесса заявки" style={{ display: 'inline-block', marginTop: 4, fontSize: 12, borderRadius: 4, padding: '1px 6px', background: STATUS_BG[it.rebuild.state] ?? STATUS_BG.unknown }}>{it.rebuild.label}</span>
                  <button type="button" data-inbox-answers aria-expanded={!!ui.open[it.id]} onClick={() => act.toggle(it.id)} style={button}>{ui.open[it.id] ? 'Скрыть ответы' : 'Открыть ответы'}</button>
                  {ui.open[it.id]
                    ? <ul style={{ margin: '6px 0 0', paddingLeft: 18 }} data-inbox-answers-list>
                        {it.items.length
                          ? it.items.map((a) => (
                              <li key={a.qid} style={{ margin: '4px 0' }}>
                                <div style={muted}>{a.question}{a.addressee ? ` · для: ${a.addressee}` : ''}</div>
                                <div style={{ whiteSpace: 'pre-wrap', fontStyle: a.status === 'unknown' ? 'italic' : undefined }}>{a.status === 'unknown' ? 'не знаю / не ко мне' : a.text}</div>
                              </li>
                            ))
                          : <li>Тексты ответов не найдены в файле формы.</li>}
                      </ul>
                    : null}
                </li>
              ))}
            </ul>
          : <div style={{ marginTop: 2 }}>{state === 'sent' ? 'Ответов пока нет.' : 'Пока пусто — ответы придут сюда после отправки формы.'}</div>}
      </div>
    </div>
  )
}

/** Карточка с состоянием кнопок: копирование, выдача ссылки, открытые ответы, переход к «Вопросам». */
export function FormCard({ sessionId, form, loaded, openBft }: { sessionId: string; form: FormInfo | null | undefined; loaded: boolean; openBft(sessionId: string): void }): ReactElement {
  const [ui, setUi] = useState<FormCardUi>({ open: {}, copied: false, busy: false, error: '', created: null })
  const act: FormCardActions = {
    toggle: (id) => setUi((u) => ({ ...u, open: { ...u.open, [id]: !u.open[id] } })),
    copy: (url) => {
      void (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject(new Error('нет буфера обмена'))).then(
        () => { setUi((u) => ({ ...u, copied: true })); setTimeout(() => setUi((u) => ({ ...u, copied: false })), 1500) },
        () => setUi((u) => ({ ...u, error: 'Не скопировалось — выделите ссылку и скопируйте вручную.' })),
      )
    },
    create: () => {
      setUi((u) => ({ ...u, busy: true, error: '' }))
      void fetch(portalHref(FORM_CREATE_PATH), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })
        .then(async (r) => {
          const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string }
          if (!r.ok || !j.url) throw new Error(j.error ?? `ошибка ${r.status}`)
          setUi((u) => ({ ...u, busy: false, created: j.url! }))
        })
        .catch((e: unknown) => setUi((u) => ({ ...u, busy: false, error: `Не получилось: ${e instanceof Error ? e.message : String(e)}` })))
    },
    toQuestions: () => {
      try { localStorage.setItem(SIDEBAR_KEY, 'csSidebar') } catch { /* без памяти — страница решит сама */ }
      openBft(sessionId)
    },
  }
  return <FormCardView form={form} loaded={loaded} ui={ui} act={act} />
}
