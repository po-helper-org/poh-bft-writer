/**
 * «Информация» → раздел «Форма запросов»: форма вопросов заказчику и командам (ADR-0018)
 * и входящие по ней (ADR-0027) — без перехода на страницу полного БФТ.
 *
 * Данные — поле `form` ответа customer-form.sessionInfo (src/info-form.ts); действия — те же
 * маршруты, что у панели «Вопросы»: «Сформировать форму» — formCreate. «Все вопросы» открывает
 * документ БФТ в правой панели сразу с панелью «Вопросы» (страница помнит открытую панель в
 * localStorage «bft-sidebar» — тот же источник, что у портала).
 *
 * Вид: три строки — ссылка, ответы (прогресс и обязательные без ответа), входящие; длинное
 * свёрнуто. FormCardView — чистая отрисовка (тесты зовут её без React DOM), FormCard — состояние.
 */
import { useState, type ReactElement } from 'react'
import type { FormInfo } from '../info-form.js'
import { portalHref } from './url.js'
import { btn, errorText, Fold, muted, Pill, Progress, Row, Section, type Tone } from './info-ui.js'

declare module './panels.js' {
  interface SessionInfo {
    /** Форма запросов заявки (раздел «Форма запросов»); заявки ещё нет — null. */
    form?: FormInfo | null
  }
}

export const FORM_CREATE_PATH = '/api/customer-form.formCreate'
/** Ключ страницы полного БФТ: какая боковая панель открыта (form-page.ts, deepFormSidebar). */
export const SIDEBAR_KEY = 'bft-sidebar'

const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const REBUILD_TONE: Record<string, Tone> = { waiting: 'wait', building: 'progress', ready: 'ok', failed: 'error', skipped: 'idle', unknown: 'idle' }
const plural = (n: number, one: string, few: string, many: string) => {
  const d = n % 10, h = n % 100
  return `${n} ${d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many}`
}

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

const STATE: Record<FormInfo['state'], { tone: Tone; label: string }> = {
  sent: { tone: 'ok', label: 'Отправлена' },
  draft: { tone: 'wait', label: 'Не отправлена' },
  revoked: { tone: 'error', label: 'Ссылка отозвана' },
  none: { tone: 'idle', label: 'Вопросов нет' },
}

