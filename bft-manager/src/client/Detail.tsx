/**
 * Карточка заявки: бриф или полный БФТ, статус и две панели по запросу.
 * Чат брифа связан с сессией DSH, чат полного документа — с агентом точечных правок.
 * «Информация» объединяет внешние связи, заказчика и участников.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import {
  linkedBftNote, openTarget, plainText, portalPath, shortWhen, REQUEST_REFRESH_MS, ROLES, STATUS_NEEDS_ASSIGNEE,
  type BoardKind, type Section, type Card, type Overview, type PortalItem, type RequestDocs, type RoleKey, type SessionInfoLite,
} from '../model.js'
import { DocumentAgent } from './DocumentAgent.js'
import { DeleteButton } from './DeleteButton.js'
import { RequestLinks } from './RequestLinks.js'
import { SessionChat, type GetChatSessions } from './SessionChat.js'
import { AgentButton, BlueprintPage, BpxEmpty, IconButton, IconSend, Spark } from './chrome.js'
import { IconBack, IconExternal } from './icons.js'
import { moveChoices, type FunnelCard } from '../funnel.js'
import { CardMenu, PersonPicker, StatusTag } from './parts.js'
import { loadDeepStatus, loadRequestDocs, loadRequestInfo, portalAdmin, portalHref, startDeep, type BuildStatus } from './portalApi.js'

/**
 * Сведения заявки из портала: «Информация» (sessionInfo), связанные документы и хроника.
 * Пока страница открыта — опрос (REQUEST_REFRESH_MS): публикация двигает статус и документы.
 * Портал не ответил на опросе — оставляем прежнее, а не пустоту. Нет сессии — только трекер.
 */
type PortalDetail = { info?: SessionInfoLite | undefined; docs?: RequestDocs | undefined; loading: boolean }
function usePortalDetail(sessionId: string | undefined, version: number): PortalDetail {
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
  }, [sessionId, version])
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

function PrepareBrief({ taskId, revision, onReady }: { taskId: number; revision?: string | undefined; onReady(): void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const abort = useRef<AbortController>()
  const storage = 'bft-prepare-' + taskId
  const done = useRef(onReady)
  done.current = onReady
  async function prepare() {
    if (abort.current) return
    const controller = new AbortController()
    abort.current = controller
    setBusy(true)
    setError('')
    try {
      let key = sessionStorage.getItem(storage)
      // Храним запуск для возврата на вкладку во время подготовки.
      const attempt = crypto.randomUUID()
      while (!controller.signal.aborted) {
        const response = await fetch(portalHref('api/customer-form.prepareBft'), {
          method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json', 'x-bft-request': '1' },
          body: JSON.stringify({ taskId, revision, key, attempt }),
        })
        const result = await response.json()
        if (!response.ok) {
          if (response.status === 422) sessionStorage.removeItem(storage)
          throw new Error(result.error || 'Не удалось подготовить требования.')
        }
        if (result.stage === 'ready') { sessionStorage.removeItem(storage); done.current(); break }
        if (!result.key) throw new Error('Портал не вернул номер сборки.')
        key = String(result.key)
        sessionStorage.setItem(storage, key)
        await new Promise(resolve => setTimeout(resolve, 2500))
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Сервис недоступен.')
    } finally {
      if (!controller.signal.aborted) { abort.current = undefined; setBusy(false) }
    }
  }
  useEffect(() => {
    if (sessionStorage.getItem(storage)) void prepare()
    return () => { abort.current?.abort(); abort.current = undefined }
  }, [storage])
  return <div><button type="button" className="bm-hbtn" disabled={busy} onClick={() => void prepare()}>
    {busy ? 'Готовим требования…' : 'Подготовить первичные требования'}</button>
    {error && <p className="bm-err" role="alert">{error}</p>}</div>
}

function ApproveBrief({ sessionId, onApproved }: { sessionId: string; onApproved(): void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function approve() {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(portalHref('api/customer-form.bftFastApprove'), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }),
      })
      const result = await response.json()
      if (!response.ok || !result.approvedAt) throw new Error(result.error || 'Портал не подтвердил согласование')
      onApproved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось согласовать требования')
    } finally { setBusy(false) }
  }
  return <div><button className="bm-chip" type="button" disabled={busy} onClick={approve}>{busy ? 'Запускаем сборку…' : 'Согласовать и собрать полный БФТ'}</button>
    {error && <p role="alert">{error}</p>}</div>
}

const SECTION_TABS: readonly { value: Section; label: string }[] = [
  { value: 'request', label: 'Заявка' },
  { value: 'bft', label: 'БФТ' },
  { value: 'bpx', label: 'BPX' },
  { value: 'plan', label: 'Планирование' },
]

