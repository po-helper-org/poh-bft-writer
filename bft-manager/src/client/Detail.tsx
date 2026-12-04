/**
 * Детальная страница задачи (#bft/requests/12, #bft/board/40) — на всю ширину.
 *
 *  - Шапка: номер и название, статус (меню смены), SLA — только при внимании или просрочке,
 *    кого ждём, назначенные роли (ADR-0032), связь с другой воронкой, «Открыть чат заявки».
 *  - Вкладка «Документ БФТ» — главная рабочая зона: документ заявки (полный, если собран,
 *    иначе быстрая версия) во всю ширину и высоту. Его боковые панели «Вопросы/Планирование/
 *    Отгрузить в прод» (ADR-0029, `.cs-sb`) от 1180 px сдвигают текст, а не ложатся поверх, —
 *    поэтому постоянной колонки сведений рядом с документом нет.
 *  - Вкладка «Сведения» — те же поля и тексты, что во вкладке «Информация» чата заявки
 *    (заявка, документы, форма запросов, материалы), плюс роли, описание, связи и история.
 *
 * Данные: overview трекера и портал customer-form (client/portalApi.ts); вся логика —
 * в model.ts (docStates, historyOf, cardView, …).
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { Button, Menu, SegmentedTabs, Tag, type MenuEntry, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  attachmentsOf, BFT_STATUSES, bftDocLabel, cardView, docStates, documentOf, historyOf, linkedBftNote, openTarget, plainText, portalPath, REQUEST_REFRESH_MS, REQUEST_STATUSES, ROLES, shortWhen, waitingLabel,
  type AttachmentRow, type BoardKind, type Card, type DocState, type DocTone, type Overview, type PortalItem, type RequestDocs, type RoleKey, type SessionInfoLite, type TimelineEntry,
} from '../model.js'
import { IconBack, IconChat, IconDoc, IconExternal, IconLink, IconMore } from './icons.js'
import { Avatar, CardMenu, PersonPicker, StatusTag } from './parts.js'
import { goPortal, loadRequestDocs, loadRequestInfo, loadTimeline, portalHref } from './portalApi.js'

const day = (iso: string) => {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }) : '—'
}

/**
 * Сведения заявки из портала: «Информация» (sessionInfo), связанные документы и хроника.
 * Пока страница открыта — опрос (REQUEST_REFRESH_MS): публикация двигает статус и документы.
 * Портал не ответил на опросе — оставляем прежнее, а не пустоту. Нет сессии — только трекер.
 */
