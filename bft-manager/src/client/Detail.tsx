/**
 * Детальная страница задачи (#bft/requests/12, #bft/board/40). Слева — сам документ
 * БФТ заявки (полный, если собран, иначе быстрая версия) с выгрузкой, вложения
 * (файлы задачи, материалы диалога, Confluence, JIRA), описание, форма вопросов и
 * входящие события. Справа — сводка: три роли (ADR-0032), статус, связанный БФТ,
 * история. Данные — overview трекера и маршруты портала customer-form
 * (bftList, sessionInfo, lifecycle, formInbox).
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  ageLabel, attachmentsOf, BFT_STATUSES, documentOf, linkedBftNote, openTarget, plainText, REQUEST_DOCS_PATH, REQUEST_REFRESH_MS, requestDocsOf, REQUEST_STATUSES, ROLES, roleMarkLabel, sessionInfoOf,
  type AttachmentRow, type BoardKind, type Card, type Overview, type PortalItem, type RequestDocs, type RoleKey, type SessionInfoLite,
} from '../model.js'
import { IconBack, IconChat, IconDoc, IconExternal, IconLink } from './icons.js'
import { CardMenu, PersonPicker, SlaBadge, StatusTag } from './parts.js'

interface TimelineEntry { at: string; kind?: string; actor?: string; summary?: string; stage?: string }
interface InboxEntry { id: string; at: string; author?: string; addressees?: string[]; saved?: number; unknown?: number; rebuild?: { state?: string; label?: string } }

const ACTOR: Record<string, string> = { customer: 'Заказчик', po: 'PO', model: 'Модель', system: 'Портал', team: 'Команда', board: 'Доска' }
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

/** Хроника цикла заявки, входящие события формы и связанные документы — из портала, по сессии заявки. */
type PortalDetail = { timeline?: TimelineEntry[] | undefined; inbox?: InboxEntry[] | undefined; docs?: RequestDocs | undefined; loading: boolean }
function usePortalDetail(sessionId: string | undefined): PortalDetail {
  const [state, setState] = useState<PortalDetail>({ loading: !!sessionId })
  useEffect(() => {
    if (!sessionId) { setState({ loading: false }); return }
    let alive = true
    setState({ loading: true })
    const q = `?session=${encodeURIComponent(sessionId)}`
    const load = () => void Promise.all([
      portalJson<{ timeline?: TimelineEntry[] }>(`api/customer-form.lifecycle${q}`),
      portalJson<{ items?: InboxEntry[] }>(`api/customer-form.formInbox${q}`),
      portalJson<{ docs?: unknown }>(`${REQUEST_DOCS_PATH}${q}`),
    ]).then(([cycle, inbox, docs]) => {
      // Портал не ответил на опросе — оставляем прежнее, а не пустоту.
      if (alive) setState((prev) => ({
        timeline: Array.isArray(cycle?.timeline) ? cycle.timeline : prev.timeline,
        inbox: Array.isArray(inbox?.items) ? inbox.items : prev.inbox,
        docs: requestDocsOf(docs?.docs) ?? prev.docs,
        loading: false,
      }))
    })
    load()
    // Пока страница открыта — опрос, как у «Информации» чата: публикация двигает статус и документы.
    const timer = setInterval(load, REQUEST_REFRESH_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [sessionId])
  return state
}

/** Вкладка «Информация» портала: материалы диалога, ссылки Confluence и JIRA (RPC, как у оболочки). */
function useSessionInfo(sessionId: string | undefined): SessionInfoLite | undefined {
  const [info, setInfo] = useState<SessionInfoLite>()
  useEffect(() => {
    setInfo(undefined)
    if (!sessionId) return
    let alive = true
    void (async () => {
      try {
        const res = await fetch(new URL('api/customer-form.sessionInfo', document.baseURI), {
          method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rpcId: 'bm-info', payload: { sessionId } }),
        })
        if (!res.ok) return
        const body = await res.json() as { result?: { ok?: boolean; value?: unknown } }
        if (alive && body.result?.ok) setInfo(sessionInfoOf(body.result.value))
      } catch { /* портал не ответил — вложения только из трекера */ }
    })()
    return () => { alive = false }
  }, [sessionId])
  return info
}