export function Detail({ getSessions, kind, card, funnelCard, onStage, data, portal, portalLoaded, sessions, section, onSection, onBack, onDeleted, onOpenTask, onMove, onRole }: {
  getSessions: GetChatSessions
  kind: BoardKind
  card: Card
  data: Overview
  portalLoaded: boolean
  portal: PortalItem | undefined
  sessions: ReadonlyMap<number, string>
  section: Section
  onSection(section: Section): void
  onDeleted(): void
  onBack(): void
  onOpenTask(kind: BoardKind, id: number): void
  funnelCard: FunnelCard
  onStage(status: string): void
  onMove(status: string): void
  onRole(role: RoleKey, personId: number | null): void
}): ReactElement {
  const [canDelete, setCanDelete] = useState(false)
  useEffect(() => {
    let active = true
    void portalAdmin().then(admin => { if (active) setCanDelete(admin) })
    return () => { active = false }
  }, [])
  const target = openTarget(card, sessions)
  const sessionId = portal?.sessionId ?? (target.kind === 'chat' ? target.sessionId : undefined)
  const hasChat = !!sessionId
  const requestId = portal?.taskId ?? (kind === 'bft' ? card.links[0]?.id : undefined) ?? card.id
  const requestCard = kind === 'requests' ? card : data.requests.columns.flatMap(c => c.cards).find(c => c.id === requestId) ?? card
  const [briefVersion, setBriefVersion] = useState(0)
  const detail = usePortalDetail(sessionId, briefVersion)
  // Связанные документы: свежий опрос страницы, до него — из списка доски (одна модель с «Информацией»).
  const docs = detail.docs ?? portal?.docs
  const fast = portal?.artifacts.find((a) => a.kind === 'fast')
  const deep = portal?.artifacts.find((a) => a.kind === 'deep' && a.downloads?.length)
  const deepStage = docs?.deep.stage ?? (deep ? 'ready' : 'none')
  const downloads = section === 'request' ? fast?.downloads ?? [] :
    docs ? docs.deep.downloads.map(d => ({ ...d, url: portalPath(d.url) })) : deep?.downloads ?? []
  const approvedAt = docs?.fast.at ?? detail.info?.bftFast?.approvedAt
  const statuses = moveChoices(funnelCard)
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  const chatHref = target.kind === 'chat' ? portalHref(target.href) : undefined
  const bridge = useEmbedBridge()
  const generation = useGeneration(section === 'bft' ? sessionId : undefined)
  const polledStage = generation.status?.stage
  const stage = polledStage && polledStage !== 'none' ? polledStage : deepStage
  const running = generation.starting || stage === 'building' || stage === 'rebuilding'
  const docUrl = deep?.url ?? (stage === 'ready' && sessionId ? portalPath(docs?.deep.url ?? `api/customer-form.bftFast?session=${encodeURIComponent(sessionId)}`) : undefined)
  const showDoc = section === 'bft' && stage === 'ready' && !!docUrl && !running
  const [agentHidden, setAgentHidden] = useState(true)
  const writeFull = () => { setAgentHidden(false); void generation.write() }
  const formTotals = bridge.state.questions ?? (docs?.form ? { answered: docs.form.answered, total: docs.form.total } : null)
  const openQuestions = formTotals ? formTotals.total - formTotals.answered : 0

  const [side, setSide] = useState<'chat' | 'info' | null>(null)
  const [briefFrame, setBriefFrame] = useState<HTMLIFrameElement | null>(null)
  const openChat = useCallback(() => setSide('chat'), [])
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
        {section === 'bft' && sessionId && !running && !showDoc && docs?.fast.tone === 'wait' &&
          <ApproveBrief sessionId={sessionId} onApproved={() => setBriefVersion(v => v + 1)} />}
        {section === 'bft' && sessionId && !running && !showDoc && docs?.target && docs.fast.tone === 'idle' &&
          <PrepareBrief key={requestId} taskId={requestId} revision={docs.target.revision} onReady={() => setBriefVersion(v => v + 1)} />}
        {section === 'bft' && docs?.fast.tone === 'ok' && sessionId && !running && !showDoc &&
          <button type="button" className="bm-hbtn" onClick={writeFull}>{stage === 'failed' ? 'Повторить сборку полного БФТ' : 'Собрать полный БФТ'}</button>}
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
              <iframe ref={bridge.ref} className="bm-docframe" src={withEmbed(docUrl) + '&agentDock=1'} title={`${deep?.label ?? 'Полный БФТ'} — заявка #${card.id}`} />
            )
            : running && sessionId
              ? <BftRunning status={generation.starting ? undefined : generation.status} starting={generation.starting} hidden={agentHidden} disconnected={generation.disconnected} />
              : docs?.fast.tone === 'wait' && docs.fast.url
                ? <iframe className="bm-docframe" src={withEmbed(portalPath(docs.fast.url))} title={`Первичные требования для согласования · №${requestId}`} />
              : docs?.target
                ? <div className="bm-draft-preview">
                  {(generation.error || generation.status?.error) && <p className="bm-err" role="alert">{generation.error || generation.status?.error}</p>}
                  <iframe className="bm-docframe" src={portalPath(docs.target.url)} title={`Целевой БФТ · черновик — заявка #${requestId}`} />
                </div>
                : !portalLoaded || (sessionId && !docs && !deep && (detail.loading || !generation.status))
                  ? <p className="bm-muted" role="status">Проверяем доступность БФТ…</p>
                  : <div className="bm-bftempty">
                    {docs?.fast.tone === 'progress' ? <h2>Готовим первичные требования…</h2> : docs?.fast.tone === 'ok' ? <>
                      <h2>{stage === 'failed' ? 'Сборка полного БФТ прервалась' : 'Первичные требования согласованы'}</h2>
                      {(generation.error || generation.status?.error) && <p className="bm-err" role="alert">{generation.error || generation.status?.error}</p>}
                    </> : <>
                      <h2>Первичные требования</h2>
                      <p>Портал подготовит требования по материалам заявки. После проверки можно запустить сборку полного БФТ.</p>
                      {sessionId ? <PrepareBrief key={requestId} taskId={requestId} onReady={() => setBriefVersion(v => v + 1)} />
                        : <p className="bm-muted">У заявки нет связанной сессии портала.</p>}
                    </>}
                  </div>)}
          </div>
          <aside className="bm-split-side bm-detail-drawer" aria-label={side === 'info' ? 'Информация о заявке' : 'Чат заявки'} hidden={!side}>
            {side === 'info' && <header className="bm-drawer-head"><strong>Информация</strong>
              <button type="button" className="bm-chip" aria-label="Закрыть панель" onClick={() => setSide(null)}>×</button>
            </header>}
            <div className="bm-side-chat" hidden={side !== 'chat'}>
              {showDoc ? <DocumentAgent frame={bridge.frame} /> : sessionId ? <>
                {section === 'request' && deepStage === 'ready' && <button type="button" className="bm-resource" onClick={() => onSection('bft')}>Перейти к правкам полного БФТ →</button>}
                <SessionChat frame={briefFrame} onCompose={openChat} key={sessionId} sessionId={sessionId} getSessions={getSessions} onFinished={() => setBriefVersion(v => v + 1)} />
              </> : <p className="bm-muted">К этой задаче не привязана сессия DSH.</p>}
            </div>
            {side === 'info' && <div className="bm-request-info">
              {funnelCard.status === 'CANCELED' && funnelCard.funnelMark?.reason && <div className="bm-ref-row">
                <span className="bm-ref-label">Причина отмены</span><span className="bm-cancel-reason">{funnelCard.funnelMark.reason}</span>
              </div>}
              {canDelete && <DeleteButton label="Удалить карточку" title={`Удалить карточку #${card.id}?`}
                detail={`«${card.title}» будет удалена из трекера. Связанные карточки сохранятся.`}
                remove={async () => {
                  const res = await fetch(portalHref('api/customer-form.deleteCard'), {
                    method: 'POST', headers: { 'content-type': 'application/json', 'x-bft-request': '1' },
                    body: JSON.stringify({ taskId: card.id, kind }),
                  })
                  const body = await res.json()
                  if (!res.ok || body.deleted !== card.id) throw new Error(body.error || 'Портал не подтвердил удаление')
                  onDeleted()
                }} />}
              <RequestLinks taskId={requestId} card={requestCard} sessionId={sessionId} info={detail.info} />
              {docs?.target && <a className="bm-resource" href={portalPath(docs.target.url)} target="_blank" rel="noreferrer">Открыть целевой БФТ · черновик</a>}
              {approvedAt && <div className="bm-ref-row"><span className="bm-ref-label">Первичные требования согласованы</span><time dateTime={approvedAt}>{shortWhen(approvedAt)}</time></div>}
              {sessionId && docs?.fast.tone === 'wait' && <ApproveBrief key={sessionId} sessionId={sessionId} onApproved={() => setBriefVersion(v => v + 1)} />}
              {fast && sessionId && <button type="button" className="bm-chip" onClick={() => {
                onSection(deepStage === 'ready' ? 'bft' : 'request')
                openChat()
              }}>Добавить требования</button>}
              {downloads.length > 0 && <div className="bm-ref-row">
                <span className="bm-ref-label">{section === 'request' ? 'Скачать первичные требования' : 'Скачать полный БФТ'}</span>
                <div className="bm-info-downloads">{downloads.map(d => <a key={d.format} href={d.url} download>{d.format === 'docx' ? 'Word (.docx)' : d.format === 'md' ? 'Markdown (.md)' : d.format.toUpperCase()}</a>)}</div>
              </div>}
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