type PortalDetail = { info?: SessionInfoLite | undefined; docs?: RequestDocs | undefined; timeline?: TimelineEntry[] | undefined; loading: boolean }
function usePortalDetail(sessionId: string | undefined): PortalDetail {
  const [state, setState] = useState<PortalDetail>({ loading: !!sessionId })
  useEffect(() => {
    if (!sessionId) { setState({ loading: false }); return }
    let alive = true
    setState({ loading: true })
    const load = () => void Promise.all([loadRequestInfo(sessionId), loadRequestDocs(sessionId), loadTimeline(sessionId)]).then(([info, docs, timeline]) => {
      if (alive) setState((prev) => ({ info: info ?? prev.info, docs: docs ?? info?.docs ?? prev.docs, timeline: timeline ?? prev.timeline, loading: false }))
    })
    load()
    const timer = setInterval(load, REQUEST_REFRESH_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [sessionId])
  return state
}

type DetailTab = 'doc' | 'info'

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
  const doc = documentOf(portal)
  // Связанные документы: свежий опрос страницы, до него — из списка доски (одна модель с «Информацией»).
  const docs = detail.docs ?? portal?.docs
  // Выгрузка полного БФТ — по связанным документам (в т.ч. готовая версия на пересборке), иначе — артефакт списка.
  const downloads = docs ? docs.deep.downloads.map((d) => ({ format: d.format, url: portalPath(d.url) })) : doc?.downloads ?? []
  const [tab, setTab] = useState<DetailTab>(doc ? 'doc' : 'info')
  useEffect(() => { if (!doc && tab === 'doc' && portal) setTab('info') }, [doc, tab, portal])
  const statuses = data[kind].columns.length ? data[kind].columns.map((c) => c.title) : kind === 'bft' ? BFT_STATUSES : REQUEST_STATUSES
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  const view = cardView(kind, card, portal)
  const waiting = waitingLabel(portal?.lifecycle?.waitingFor)
  const chatHref = target.kind === 'chat' ? portalHref(target.href) : undefined
  const otherKind: BoardKind = kind === 'requests' ? 'bft' : 'requests'
  const missingRoles = ROLES.filter((r) => !view.roles.some((v) => v.role.key === r.key))

  const more: MenuEntry[] = [
    ...(card.url ? [{ id: 'tracker', label: 'Открыть в Vikunja', icon: <IconExternal size={16} /> }] : []),
    ...(doc ? [{ id: 'doc', label: 'Документ в новой вкладке', icon: <IconDoc size={16} /> }] : []),
  ]

  return (
    <div className="bm-detail" data-bft-detail={card.id} data-tab={tab}>
      <header className="bm-dh">
        <div className="bm-dh-row">
          <Button variant="ghost" size="sm" icon={<IconBack size={14} />} onClick={onBack} title="К доске">{kind === 'bft' ? 'Доска БФТ' : 'Входящие'}</Button>
          <span className="bm-crumb">/</span>
          <span className="bm-card-id">{kind === 'bft' ? 'Проработка БФТ' : 'Запрос'} #{card.id}</span>
          <h2 className="bm-dh-title" title={title}>{title}</h2>
          <span className="bm-spacer" />
          {target.kind === 'chat' ? <Button variant="primary" size="sm" icon={<IconChat size={14} />} onClick={() => goPortal(target.href)}>Открыть чат заявки</Button> : null}
          {more.length ? <MoreMenu items={more} onSelect={(id) => {
            if (id === 'tracker') window.open(card.url, '_blank', 'noopener')
            if (id === 'doc' && doc) window.open(doc.url, '_blank', 'noopener')
          }} /> : null}
        </div>
        <div className="bm-facts" aria-label="Сводка задачи">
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
          {view.sla
            ? <span className="bm-sla" data-tone={view.sla.tone} title={`В статусе «${card.status}» ${view.sla.label}`}>{view.sla.label}</span>
            : <span className="bm-muted" title={`В статусе «${card.status}»`}>{view.age} в статусе</span>}
          {waiting ? <span className="bm-fact" data-mine={view.stage?.mine ? '' : undefined}>Ждём {waiting}</span> : null}
          {view.stage && !waiting ? <span className="bm-fact">{view.stage.text}</span> : null}
          <span className="bm-sep" />
          {view.roles.map((r) => (
            <span key={r.role.key} className="bm-fact bm-fact--role" title={`${r.role.label}: ${r.person.name}`}>
              <i>{r.role.short}</i><Avatar person={r.person} size={18} /><span>{r.person.name}</span>
            </span>
          ))}
          {missingRoles.length ? (
            <button type="button" className="bm-linkbtn" onClick={() => setTab('info')} title={missingRoles.map((r) => r.label).join(', ')}>
              {view.roles.length ? '+ роль' : 'Назначить роли'}
            </button>
          ) : null}
          {card.links.length || docs?.bft.hasDocument ? <span className="bm-sep" /> : null}
          {!card.links.length && docs?.bft.hasDocument && kind === 'requests'
            ? <span className="bm-chip bm-chip--bft" data-bft-doc-state={docs.bft.state} title="Задачи проработки на доске БФТ нет — её заводит перенос в «Ожидает PO»"><IconDoc size={12} />{docs.bft.label}</span>
            : null}
          {card.links.slice(0, 2).map((l) => (
            <button key={l.id} type="button" className="bm-chip bm-chip--bft" onClick={() => onOpenTask(otherKind, l.id)} title={l.title}>
              <IconDoc size={12} />{kind === 'requests' ? 'БФТ' : 'Запрос'} #{l.id}{l.status ? ` · ${l.status}` : ''}
            </button>
          ))}
        </div>
        <div className="bm-dh-tabs">
          <SegmentedTabs
            label="Вид задачи"
            value={tab}
            onChange={(t: DetailTab) => setTab(t)}
            items={[
              { value: 'doc', label: doc ? (doc.kind === 'deep' ? 'Документ БФТ' : 'Быстрая версия БФТ') : 'Документ БФТ', id: 'bm-dt-doc', panelId: 'bm-dp-doc' },
              { value: 'info', label: 'Сведения', id: 'bm-dt-info', panelId: 'bm-dp-info' },
            ]}
          />
          {tab === 'doc' && doc ? (
            <span className="bm-docbar">
              <span className="bm-muted">{[`${doc.label}${doc.note ? ` ${doc.note}` : ''}`, doc.pendingDeep ? `${doc.pendingDeep} — показана быстрая версия` : ''].filter(Boolean).join(' · ')}</span>
              {downloads.map((d) => <a key={d.format} href={d.url} className="bm-chip" download title={`Скачать .${d.format}`}>.{d.format}</a>)}
              <Button variant="ghost" size="sm" icon={<IconExternal size={14} />} onClick={() => window.open(doc.url, '_blank', 'noopener')} title="Открыть документ в новой вкладке">Во вкладке</Button>
            </span>
          ) : null}
        </div>
      </header>

      {tab === 'doc' ? (
        <div className="bm-dbody bm-dbody--doc" id="bm-dp-doc" role="tabpanel">
          {doc
            ? <iframe className="bm-docframe" src={doc.url} title={`${doc.label} — заявка #${card.id}`} />
            : (
              <div className="bm-empty">
                <b>Документа БФТ ещё нет</b>
                <span>{sessionId ? `${portal?.stageLabel ? `${portal.stageLabel}. ` : ''}Он появится, когда модель соберёт первичные требования.` : 'Задачу завели не через диалог заказчика — документа БФТ в портале у неё нет.'}</span>
              </div>
            )}
        </div>
      ) : (
        <div className="bm-dbody bm-dbody--info" id="bm-dp-info" role="tabpanel">
          <Info kind={kind} card={card} data={data} portal={portal} info={detail.info} docs={docs} hasChat={!!sessionId} timeline={detail.timeline} loading={detail.loading} chatHref={chatHref} onOpenTask={onOpenTask} onRole={onRole} onOpenDoc={doc ? () => setTab('doc') : undefined} />
        </div>
      )}
    </div>
  )
}

function MoreMenu({ items, onSelect }: { items: MenuEntry[]; onSelect(id: string): void }): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      onClose={() => setOpen(false)}
      align="end"
      items={items}
      onSelect={(id) => { setOpen(false); onSelect(id) }}
      anchor={<Button variant="ghost" size="sm" icon={<IconMore size={16} />} aria-label="Ещё" title="Ещё" onClick={() => setOpen((v) => !v)} />}
    />
  )
}

