/**
 * Детальная страница задачи (#bft/requests/12, #bft/board/40): описание,
 * статус и история, ответственный, связанный БФТ и документы заявки, чат,
 * форма вопросов и входящие события. Раскладка — как детальный экран первой
 * версии (основная колонка + боковая сводка); данные — overview трекера и
 * маршруты портала customer-form (bftList, lifecycle, formInbox).
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  ageLabel, BFT_STATUSES, openTarget, plainText, REQUEST_STATUSES,
  type BoardKind, type Card, type Overview, type PortalItem,
} from '../model.js'
import { IconBack, IconChat, IconDoc, IconExternal } from './icons.js'
import { CardMenu, PersonPicker, SlaBadge, StatusTag } from './parts.js'

interface TimelineEntry { at: string; kind?: string; actor?: string; summary?: string; stage?: string }
interface InboxEntry { id: string; at: string; author?: string; addressees?: string[]; saved?: number; unknown?: number; rebuild?: { state?: string; label?: string } }

const ACTOR: Record<string, string> = { customer: 'Заказчик', po: 'PO', model: 'Модель', system: 'Портал', team: 'Команда' }
const WAIT: Record<string, string> = { customer: 'заказчика', po: 'PO', model: 'модель' }

const when = (iso: string) => {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : iso
}
const day = (iso: string) => {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : '—'
}

async function portalJson<T>(path: string): Promise<T | undefined> {
  try {
    const res = await fetch(new URL(path, document.baseURI), { cache: 'no-store' })
    if (!res.ok) return undefined
    const body = await res.json() as { ok?: boolean } & T
    return body.ok === false ? undefined : body
  } catch { return undefined }
}

/** Хроника цикла заявки и входящие события формы — из портала, по сессии заявки. */
function usePortalDetail(sessionId: string | undefined): { timeline?: TimelineEntry[]; inbox?: InboxEntry[]; loading: boolean } {
  const [state, setState] = useState<{ timeline?: TimelineEntry[]; inbox?: InboxEntry[]; loading: boolean }>({ loading: !!sessionId })
  useEffect(() => {
    if (!sessionId) { setState({ loading: false }); return }
    let alive = true
    setState({ loading: true })
    const q = `?session=${encodeURIComponent(sessionId)}`
    void Promise.all([
      portalJson<{ timeline?: TimelineEntry[] }>(`api/customer-form.lifecycle${q}`),
      portalJson<{ items?: InboxEntry[] }>(`api/customer-form.formInbox${q}`),
    ]).then(([cycle, inbox]) => {
      if (alive) setState({ timeline: Array.isArray(cycle?.timeline) ? cycle.timeline : undefined, inbox: Array.isArray(inbox?.items) ? inbox.items : undefined, loading: false })
    })
    return () => { alive = false }
  }, [sessionId])
  return state
}

