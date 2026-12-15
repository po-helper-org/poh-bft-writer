/**
 * Карточка заявки: бриф или полный БФТ, статус и две панели по запросу.
 * Чат брифа связан с сессией DSH, чат полного документа — с агентом точечных правок.
 * «Информация» объединяет внешние связи, заказчика и участников.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import {
  ACCESS_PATH, linkedBftNote, openTarget, plainText, portalPath, REQUEST_REFRESH_MS, ROLES, STATUS_NEEDS_ASSIGNEE,
  type BoardKind, type Section, type Card, type Overview, type PortalItem, type RequestDocs, type RoleKey, type SessionInfoLite,
} from '../model.js'
import { DocumentAgent } from './DocumentAgent.js'
import { RequestLinks } from './RequestLinks.js'
import { SessionChat, type GetChatSessions } from './SessionChat.js'
import { AgentButton, BlueprintPage, BpxEmpty, IconButton, IconSend, Spark } from './chrome.js'
import { IconBack, IconExternal } from './icons.js'
import { moveChoices, type FunnelCard } from '../funnel.js'
import { CardMenu, PersonPicker, StatusTag } from './parts.js'
import { loadDeepStatus, loadRequestDocs, loadRequestInfo, portalHref, startDeep, type BuildStatus } from './portalApi.js'

/**
 * Сведения заявки из портала: «Информация» (sessionInfo), связанные документы и хроника.
 * Пока страница открыта — опрос (REQUEST_REFRESH_MS): публикация двигает статус и документы.
 * Портал не ответил на опросе — оставляем прежнее, а не пустоту. Нет сессии — только трекер.
 */
type PortalDetail = { info?: SessionInfoLite | undefined; docs?: RequestDocs | undefined; loading: boolean }
function usePortalDetail(sessionId: string | undefined): PortalDetail {
  const [state, setState] = useState<PortalDetail>({ loading: !!sessionId })
  useEffect(() => {
    if (!sessionId) { setState({ loading: false }); return }
    let alive = true
    setState({ loading: true })
    const load = () => void Promise.all([loadRequestInfo(sessionId), loadRequestDocs(sessionId)]).then(([info, docs]) => {
      if (alive) setState((prev) => ({ info: info ?? prev.info, docs: docs ?? info?.docs ?? prev.docs, loading: false }))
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
  const hasChat = !!sessionId
  const requestId = portal?.taskId ?? (kind === 'bft' ? card.links[0]?.id : undefined) ?? card.id
  const requestCard = kind === 'requests' ? card : data.requests.columns.flatMap(c => c.cards).find(c => c.id === requestId) ?? card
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
  const [agentHidden, setAgentHidden] = useState(true)
  const formTotals = bridge.state.questions ?? (docs?.form ? { answered: docs.form.answered, total: docs.form.total } : null)
  const openQuestions = formTotals ? formTotals.total - formTotals.answered : 0

  const [side, setSide] = useState<'chat' | 'info' | null>(null)
  const [briefFrame, setBriefFrame] = useState<HTMLIFrameElement | null>(null)
  const openChat = useCallback(() => setSide('chat'), [])
  const [briefVersion, setBriefVersion] = useState(0)
  const agent = () => {
    if (section === 'bft' && running) { setSide(null); setAgentHidden(!agentHidden) }
    else if (section === 'request' || section === 'bft') setSide(current => current === 'chat' ? null : 'chat')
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
        {(section === 'request' || section === 'bft') && <>
          <CardMenu statuses={statuses} current={funnelCard.status} onSelect={onStage} anchor={toggle => (
            <button type="button" className="bm-hbtn bm-stage" aria-label={`Изменить статус: ${funnelCard.status}`} onClick={toggle}>
              <StatusTag status={funnelCard.status} /><span aria-hidden>▾</span>
            </button>
          )} />
          <IconButton label="Информация о заявке" active={side === 'info'} onClick={() => setSide(current => current === 'info' ? null : 'info')}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><circle cx="12" cy="12" r="9" /><path d="M12 11v6m0-10v2" /></svg>
          </IconButton>
        </>}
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
          <aside className="bm-split-side bm-detail-drawer" aria-label={side === 'info' ? 'Информация о заявке' : 'Чат заявки'} hidden={!side}>
            <header className="bm-drawer-head"><strong>{side === 'info' ? 'Информация' : 'Чат'}</strong>
              <button type="button" className="bm-chip" aria-label="Закрыть панель" onClick={() => setSide(null)}>×</button>
            </header>
            <div className="bm-side-chat" hidden={side !== 'chat'}>
              {showDoc ? <DocumentAgent frame={bridge.frame} /> : sessionId ? <>
                {section === 'request' && deepStage === 'ready' && <button type="button" className="bm-resource" onClick={() => onSection('bft')}>Перейти к правкам полного БФТ →</button>}
                <SessionChat frame={briefFrame} onCompose={openChat} key={sessionId} sessionId={sessionId} getSessions={getSessions} onFinished={() => setBriefVersion(v => v + 1)} />
              </> : <p className="bm-muted">К этой задаче не привязана сессия DSH.</p>}
            </div>
            {side === 'info' && <div className="bm-request-info">
              <RequestLinks taskId={requestId} card={requestCard} sessionId={sessionId} info={detail.info} />
              <details><summary>Участники и связи</summary>
                {ROLES.map(r => {
                  const person = r.key === 'analyst' ? card.assignee : card.roles[r.key]
                  return <div className="bm-ref-row" key={r.key}><span className="bm-ref-label">{r.label}</span>
                    <PersonPicker people={data.people} value={person?.id} current={person} onChange={id => onRole(r.key, id)}
                      onClear={r.key === 'analyst' ? undefined : () => onRole(r.key, null)} placeholder="Назначить" className="bm-select" />
                  </div>
                })}
                {card.links.map(link => <button key={link.id} className="bm-resource" onClick={() => onOpenTask(kind === 'requests' ? 'bft' : 'requests',link.id)}>#{link.id} · {link.title}</button>)}
                {!card.links.length && kind === 'requests' && <p className="bm-muted">{linkedBftNote(docs, hasChat)}</p>}
                {kind === 'requests' && card.status !== STATUS_NEEDS_ASSIGNEE && <button className="bm-chip" onClick={() => onMove(STATUS_NEEDS_ASSIGNEE)}>Передать PO</button>}
              </details>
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