/** Тон состояния документа («Информация») → тон тега DSH. */
const TAG_TONE: Record<DocTone, TagTone> = { ok: 'success', wait: 'warning', progress: 'info', error: 'danger', idle: 'quiet' }
const StateTag = ({ state }: { state: DocState }) => <Tag tone={TAG_TONE[state.tone]}>{state.label}</Tag>

/** Вкладка «Сведения»: слева — то же, что «Информация» чата, справа — связи и история. */
function Info({ kind, card, data, portal, info, docs, hasChat, timeline, loading, chatHref, onOpenTask, onRole, onOpenDoc }: {
  kind: BoardKind
  card: Card
  data: Overview
  portal: PortalItem | undefined
  info: SessionInfoLite | undefined
  docs: RequestDocs | undefined
  hasChat: boolean
  timeline: TimelineEntry[] | undefined
  loading: boolean
  chatHref: string | undefined
  onOpenTask(kind: BoardKind, id: number): void
  onRole(role: RoleKey, personId: number | null): void
  onOpenDoc?: () => void
}): ReactElement {
  const description = plainText(card.description)
  const files = attachmentsOf(card, portal, info, chatHref, docs).filter((f) => f.source !== 'confluence' && f.source !== 'jira')
  const history = historyOf(card, timeline)
  // Тексты документов — те же, что во «Информации» чата: при связанных документах — из них.
  const states = info || docs ? docStates({ ...info, ...(docs ? { docs } : {}) }) : undefined
  const jira = docs?.jira ?? info?.jira
  const otherKind: BoardKind = kind === 'requests' ? 'bft' : 'requests'
  const bft = kind === 'requests' ? card.links[0] : undefined
  const form = info?.form
  const lc = portal?.lifecycle

  return (
    <div className="bm-info">
      <div className="bm-info-main">
        <Panel title={kind === 'bft' ? 'Проработка БФТ' : 'Заявка'}>
          <Field label={kind === 'bft' ? 'Статус БФТ' : 'Статус запроса'}><StatusTag status={card.status} /></Field>
          {kind === 'requests' ? (
            <Field label="Статус БФТ">
              {bft ? <><StatusTag status={bft.status ?? '—'} /><span className="bm-muted">#{bft.id}</span></> : <span className="bm-muted" data-bft-doc-state={docs?.bft.state ?? ''}>{bftDocLabel(docs)}</span>}
            </Field>
          ) : null}
          {portal?.stageLabel ? <Field label="Стадия документа">{portal.stageLabel}</Field> : null}
          {lc?.waitingFor.length ? <Field label="Ждём">{waitingLabel(lc.waitingFor)}</Field> : null}
          {lc?.round ? <Field label="Раунд согласования">{lc.round}</Field> : null}
          {info || docs ? (
            <Field label="Ссылка на JIRA">
              {jira ? <a className="bm-a" href={jira.url} target="_blank" rel="noopener">{jira.key}</a> : <span className="bm-muted">не указана — поставить в «Информации» чата</span>}
              {docs?.jira?.story ? <a className="bm-chip" href={docs.jira.story.url} target="_blank" rel="noopener" title="История, заведённая «Отгрузить в прод»">история {docs.jira.story.key}</a> : null}
              {docs?.jira?.shippedAt ? <span className="bm-muted">отгружено {shortWhen(docs.jira.shippedAt)}</span> : null}
            </Field>
          ) : null}
          <Field label="Создан">{day(card.created)}</Field>
        </Panel>

        <Panel title="Роли" id="bm-roles">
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
                {r.key === 'po' && jira ? <a className="bm-chip bm-chip--bft" href={(docs?.jira?.epic ?? jira).url} target="_blank" rel="noopener" title="PO относится к эпику JIRA заявки">эпик {(docs?.jira?.epic ?? jira).key}</a> : null}
              </Field>
            )
          })}
        </Panel>

        <Panel title="Документы">
          {states ? (
            <ul className="bm-rows">
              <DocRow title="Сценарий приёмки" state={states.demo} />
              <DocRow title="Быстрая версия БФТ" state={states.fast} action={onOpenDoc && states.fast.tone !== 'idle' && states.deep.tone === 'idle' ? <button type="button" className="bm-linkbtn" onClick={onOpenDoc}>Открыть</button> : undefined} />
              <DocRow title="Полный БФТ" state={states.deep} action={onOpenDoc && states.deep.tone !== 'idle' ? <button type="button" className="bm-linkbtn" onClick={onOpenDoc}>Открыть</button> : undefined} />
              <DocRow title="Confluence" state={states.confluence} action={(docs?.confluence ?? info?.confluence) ? <a className="bm-linkbtn" href={(docs?.confluence ?? info?.confluence)!.url} target="_blank" rel="noopener">Открыть ↗</a> : undefined} />
            </ul>
          ) : (
            <p className="bm-muted bm-p">{loading ? 'Загружаю сведения заявки…' : chatHref ? 'Портал не ответил — состояние документов видно в чате заявки.' : 'Задачу завели не через диалог заказчика — документов портала у неё нет.'}</p>
          )}
        </Panel>

        {form && states ? (
          <Panel title="Форма запросов" aside={form.total ? `отвечено ${form.answered} из ${form.total}` : undefined}>
            <ul className="bm-rows">
              <DocRow
                title={form.link ? 'Ссылка на форму' : 'Форма вопросов'}
                state={states.form}
                note={[form.to.length ? `Кому: ${form.to.join(', ')}` : '', form.link && form.publishedAt ? `ссылка выдана ${shortWhen(form.publishedAt)}` : ''].filter(Boolean).join(' · ') || undefined}
                action={form.link ? <a className="bm-linkbtn" href={form.link} target="_blank" rel="noopener">Открыть ↗</a> : undefined}
              />
              {form.total ? (
                <li className="bm-row">
                  <span className="bm-row-main">
                    <b>Ответы</b>
                    <span className="bm-progress" title={`Отвечено ${form.answered} из ${form.total}`}><i style={{ width: `${Math.round((form.answered / form.total) * 100)}%` }} /></span>
                    <span className="bm-muted">{form.answered} из {form.total}{form.unknown ? ` · не знают ${form.unknown}` : ''}{form.requiredOpen ? ` · обязательные без ответа: ${form.requiredOpen}` : ' · обязательные — все с ответом'}</span>
                  </span>
                </li>
              ) : null}
              {form.inbox.map((it) => (
                <li key={it.id} className="bm-row" data-inbox={it.id}>
                  <span className="bm-row-main">
                    <b>{it.author ?? 'Без подписи'} <span className="bm-muted">{shortWhen(it.at)}</span></b>
                    <span className="bm-muted">Форма заполнена · ответов {it.saved}{it.unknown ? `, не знают ${it.unknown}` : ''}{it.addressees.length ? ` · для: ${it.addressees.join(', ')}` : ''}</span>
                  </span>
                  {it.rebuild.label ? <Tag tone="quiet">{it.rebuild.label}</Tag> : null}
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}

        {files.length ? (
          <Panel title="Файлы и материалы" aside={String(files.length)}>
            <ul className="bm-rows">{files.map((f) => <AttachmentItem key={f.key} row={f} />)}</ul>
          </Panel>
        ) : null}

        <Panel title="Описание">
          {description
            ? <div className="bm-prose">{description}</div>
            : <p className="bm-muted bm-p">Описание в трекере не заполнено{chatHref ? ' — суть запроса в чате заявки.' : '.'}</p>}
        </Panel>
      </div>

      <aside className="bm-info-side">
        <Panel title={kind === 'requests' ? 'Связанный БФТ' : 'Запросы заказчика'}>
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
            <p className="bm-muted bm-p">{kind === 'requests' ? linkedBftNote(docs, hasChat) : 'Запросов не прикреплено.'}</p>
          )}
        </Panel>
        <Panel title="История" aside={history.length ? String(history.length) : undefined}>
          <ol className="bm-timeline">
            {history.map((t, i) => (
              <li key={`${t.at}:${i}`} data-history={t.kind}>
                <span className={`bm-tl-dot${t.now || i === 0 ? ' bm-tl-dot--now' : ''}${t.kind === 'role' ? ' bm-tl-dot--role' : ''}`} />
                <span className="bm-tl-body">
                  <span>{t.text}</span>
                  <span className="bm-muted">{t.sub}</span>
                </span>
              </li>
            ))}
          </ol>
          {loading ? <p className="bm-muted bm-p">Загружаю хронику заявки…</p> : null}
        </Panel>
      </aside>
    </div>
  )
}

