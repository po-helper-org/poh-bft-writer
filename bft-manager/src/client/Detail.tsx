/**
 * Детальная страница задачи (#bft/requests/12, #bft/board/40/bpx) — по целевым макетам.
 *
 *  - Шапка: «‹ Назад», вкладки «Заявка · БФТ · BPX · Планирование», справа — «ИИ-агент»;
 *    на «БФТ» — иконка «?» вопросов с числом открытых и самолётик «Отправить» (отгрузка в Confluence и JIRA), на BPX — «Открыть / Скачать Blueprint».
 *  - «Заявка» — бриф (быстрая версия БФТ) и справа управление: статус, чат, «Передать PO»,
 *    сведения, роли, документы, форма, материалы, связи и история (те же, что «Информация» чата).
 *  - «БФТ» — полный БФТ во фрейме (customer-form, режим embed=1): его панели «Вопросы», «ИИ-агент» и
 *    «Отгрузить в прод» (та же панель, что на странице документа) открываются кнопками шапки через postMessage. Документа нет — три способа
 *    написать его своим агентом и «Написать БФТ»; идёт сборка — экран работы агента.
 *  - BPX и полная карта Blueprint — пустые состояния, пока у портала нет данных Blueprint.
 *  - «Планирование» — экран планирования портала (ADR-0025) во фрейме.
 *
 * Данные: overview трекера и портал customer-form (client/portalApi.ts); вся логика —
 * в model.ts (docStates, historyOf, cardView, …).
 */
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Button, Menu, SegmentedTabs, Tag, type MenuEntry, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  ACCESS_PATH, attachmentsOf, docStates, historyOf, linkedBftNote, openTarget, plainText, portalPath, REQUEST_REFRESH_MS, ROLES, shortWhen, STATUS_NEEDS_ASSIGNEE, waitingLabel,
  type AttachmentRow, type BoardKind, type Section, type Card, type DocState, type DocTone, type Overview, type PortalItem, type RequestDocs, type RoleKey, type SessionInfoLite, type TimelineEntry,
} from '../model.js'
import { DocumentAgent } from './DocumentAgent.js'
import { RequestLinks } from './RequestLinks.js'
import { SessionChat, type GetChatSessions } from './SessionChat.js'
import { AgentButton, BlueprintPage, BpxEmpty, IconButton, IconSend, Spark } from './chrome.js'
import { IconBack, IconChat, IconDoc, IconExternal, IconLink, IconMore } from './icons.js'
import { moveChoices, type FunnelCard } from '../funnel.js'
import { Avatar, CardMenu, PersonPicker, StatusTag } from './parts.js'
import { goPortal, loadDeepStatus, loadRequestDocs, loadRequestInfo, loadTimeline, portalHref, startDeep, type BuildStatus } from './portalApi.js'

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

/** Состояние страницы документа во фрейме (customer-form, режим embed): открытая панель и вопросы. */
interface EmbedState { panel: 'questions' | 'agent' | 'ship' | null; questions: { answered: number; total: number } | null }
const withEmbed = (url: string) => `${url}${url.includes('?') ? '&' : '?'}embed=1`

/**
 * Мост к странице полного БФТ во фрейме: шапка детальной открывает её панели
 * («Вопросы», «ИИ-агент»), страница сообщает, что открыто и сколько вопросов.
 */
function useEmbedBridge(): { frame: HTMLIFrameElement | null; ref: (el: HTMLIFrameElement | null) => void; state: EmbedState; toggle(panel: 'questions' | 'agent' | 'ship'): void } {
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null)
  const [state, setState] = useState<EmbedState>({ panel: null, questions: null })
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== location.origin || !frame || e.source !== frame.contentWindow) return
      const d = e.data as { type?: unknown; panel?: unknown; questions?: unknown } | null
      if (!d || d.type !== 'bft-embed-state') return
      const q = d.questions as { answered?: unknown; total?: unknown } | null | undefined
      setState({
        panel: d.panel === 'questions' || d.panel === 'agent' || d.panel === 'ship' ? d.panel : null,
        questions: q && typeof q.answered === 'number' && typeof q.total === 'number' ? { answered: q.answered, total: q.total } : null,
      })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frame])
  const toggle = (panel: 'questions' | 'agent' | 'ship') => {
    frame?.contentWindow?.postMessage({ type: 'bft-embed', panel: state.panel === panel ? null : panel }, location.origin)
  }
  return { frame, ref: setFrame, state, toggle }
}