export function Detail({ kind, card, data, portal, sessions, onBack, onOpenTask, onMove, onAssign }: {
  kind: BoardKind
  card: Card
  data: Overview
  portal: PortalItem | undefined
  sessions: ReadonlyMap<number, string>
  onBack(): void
  onOpenTask(kind: BoardKind, id: number): void
  onMove(status: string): void
  onAssign(personId: number): void
}): ReactElement {
  const target = openTarget(card, sessions)
  const sessionId = portal?.sessionId ?? (target.kind === 'chat' ? target.sessionId : undefined)
  const detail = usePortalDetail(sessionId)
  const statuses = data[kind].columns.length ? data[kind].columns.map((c) => c.title) : kind === 'bft' ? BFT_STATUSES : REQUEST_STATUSES
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  const description = plainText(card.description)
  const otherKind: BoardKind = kind === 'requests' ? 'bft' : 'requests'
  const openChat = () => { if (target.kind === 'chat') location.assign(new URL(target.href, document.baseURI).toString()) }
  const form = portal?.artifacts.find((a) => a.kind === 'form')
  // Форма вопросов — в своём разделе с ответами; тикет трекера — кнопка «Vikunja» в шапке.
  const docs = portal?.artifacts.filter((a) => a.kind !== 'ticket' && a.kind !== 'form') ?? []

  return (
    <div className="bm-detail" data-bft-detail={card.id}>
      <div className="bm-detail-bar">
        <Button variant="ghost" size="sm" icon={<IconBack size={14} />} onClick={onBack}>{kind === 'bft' ? 'Доска БФТ' : 'Входящие запросы'}</Button>
        <span className="bm-crumb">/ #{card.id}</span>
      </div>

      <header className="bm-detail-head">
        <div className="bm-detail-kicker">
          <span className="bm-card-id">{kind === 'bft' ? 'Проработка БФТ' : 'Запрос'} #{card.id}</span>
          <span className="bm-muted">создан {day(card.created)}</span>
        </div>
        <h2 className="bm-detail-title">{title}</h2>
        <div className="bm-detail-actions">
          <CardMenu
            statuses={statuses}
            current={card.status}
            onSelect={onMove}
            anchor={(toggle) => (
              <button type="button" className="bm-status-btn" onClick={toggle} title="Сменить статус">
                <StatusTag status={card.status} /><span aria-hidden className="bm-caret">▾</span>
              </button>
            )}
          />
          <SlaBadge card={card} />
          <span className="bm-spacer" />
          {target.kind === 'chat' ? <Button variant="primary" size="sm" icon={<IconChat size={14} />} onClick={openChat}>Открыть чат заявки</Button> : null}
          {card.url ? <Button variant="outline" size="sm" icon={<IconExternal size={14} />} onClick={() => window.open(card.url, '_blank', 'noopener')}>Vikunja</Button> : null}
        </div>
      </header>

      <div className="bm-detail-grid">
        <main className="bm-detail-main">
          <Section title="Описание">
            {description
              ? <div className="bm-prose">{description}</div>
              : <p className="bm-muted bm-p">Описание в трекере не заполнено{target.kind === 'chat' ? ' — суть запроса в чате заявки.' : '.'}</p>}
          </Section>

          <Section title="Документы заявки" hint={portal?.stageLabel}>
            {docs.length ? (
              <ul className="bm-docs">
                {docs.map((a) => (
                  <li key={`${a.kind}:${a.url}`} className="bm-doc">
                    <span className="bm-doc-ico"><IconDoc size={16} /></span>
                    <span className="bm-doc-main">
                      <a href={a.url} target="_blank" rel="noopener">{a.label}</a>
                      {a.note ? <span className="bm-muted">{a.note}</span> : null}
                    </span>
                    {a.downloads?.length ? (
                      <span className="bm-doc-dl">
                        {a.downloads.map((d) => <a key={d.format} href={d.url} className="bm-chip" download>{d.format}</a>)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="bm-muted bm-p">{sessionId ? 'Документов по заявке пока нет.' : 'Задачу завели не через диалог заказчика — документов портала у неё нет.'}</p>
            )}
          </Section>

          {sessionId && (form || detail.inbox?.length) ? (
            <Section title="Форма и входящие события" hint={portal?.questions ? `ответов ${portal.questions.answered} из ${portal.questions.total}` : undefined}>
              {form ? (
                <div className="bm-form-link">
                  <a href={form.url} target="_blank" rel="noopener">{form.label}</a>
                  {form.note ? <span className="bm-muted">{form.note}</span> : null}
                </div>
              ) : null}
              {portal?.questions ? (
                <div className="bm-progress" title={`Ответов ${portal.questions.answered} из ${portal.questions.total}`}>
                  <i style={{ width: `${portal.questions.total ? Math.round((portal.questions.answered / portal.questions.total) * 100) : 0}%` }} />
                </div>
              ) : null}
              {detail.inbox?.length ? (
                <ul className="bm-events">
                  {detail.inbox.map((e) => (
                    <li key={e.id}>
                      <span className="bm-muted">{when(e.at)}</span>
                      <span><b>{e.author || 'Без подписи'}</b>{e.addressees?.length ? ` → ${e.addressees.join(', ')}` : ''} · ответов {e.saved ?? 0}{e.unknown ? `, «не знаю» ${e.unknown}` : ''}</span>
                      {e.rebuild?.label ? <span className="bm-muted">{e.rebuild.label}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : <p className="bm-muted bm-p">Ответов по форме пока не было.</p>}
            </Section>
          ) : null}
        </main>

        <aside className="bm-detail-side">
          <div className="bm-panel">
            <Field label="Ответственный">
              <PersonPicker people={data.people} value={card.assignee?.id} onChange={onAssign} placeholder="Назначить" className="bm-select" />
            </Field>
            <Field label="Статус"><StatusTag status={card.status} /> <span className="bm-muted">{card.sinceExact ? '' : '≥ '}{ageLabel(card.since)}</span></Field>
            {portal?.stageLabel ? <Field label="Стадия документа">{portal.stageLabel}</Field> : null}
            {portal?.lifecycle?.waitingFor.length ? <Field label="Ждём">{portal.lifecycle.waitingFor.map((w) => WAIT[w] ?? w.replace(/^team:/, '')).join(', ')}</Field> : null}
            {portal?.lifecycle?.round ? <Field label="Раунд согласования">{portal.lifecycle.round}</Field> : null}
          </div>

          <div className="bm-panel">
            <h3 className="bm-panel-title">{kind === 'requests' ? 'Связанный БФТ' : 'Запросы заказчика'}</h3>
            {card.links.length ? (
              <ul className="bm-links">
                {card.links.map((l) => (
                  <li key={l.id}>
                    <button type="button" className="bm-link" onClick={() => onOpenTask(otherKind, l.id)}>
                      <span className="bm-card-id">#{l.id}</span>
                      <span className="bm-link-title">{l.title.replace(/^Проработка БФТ:\s*/, '')}</span>
                      {l.status ? <StatusTag status={l.status} /> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="bm-muted bm-p">{kind === 'requests' ? 'БФТ появится, когда запрос перейдёт в «Ожидает PO».' : 'Запросов не прикреплено.'}</p>
            )}
          </div>

          <div className="bm-panel">
            <h3 className="bm-panel-title">История</h3>
            <ol className="bm-timeline">
              {[...(detail.timeline ?? [])].reverse().slice(0, 30).map((t, i) => (
                <li key={`${t.at}:${i}`}>
                  <span className="bm-tl-dot" />
                  <span className="bm-tl-body">
                    <span>{t.summary || t.kind}</span>
                    <span className="bm-muted">{when(t.at)}{t.actor ? ` · ${ACTOR[t.actor] ?? t.actor}` : ''}</span>
                  </span>
                </li>
              ))}
              {!detail.timeline?.length ? (
                <>
                  <li><span className="bm-tl-dot bm-tl-dot--now" /><span className="bm-tl-body"><span>В статусе «{card.status}»</span><span className="bm-muted">с {when(card.since)}{card.sinceExact ? '' : ' (не позже)'}</span></span></li>
                  <li><span className="bm-tl-dot" /><span className="bm-tl-body"><span>Задача заведена</span><span className="bm-muted">{when(card.created)}</span></span></li>
                </>
              ) : null}
            </ol>
            {detail.loading ? <p className="bm-muted bm-p">Загружаю хронику заявки…</p> : null}
          </div>
        </aside>
      </div>
    </div>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string | undefined; children: ReactNode }): ReactElement {
  return (
    <section className="bm-section">
      <h3 className="bm-section-title">{title}{hint ? <Tag tone="quiet">{hint}</Tag> : null}</h3>
      {children}
    </section>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return <div className="bm-kv"><span className="bm-kv-k">{label}</span><span className="bm-kv-v">{children}</span></div>
}