export function Detail({ kind, card, data, portal, sessions, onBack, onOpenTask, onMove, onRole }: {
  kind: BoardKind
  card: Card
  data: Overview
  portal: PortalItem | undefined
  sessions: ReadonlyMap<number, string>
  onBack(): void
  onOpenTask(kind: BoardKind, id: number): void
  onMove(status: string): void
  onRole(role: RoleKey, personId: number | null): void
}): ReactElement {
  const target = openTarget(card, sessions)
  const sessionId = portal?.sessionId ?? (target.kind === 'chat' ? target.sessionId : undefined)
  const detail = usePortalDetail(sessionId)
  const info = useSessionInfo(sessionId)
  const statuses = data[kind].columns.length ? data[kind].columns.map((c) => c.title) : kind === 'bft' ? BFT_STATUSES : REQUEST_STATUSES
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  const description = plainText(card.description)
  const otherKind: BoardKind = kind === 'requests' ? 'bft' : 'requests'
  const openChat = () => { if (target.kind === 'chat') location.assign(new URL(target.href, document.baseURI).toString()) }
  const form = portal?.artifacts.find((a) => a.kind === 'form')
  const doc = documentOf(portal)
  // Форма вопросов — в своём разделе с ответами; тикет трекера — кнопка «Vikunja» в шапке; документ — отдельно.
  // Связанные документы: свежий опрос страницы, до него — из списка доски (одна модель с «Информацией»).
  const docs = detail.docs ?? portal?.docs
  const files = attachmentsOf(card, portal, info, target.kind === 'chat' ? new URL(target.href, document.baseURI).toString() : undefined, docs)
  const history = historyOf(card, detail.timeline)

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
          <Section title="Документ БФТ" hint={doc ? (doc.kind === 'deep' ? 'полный' : 'быстрая версия') : portal?.stageLabel}>
            {doc ? (
              <div className="bm-docview" data-bft-doc={doc.kind}>
                <div className="bm-docview-bar">
                  <span className="bm-doc-ico"><IconDoc size={16} /></span>
                  <span className="bm-doc-main">
                    <b>{doc.label}</b>
                    <span className="bm-muted">{[doc.note, doc.pendingDeep ? `${doc.pendingDeep} — показана быстрая версия` : ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="bm-docview-actions">
                    <Button variant="outline" size="sm" icon={<IconExternal size={14} />} onClick={() => window.open(doc.url, '_blank', 'noopener')}>Открыть во вкладке</Button>
                    {doc.downloads.length ? (
                      <span className="bm-doc-dl" aria-label="Скачать">
                        {doc.downloads.map((d) => <a key={d.format} href={d.url} className="bm-chip" download title={`Скачать .${d.format}`}>.{d.format}</a>)}
                      </span>
                    ) : null}
                  </span>
                </div>
                <iframe className="bm-docframe" src={doc.url} title={`${doc.label} — заявка #${card.id}`} loading="lazy" />
              </div>
            ) : (
              <p className="bm-muted bm-p">{sessionId
                ? `Документа БФТ ещё нет${portal?.stageLabel ? ` — ${portal.stageLabel.toLowerCase()}` : ''}. Он появится, когда модель соберёт первичные требования.`
                : 'Задачу завели не через диалог заказчика — документа БФТ в портале у неё нет.'}</p>
            )}
          </Section>

          <Section title="Вложения" hint={files.length ? String(files.length) : undefined}>
            {files.length ? (
              <ul className="bm-docs">
                {files.map((f) => <AttachmentItem key={f.key} row={f} />)}
              </ul>
            ) : (
              <p className="bm-muted bm-p">Файлов, материалов диалога и ссылок Confluence/JIRA у заявки пока нет.</p>
            )}
          </Section>

          <Section title="Описание">
            {description
              ? <div className="bm-prose">{description}</div>
              : <p className="bm-muted bm-p">Описание в трекере не заполнено{target.kind === 'chat' ? ' — суть запроса в чате заявки.' : '.'}</p>}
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
            {ROLES.map((r) => {
              const person = r.key === 'analyst' ? card.assignee : card.roles[r.key]
              return (
                <Field key={r.key} label={r.label} hint={r.hint}>
                  <span className="bm-role-pick" data-role={r.key}>
                    <PersonPicker
                      people={data.people}
                      value={person?.id}
                      current={person}
                      onChange={(id) => onRole(r.key, id)}
                      onClear={r.key === 'analyst' ? undefined : () => onRole(r.key, null)}
                      placeholder="Назначить"
                      className="bm-select"
                    />
                  </span>
                  {r.key === 'po' && (docs?.jira ?? info?.jira) ? (
                    <a className="bm-chip bm-chip--bft" href={(docs?.jira ?? info?.jira)!.url} target="_blank" rel="noopener" title="PO относится к эпику JIRA заявки">эпик {(docs?.jira ?? info?.jira)!.key}</a>
                  ) : null}
                </Field>
              )
            })}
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
              <p className="bm-muted bm-p" data-bft-doc-state={docs?.bft.state ?? ''}>{kind === 'requests' ? linkedBftNote(docs, !!sessionId) : 'Запросов не прикреплено.'}</p>
            )}
          </div>

          <div className="bm-panel">
            <h3 className="bm-panel-title">История</h3>
            <ol className="bm-timeline">
              {history.map((t, i) => (
                <li key={`${t.at}:${i}`} data-history={t.kind}>
                  <span className={`bm-tl-dot${t.now ? ' bm-tl-dot--now' : ''}${t.kind === 'role' ? ' bm-tl-dot--role' : ''}`} />
                  <span className="bm-tl-body">
                    <span>{t.text}</span>
                    <span className="bm-muted">{t.sub}</span>
                  </span>
                </li>
              ))}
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

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactElement {
  return <div className="bm-kv"><span className="bm-kv-k" title={hint}>{label}</span><span className="bm-kv-v">{children}</span></div>
}

const SOURCE: Record<AttachmentRow['source'], string> = { tracker: 'Файл', material: 'Материал', confluence: 'Confluence', jira: 'JIRA', portal: 'Портал' }

function AttachmentItem({ row }: { row: AttachmentRow }): ReactElement {
  const external = row.source === 'confluence' || row.source === 'jira'
  return (
    <li className="bm-doc" data-attachment={row.source}>
      <span className="bm-doc-ico">{external ? <IconLink size={16} /> : <IconDoc size={16} />}</span>
      <span className="bm-doc-main">
        {row.href
          ? <a href={row.href} {...(row.download ? { download: '' } : { target: '_blank', rel: 'noopener' })}>{row.label}</a>
          : <span>{row.label}</span>}
        {row.note ? <span className="bm-muted">{row.note}</span> : null}
      </span>
      <span className="bm-chip">{row.download ? 'скачать' : SOURCE[row.source]}</span>
    </li>
  )
}

interface HistoryRow { at: string; text: string; sub: string; kind: 'portal' | 'role' | 'task'; now?: boolean }

/** История: хроника портала (или статус и создание задачи) + отметки ролей доски, новые сверху. */
function historyOf(card: Card, timeline: TimelineEntry[] | undefined): HistoryRow[] {
  const base: HistoryRow[] = timeline?.length
    ? timeline.map((t) => ({ at: t.at, text: t.summary || t.kind || '', sub: `${when(t.at)}${t.actor ? ` · ${ACTOR[t.actor] ?? t.actor}` : ''}`, kind: 'portal' }))
    : [
        { at: card.created, text: 'Задача заведена', sub: when(card.created), kind: 'task' },
        { at: card.since, text: `В статусе «${card.status}»`, sub: `с ${when(card.since)}${card.sinceExact ? '' : ' (не позже)'}`, kind: 'task', now: true },
      ]
  const roles: HistoryRow[] = card.roleLog.map((m) => ({ at: m.at, text: roleMarkLabel(m), sub: `${when(m.at)} · ${ACTOR.board}`, kind: 'role' }))
  return [...base, ...roles]
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (Date.parse(b.row.at) || 0) - (Date.parse(a.row.at) || 0) || b.i - a.i)
    .map(({ row }) => row)
    .slice(0, 40)
}