/** Статус сборки читаем напрямую: сводка доски обновляется независимо от кнопки. */
function useGeneration(sessionId: string | undefined) {
  const [status, setStatus] = useState<BuildStatus>()
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const [disconnected, setDisconnected] = useState(false)
  const version = useRef(0)
  useEffect(() => {
    if (!sessionId || starting) return
    const current = ++version.current
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const next = await loadDeepStatus(sessionId)
      if (current !== version.current) return
      setDisconnected(!next)
      if (next) setStatus(next)
      timer = setTimeout(() => { void poll() }, next?.stage === 'building' ? 2000 : REQUEST_REFRESH_MS)
    }
    void poll()
    return () => { ++version.current; clearTimeout(timer) }
  }, [sessionId, starting])
  const write = async () => {
    if (!sessionId || starting) return
    ++version.current
    setError('')
    setDisconnected(false)
    setStarting(true)
    const result = await startDeep(sessionId)
    if (result.ok) setStatus({ stage: 'building', startedAt: result.startedAt })
    else setError(result.message)
    setStarting(false)
  }
  return { status, starting, error, disconnected, write }
}

const SECTION_TABS: readonly { value: Section; label: string }[] = [
  { value: 'request', label: 'Заявка' },
  { value: 'bft', label: 'БФТ' },
  { value: 'bpx', label: 'BPX' },
  { value: 'plan', label: 'Планирование' },
]