export function FormCardView({ form, loaded, ui, act }: { form: FormInfo | null | undefined; loaded: boolean; ui: FormCardUi; act: FormCardActions }): ReactElement {
  if (!form || form.state === 'none') {
    return (
      <Section title="Форма запросов" data-form-card="none">
        <Row first title="Форма ещё не отправлена" status={loaded ? <Pill tone="idle">{STATE.none.label}</Pill> : null}
          note={loaded ? 'Вопросы заказчику и командам соберутся из полного БФТ.' : 'Загружаю…'} />
      </Section>
    )
  }
  const link = form.link ?? ui.created
  const state = link ? 'sent' : form.state
  const sentAt = link && form.publishedAt ? `ссылка выдана ${when(form.publishedAt)}` : state === 'revoked' && form.revokedAt ? `отозвана ${when(form.revokedAt)}` : ''
  const to = form.to.length ? `Кому: ${form.to.join(', ')}` : ''
  return (
    <Section title="Форма запросов" data-form-card={state} aside={form.total ? `отвечено ${form.answered} из ${form.total}` : undefined}>
      <Row
        first
        data-form-state=""
        title={link ? 'Ссылка на форму' : 'Форма вопросов'}
        status={<Pill tone={STATE[state].tone}>{STATE[state].label}</Pill>}
        note={[to, sentAt].filter(Boolean).join(' · ') || undefined}
        actions={link
          ? <>
              <button type="button" data-form-copy onClick={() => act.copy(link)} style={btn('primary')}>{ui.copied ? 'Скопировано ✓' : 'Копировать ссылку'}</button>
              <a href={link} target="_blank" rel="noreferrer" data-form-open style={{ ...btn(), textDecoration: 'none', display: 'inline-block', boxSizing: 'border-box' }}>Открыть ↗</a>
            </>
          : form.canCreate
            ? <button type="button" data-form-create disabled={ui.busy} onClick={act.create} style={btn('primary', ui.busy)}>{ui.busy ? 'Формирую…' : 'Сформировать форму'}</button>
            : null}
      >
        {link ? <div data-form-url title={link} style={{ ...muted, marginTop: 4, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{link}</div> : null}
        {ui.error ? <div role="alert" style={errorText}>{ui.error}</div> : null}
      </Row>

      {form.total
        ? <Row
            data-form-progress=""
            title="Ответы"
            status={<span style={muted}>{form.answered} из {form.total}{form.unknown ? ` · не знают ${form.unknown}` : ''}</span>}
            actions={<button type="button" data-form-questions onClick={act.toQuestions} style={btn('link')}>Все вопросы →</button>}
          >
            <div style={{ marginTop: 8 }}><Progress value={form.answered} total={form.total} label="Отвечено" /></div>
            {form.requiredOpen.length
              ? <Fold data-form-required="" summary={`Обязательные без ответа · ${form.requiredOpen.length}`}>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {form.requiredOpen.map((q) => <li key={q.qid} style={{ margin: '3px 0' }}>{q.text} <span style={muted}>· {q.addressee}</span></li>)}
                  </ul>
                </Fold>
              : <div data-form-required="" style={{ ...muted, marginTop: 6 }}>Обязательные — все с ответом.</div>}
          </Row>
        : null}

      <Row
        data-form-inbox=""
        title="Входящие"
        status={<span style={muted}>{form.inbox.items.length}</span>}
        note={form.inbox.items.length ? undefined : state === 'sent' ? 'Ответов пока нет — заполненная форма появится здесь.' : 'Ответы придут сюда после отправки формы.'}
      >
        {form.inbox.items.length
          ? <ul style={{ listStyle: 'none', margin: '6px 0 0', padding: 0 }}>
              {form.inbox.items.map((it) => (
                <li key={it.id} data-inbox-item={it.id} style={{ padding: '8px 0', borderTop: '1px solid rgba(127,127,127,.14)' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px' }}>
                    <span style={{ fontWeight: 600 }}>{it.author ?? 'Без подписи'}</span>
                    <span style={muted}>{when(it.at)}</span>
                    <span style={{ flex: 1 }} />
                    <span data-rebuild={it.rebuild.state} style={{ maxWidth: '100%' }}>
                      <Pill tone={REBUILD_TONE[it.rebuild.state] ?? 'idle'} title={`Пересборка БФТ по этим ответам: ${it.rebuild.label}`}>{it.rebuild.label}</Pill>
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 8px', marginTop: 2 }}>
                    <span style={muted}>
                      Форма заполнена · {plural(it.saved, 'ответ', 'ответа', 'ответов')}{it.unknown ? `, не знают ${it.unknown}` : ''}{it.addressees.length ? ` · для: ${it.addressees.join(', ')}` : ''}
                    </span>
                    <button type="button" data-inbox-answers aria-expanded={!!ui.open[it.id]} onClick={() => act.toggle(it.id)} style={btn('link')}>{ui.open[it.id] ? 'Скрыть ответы' : 'Открыть ответы'}</button>
                  </div>
                  {ui.open[it.id]
                    ? <ul data-inbox-answers-list style={{ listStyle: 'none', margin: '6px 0 0', padding: '0 0 0 10px', borderLeft: '2px solid rgba(127,127,127,.3)' }}>
                        {it.items.length
                          ? it.items.map((a) => (
                              <li key={a.qid} style={{ margin: '6px 0' }}>
                                <div style={muted}>{a.question}{a.addressee ? ` · для: ${a.addressee}` : ''}</div>
                                <div style={{ whiteSpace: 'pre-wrap', fontStyle: a.status === 'unknown' ? 'italic' : undefined, opacity: a.status === 'unknown' ? 0.75 : 1 }}>{a.status === 'unknown' ? 'не знаю / не ко мне' : a.text}</div>
                              </li>
                            ))
                          : <li style={muted}>Тексты ответов не найдены в файле формы.</li>}
                      </ul>
                    : null}
                </li>
              ))}
            </ul>
          : null}
      </Row>
    </Section>
  )
}

/** Раздел с состоянием кнопок: копирование, выдача ссылки, открытые ответы, переход к «Вопросам». */
export function FormCard({ sessionId, form, loaded, openBft }: { sessionId: string; form: FormInfo | null | undefined; loaded: boolean; openBft(sessionId: string): void }): ReactElement {
  const [ui, setUi] = useState<FormCardUi>({ open: {}, copied: false, busy: false, error: '', created: null })
  const act: FormCardActions = {
    toggle: (id) => setUi((u) => ({ ...u, open: { ...u.open, [id]: !u.open[id] } })),
    copy: (url) => {
      void (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject(new Error('нет буфера обмена'))).then(
        () => { setUi((u) => ({ ...u, copied: true, error: '' })); setTimeout(() => setUi((u) => ({ ...u, copied: false })), 1500) },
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