function Panel({ title, aside, id, children }: { title: string; aside?: string | undefined; id?: string; children: ReactNode }): ReactElement {
  return (
    <section className="bm-panel" id={id}>
      <h3 className="bm-panel-title"><span>{title}</span>{aside ? <span className="bm-muted">{aside}</span> : null}</h3>
      {children}
    </section>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactElement {
  return <div className="bm-kv"><span className="bm-kv-k" title={hint}>{label}</span><span className="bm-kv-v">{children}</span></div>
}

function DocRow({ title, state, note, action }: { title: string; state: DocState; note?: string | undefined; action?: ReactNode }): ReactElement {
  const text = note ?? state.note
  return (
    <li className="bm-row" data-doc-row={title}>
      <span className="bm-row-main">
        <b>{title}</b>
        {text ? <span className="bm-muted">{text}</span> : null}
      </span>
      <StateTag state={state} />
      {action ? <span className="bm-row-act">{action}</span> : null}
    </li>
  )
}

const SOURCE: Record<AttachmentRow['source'], string> = { tracker: 'Файл', material: 'Материал', confluence: 'Confluence', jira: 'JIRA', portal: 'Портал' }

function AttachmentItem({ row }: { row: AttachmentRow }): ReactElement {
  const external = row.source === 'confluence' || row.source === 'jira'
  return (
    <li className="bm-row" data-attachment={row.source}>
      <span className="bm-doc-ico">{external ? <IconLink size={14} /> : <IconDoc size={14} />}</span>
      <span className="bm-row-main">
        {row.href
          ? <a className="bm-a" href={row.href} {...(row.download ? { download: '' } : { target: '_blank', rel: 'noopener' })}>{row.label}</a>
          : <b>{row.label}</b>}
        {row.note ? <span className="bm-muted">{row.note}</span> : null}
      </span>
      <span className="bm-chip">{row.download ? 'скачать' : SOURCE[row.source]}</span>
    </li>
  )
}