export function Detail({ getSessions, kind, card, funnelCard, onStage, data, portal, sessions, section, onSection, onBack, onOpenTask, onMove, onRole }: {
  getSessions: GetChatSessions
  kind: BoardKind
  card: Card
  data: Overview
  portal: PortalItem | undefined
  sessions: ReadonlyMap<number, string>
  section: Section
  onSection(section: Section): void
  onBack(): void
  onOpenTask(kind: BoardKind, id: number): void
  funnelCard: FunnelCard
  onStage(status: string): void
  onMove(status: string): void
  onRole(role: RoleKey, personId: number | null): void
}): ReactElement {
  const target = openTarget(card, sessions)
  const sessionId = portal?.sessionId ?? (target.kind === 'chat' ? target.sessionId : undefined)
  const detail = usePortalDetail(sessionId)
  // Связанные документы: свежий опрос страницы, до него — из списка доски (одна модель с «Информацией»).
  const docs = detail.docs ?? portal?.docs
  const fast = portal?.artifacts.find((a) => a.kind === 'fast')
  const deep = portal?.artifacts.find((a) => a.kind === 'deep' && a.downloads?.length)
  const deepStage = docs?.deep.stage ?? (deep ? 'ready' : 'none')
  const downloads = docs ? docs.deep.downloads.map((d) => ({ format: d.format, url: portalPath(d.url) })) : deep?.downloads ?? []
  const statuses = moveChoices(funnelCard)
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  const chatHref = target.kind === 'chat' ? portalHref(target.href) : undefined
  const bridge = useEmbedBridge()
  const generation = useGeneration(section === 'bft' ? sessionId : undefined)
  const stage = generation.status?.stage ?? deepStage
  const running = generation.starting || stage === 'building' || stage === 'rebuilding'
  const docUrl = deep?.url ?? (stage === 'ready' && sessionId ? portalPath(docs?.deep.url ?? `api/customer-form.bftFast?session=${encodeURIComponent(sessionId)}`) : undefined)
  const showDoc = section === 'bft' && stage === 'ready' && !!docUrl && !running
  const [agentHidden, setAgentHidden] = useState(false)
  const formTotals = bridge.state.questions ?? (docs?.form ? { answered: docs.form.answered, total: docs.form.total } : null)
  const openQuestions = formTotals ? formTotals.total - formTotals.answered : 0

  const [side, setSide] = useState<'chat' | 'links' | 'info'>('chat')
  const [briefFrame, setBriefFrame] = useState<HTMLIFrameElement | null>(null)
  const openChat = useCallback(() => setSide('chat'), [])
  const [briefVersion, setBriefVersion] = useState(0)
  const agent = () => {
    if (section === 'bft' && running) setAgentHidden(!agentHidden)
    else if (section === 'request' || showDoc) setSide('chat')
    else if (sessionId) { setSide('chat'); onSection('request') }
    else onSection('bft')
  }

  return (
    <div className="bm-detail" data-bft-detail={card.id} data-section={section}>
      <header className="bm-header">
        <button type="button" className="bm-hbtn" onClick={onBack} title="К доске"><IconBack size={16} />Назад</button>
        {section === 'blueprint' ? <h1 className="bm-title">Blueprint · {title}</h1> : (
          <nav className="bm-seg" role="tablist" aria-label="Разделы заявки">
            {SECTION_TABS.map((t) => (
              <button key={t.value} type="button" role="tab" className="bm-seg-item" aria-selected={section === t.value} onClick={() => onSection(t.value)}>{t.label}</button>
            ))}
          </nav>
        )}
        <span className="bm-spacer" />
        {showDoc ? (
          <IconButton label={formTotals?.total ? `Вопросы по БФТ: отвечено ${formTotals.answered} из ${formTotals.total}` : 'Вопросы по БФТ'} active={bridge.state.panel === 'questions'} badge={openQuestions || undefined} onClick={() => bridge.toggle('questions')}>
            <span className="bm-qmark" aria-hidden>?</span>
          </IconButton>
        ) : null}
        {showDoc ? (
          <IconButton label="Отправить: отгрузка в Confluence и JIRA" active={bridge.state.panel === 'ship'} onClick={() => bridge.toggle('ship')}>
            <span data-ship-send><IconSend /></span>
          </IconButton>
        ) : null}
        {section === 'bpx' ? (
          <>
            <IconButton label="Открыть Blueprint" onClick={() => onSection('blueprint')}><IconExternal size={16} /></IconButton>
            <IconButton label="Скачать Blueprint — появится, когда Blueprint соберут" disabled><span aria-hidden>⤓</span></IconButton>
          </>
        ) : null}
        <AgentButton onClick={agent} active={section === 'bft' && running ? !agentHidden : (section === 'request' || showDoc) && side === 'chat'} title={running && section === 'bft' ? 'Ход генерации БФТ' : showDoc ? 'ИИ-агент правок документа' : chatHref ? 'ИИ-агент — в чате заявки' : 'ИИ-агент'} />
      </header>

      {section === 'request' || section === 'bft' ? (
        <div className="bm-dbody bm-split" role="tabpanel">
          <div className={'bm-split-main' + (section === 'bft' ? ' bm-preview' : '')}>
            {section === 'request' && (fast
              ? <iframe key={briefVersion} ref={setBriefFrame} data-bft-brief className="bm-docframe" src={withEmbed(fast.url)} title={`Бриф заявки #${card.id}`} />
              : (
                <div className="bm-brief">
                  <div className="bm-kicker">#{card.id} · {funnelCard.status}</div>
                  <h1>{title}</h1>
                  {plainText(card.description) ? <div className="bm-prose">{plainText(card.description)}</div> : <p className="bm-muted bm-p">{sessionId ? 'Бриф появится, когда модель соберёт первичные требования из диалога с заказчиком.' : 'Задачу завели не через диалог заказчика — брифа в портале у неё нет.'}</p>}
                </div>
              ))}
            {section === 'bft' && (showDoc && docUrl
            ? (
              <>
                <iframe ref={bridge.ref} className="bm-docframe" src={withEmbed(docUrl) + '&agentDock=1'} title={`${deep?.label ?? 'Полный БФТ'} — заявка #${card.id}`} />
                {downloads.length ? <div className="bm-docdl">{downloads.map((d) => <a key={d.format} href={d.url} className="bm-chip" download title={`Скачать .${d.format}`}>.{d.format}</a>)}</div> : null}
              </>
            )
            : running && sessionId
              ? <BftRunning status={generation.starting ? undefined : generation.status} starting={generation.starting} hidden={agentHidden} disconnected={generation.disconnected} />
              : <BftEmpty card={card} sessionId={sessionId} failed={stage === 'failed'} error={generation.error || generation.status?.error} onWrite={() => { setAgentHidden(false); void generation.write() }} />)}
          </div>
          <aside className="bm-split-side" aria-label="Управление заявкой">
            <nav className="bm-side-nav" aria-label="Панель заявки">
              {([['chat','Чат'],['links','Ссылки'],['info','О задаче']] as const).map(([id,label]) =>
                <button type="button" key={id} aria-pressed={side === id} onClick={() => setSide(id)}>{label}</button>)}
            </nav>
            <div className="bm-side-chat" hidden={side !== 'chat'}>
              {showDoc ? <DocumentAgent frame={bridge.frame} /> : sessionId ? <>
                {section === 'request' && deepStage === 'ready' && <button type="button" className="bm-resource" onClick={() => onSection('bft')}>Перейти к правкам полного БФТ →</button>}
                <SessionChat frame={briefFrame} onCompose={openChat} key={sessionId} sessionId={sessionId} getSessions={getSessions} onFinished={() => setBriefVersion(v => v + 1)} />
              </> : <p className="bm-muted">К этой задаче не привязана сессия DSH.</p>}
            </div>
            {side === 'links' && <RequestLinks docs={docs} info={detail.info} description={card.description ?? ''} />}
            {side === 'info' && <div className="bm-side-info">
              <div className="bm-ctl">
                <CardMenu
                  statuses={statuses}
                  current={funnelCard.status}
                  onSelect={onStage}
                  anchor={(toggle) => (
                    <button type="button" className="bm-status-big" onClick={toggle} title="Сменить статус">
                      <StatusTag status={funnelCard.status} />
                      <span aria-hidden className="bm-caret">▾</span>
                    </button>
                  )}
                />
                {card.url ? <IconButton label="Открыть в трекере" onClick={() => window.open(card.url, '_blank', 'noopener')}><IconMore size={16} /></IconButton> : null}
              </div>
              <div className="bm-ctl">
                {chatHref ? <button type="button" className="bm-bigbtn" onClick={() => goPortal(target.kind === 'chat' ? target.href : '')}><IconChat size={16} />Открыть чат заявки</button> : null}
                {kind === 'requests' && card.status !== STATUS_NEEDS_ASSIGNEE ? <button type="button" className="bm-bigbtn bm-bigbtn--outline" onClick={() => onMove(STATUS_NEEDS_ASSIGNEE)}>Передать PO</button> : null}
              </div>
              <Info stage={funnelCard.status} kind={kind} card={card} data={data} portal={portal} info={detail.info} docs={docs} hasChat={!!sessionId} timeline={detail.timeline} loading={detail.loading} chatHref={chatHref} onOpenTask={onOpenTask} onRole={onRole} onOpenDoc={deep ? () => onSection('bft') : undefined} column />
            </div>}
          </aside>
        </div>
      ) : null}

      {section === 'bpx' ? <div className="bm-dbody" role="tabpanel"><BpxEmpty onOpenFull={() => onSection('blueprint')} /></div> : null}
      {section === 'blueprint' ? <div className="bm-dbody" role="tabpanel"><BlueprintPage title={title} /></div> : null}

      {section === 'plan' ? (
        <div className="bm-dbody bm-dbody--doc" role="tabpanel">
          {sessionId
            ? <iframe className="bm-docframe" src={withEmbed(portalPath(`api/customer-form.plan?session=${encodeURIComponent(sessionId)}`))} title={`Планирование — заявка #${card.id}`} />
            : <div className="bm-empty"><b>Планирования нет</b><span>Задачу завели не через диалог заказчика — заметки и доски декомпозиции у неё нет.</span></div>}
        </div>
      ) : null}
    </div>
  )
}

/** Полного БФТ ещё нет: три способа написать его своим агентом и кнопка «Написать БФТ» (модель портала). */
function BftEmpty({ card, sessionId, failed, error, onWrite }: { card: Card; sessionId: string | undefined; failed: boolean; error: string | undefined; onWrite(): void }): ReactElement {
  const prompt = `Напиши полный БФТ по заявке #${card.id}`
  return (
    <div className="bm-bftempty">
      <h2>{failed ? 'Сборка полного БФТ не удалась' : 'Требований ещё нет'}</h2>
      <p className="bm-muted">{failed ? 'Запустите сборку ещё раз или напишите БФТ своим ИИ-агентом.' : 'Напишите полный БФТ своим ИИ-агентом через MCP портала — или запустите ИИ-агента портала.'}</p>
      <div className="bm-howto">
        <section>
          <b>Claude Code</b>
          <span>Подключите MCP портала (адрес и токен — в «Доступе для ИИ-агентов») и попросите:</span>
          <code>{prompt}</code>
        </section>
        <section>
          <b>Codex</b>
          <span>Добавьте MCP портала в настройки Codex с тем же токеном и попросите:</span>
          <code>{prompt}</code>
        </section>
        <section>
          <b>Подключить через MCP</b>
          <span>Любой агент с MCP: инструменты <code>bft_prepare_full_bft</code> → <code>bft_submit_full_bft</code>.</span>
          <a className="bm-linkbtn" href={portalHref(ACCESS_PATH)}>Доступ для ИИ-агентов ↗</a>
        </section>
      </div>
      {sessionId ? <button type="button" className="bm-bigbtn bm-bigbtn--accent" onClick={onWrite}><Spark />{failed ? 'Написать БФТ заново' : 'Написать БФТ'}</button> : <p className="bm-muted">Задачу завели не через диалог заказчика — написать БФТ моделью портала нельзя.</p>}
      {error ? <p className="bm-err" role="alert">Не получилось: {error}</p> : null}
    </div>
  )
}

/** ИИ-агент портала пишет полный БФТ: основная область заблокирована, справа — ход работы. */
function BftRunning({ status, starting, hidden, disconnected }: { status: BuildStatus | undefined; starting: boolean; hidden: boolean; disconnected: boolean }): ReactElement {
  const progress = status?.progress
  return (
    <div className="bm-running">
      <div className="bm-running-main" aria-busy="true">
        <div className="bm-running-veil"><span className="bm-spin" aria-hidden />Генерируется БФТ</div>
      </div>
      {!hidden && <aside className="bm-running-side" aria-label="Чат ИИ-агента">
        <div className="bm-running-head"><span className="bm-spark"><Spark /></span>ИИ-агент</div>
        <div role="log" aria-label="Ход генерации">
          <p>{starting ? 'Отправка запроса на сборку…' : 'Запрос на сборку принят.'}</p>
          {progress?.steps.map((step, i) => <p key={i}>{step}</p>)}
        </div>
        {progress?.output && <section aria-label="Ответ модели"><b>{progress.model}</b><pre>{progress.output}</pre></section>}
        {disconnected && <p role="status">Связь с порталом прервана. Обновляем статус…</p>}
      </aside>}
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
function Info({ stage, kind, card, data, portal, info, docs, hasChat, timeline, loading, chatHref, onOpenTask, onRole, onOpenDoc, column }: {
  stage: string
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
  onOpenDoc?: (() => void) | undefined
  /** Одной колонкой — панель управления справа от брифа (вкладка «Заявка»). */
  column?: boolean
}): ReactElement {
  const description = plainText(card.description)
  const files = attachmentsOf(card, portal, info, chatHref, docs).filter((f) => f.source !== 'confluence' && f.source !== 'jira')
  const history = historyOf(card, timeline)
  // Тексты документов — те же, что во «Информации» чата: при связанных документах — из них.
  const states = info || docs ? docStates({ ...info, ...(docs ? { docs } : {}) }) : undefined
  const jira = docs?.jira ?? info?.jira
  const otherKind: BoardKind = kind === 'requests' ? 'bft' : 'requests'
  const form = info?.form
  const lc = portal?.lifecycle

  return (
    <div className={column ? 'bm-info bm-info--col' : 'bm-info'}>
      <div className="bm-info-main">
        <Panel title={kind === 'bft' ? 'Проработка БФТ' : 'Заявка'}>
          <Field label="Этап проработки"><StatusTag status={stage} /></Field>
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
