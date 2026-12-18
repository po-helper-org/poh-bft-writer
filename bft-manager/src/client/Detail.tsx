/**
 * Карточка заявки: полный БФТ, статус и панель по запросу.
 * С БФТ панель — ИИ-агент правок документа; пока БФТ не сгенерирована — путь в обычный диалог
 * DeepSeek (сессия заявки или новая). «Информация» объединяет внешние связи, заказчика, участников
 * и документы заявки.
 */
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  dialogTarget, linkedBftNote, openTarget, portalPath, shortWhen, REQUEST_REFRESH_MS, ROLES, STATUS_NEEDS_ASSIGNEE,
  type BoardKind, type DocTone, type Section, type Card, type Overview, type PortalItem, type RequestDocs, type RoleKey, type SessionInfoLite,
} from '../model.js'
import { dialogHref, type GetChatSessions } from '../dialog.js'
import { DocumentAgent } from './DocumentAgent.js'
import { DeleteButton } from './DeleteButton.js'
import { RequestLinks } from './RequestLinks.js'
import { AgentButton, BlueprintPage, BpxEmpty, IconButton, IconSend, Spark } from './chrome.js'
import { IconBack, IconExternal } from './icons.js'
import { moveChoices, type FunnelCard } from '../funnel.js'
import { CardMenu, PersonPicker, StatusTag } from './parts.js'
import { goPortal, loadDeepStatus, loadRequestDocs, loadRequestInfo, portalAdmin, portalHref, startDeep, type BuildStatus } from './portalApi.js'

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

function ApproveBrief({ sessionId, onApproved, className = 'bm-chip bm-chip--wide' }: { sessionId: string; onApproved(): void; className?: string }) {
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
  return <div><button className={className} type="button" disabled={busy} onClick={approve}>{busy ? 'Запускаем сборку…' : 'Согласовать и собрать полный БФТ'}</button>
    {error && <p role="alert">{error}</p>}</div>
}

const SECTION_TABS: readonly { value: Section; label: string }[] = [
  { value: 'bft', label: 'БФТ' },
  { value: 'bpx', label: 'BPX' },
  { value: 'plan', label: 'Планирование' },
]

const downloadLabel = (format: string): string => format === 'docx' ? 'Word (.docx)' : format === 'md' ? 'Markdown (.md)' : format.toUpperCase()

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
  const fastUrl = fast ? portalPath(fast.url) : docs?.fast.url ? portalPath(docs.fast.url) : undefined
  const fastDownloads = fast?.downloads ?? []
  const deepDownloads = docs ? docs.deep.downloads.map(d => ({ ...d, url: portalPath(d.url) })) : deep?.downloads ?? []
  const approvedAt = docs?.fast.at ?? detail.info?.bftFast?.approvedAt
  const statuses = moveChoices(funnelCard)
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  const bridge = useEmbedBridge()
  const generation = useGeneration(section === 'bft' ? sessionId : undefined)
  const polledStage = generation.status?.stage
  const stage = polledStage && polledStage !== 'none' ? polledStage : deepStage
  const running = generation.starting || stage === 'building' || stage === 'rebuilding'
  const docUrl = deep?.url ?? (stage === 'ready' && sessionId ? portalPath(docs?.deep.url ?? `api/customer-form.bftFast?session=${encodeURIComponent(sessionId)}`) : undefined)
  // Полная БФТ собрана — вкладка показывает документ; нет — ведёт в обычный диалог DeepSeek.
  const hasDocument = stage === 'ready' && !!docUrl && !running
  const showDoc = section === 'bft' && hasDocument
  const generationError = generation.error || generation.status?.error
  const [agentHidden, setAgentHidden] = useState(true)
  const writeFull = () => { setAgentHidden(false); void generation.write() }
  const formTotals = bridge.state.questions ?? (docs?.form ? { answered: docs.form.answered, total: docs.form.total } : null)
  const openQuestions = formTotals ? formTotals.total - formTotals.answered : 0

  const dialog = dialogTarget(sessionId)
  const [dialogBusy, setDialogBusy] = useState(false)
  const [dialogError, setDialogError] = useState('')
  const toDialog = async () => {
    setDialogBusy(true)
    setDialogError('')
    try { goPortal(await dialogHref(getSessions, sessionId)) }
    catch (e) { setDialogError(e instanceof Error ? e.message : String(e)) }
    finally { setDialogBusy(false) }
  }
  // Документ заявки (первичные требования, черновик) открыли посмотреть — на месте, до возврата.
  const [preview, setPreview] = useState<'fast' | 'target' | null>(null)
  useEffect(() => { setPreview(null) }, [section])

  const [side, setSide] = useState<'agent' | 'info' | null>(null)
  const agent = () => {
    // Из BPX и «Планирования» — к документу: с БФТ открываем агента правок, без неё — в диалог.
    if (section !== 'bft') { onSection('bft'); if (hasDocument) setSide('agent'); else if (!running) void toDialog(); return }
    if (running) { setSide(null); setAgentHidden(!agentHidden) }
    else if (showDoc) setSide(current => current === 'agent' ? null : 'agent')
    else void toDialog()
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
          <ApproveBrief className="bm-hbtn" sessionId={sessionId} onApproved={() => setBriefVersion(v => v + 1)} />}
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
        {section === 'bft' && <>
          <CardMenu statuses={statuses} current={funnelCard.status} onSelect={onStage} anchor={toggle => (
            <button type="button" className="bm-hbtn bm-stage" aria-label={`Изменить статус: ${funnelCard.status}`} onClick={toggle}>
              <StatusTag status={funnelCard.status} /><span aria-hidden>▾</span>
            </button>
          )} />
          <IconButton label="Информация о заявке" active={side === 'info'} onClick={() => setSide(current => current === 'info' ? null : 'info')}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><circle cx="12" cy="12" r="9" /><path d="M12 11v6m0-10v2" /></svg>
          </IconButton>
        </>}
        <AgentButton onClick={agent} active={section === 'bft' && running ? !agentHidden : showDoc && side === 'agent'}
          title={section === 'bft' && running ? 'Ход генерации БФТ' : hasDocument ? 'ИИ-агент правок документа' : dialog.kind === 'session' ? 'Диалог DeepSeek по заявке' : 'Диалог DeepSeek — новая сессия'} />
      </header>

      {section === 'bft' ? (
        <div className="bm-dbody bm-split" role="tabpanel">
          <div className="bm-split-main bm-preview">
            {showDoc && docUrl
              ? <iframe ref={bridge.ref} className="bm-docframe" src={withEmbed(docUrl) + '&agentDock=1'} title={`${deep?.label ?? 'Полный БФТ'} — заявка #${card.id}`} />
              : running && sessionId
                ? <BftRunning status={generation.starting ? undefined : generation.status} starting={generation.starting} hidden={agentHidden} disconnected={generation.disconnected} />
                : preview === 'fast' && fastUrl
                  ? <DocPreview key={briefVersion} title="Первичные требования" src={withEmbed(fastUrl)} onBack={() => setPreview(null)} />
                  : preview === 'target' && docs?.target
                    ? <DocPreview key={briefVersion} title="Целевой БФТ · черновик" src={portalPath(docs.target.url)} onBack={() => setPreview(null)} />
                    : !portalLoaded || (sessionId && !docs && !deep && (detail.loading || !generation.status))
                      ? <p className="bm-muted" role="status">Проверяем доступность БФТ…</p>
                      : <NoBft sessionId={sessionId} stage={stage} fastTone={docs?.fast.tone} fastUrl={fastUrl} targetUrl={docs?.target?.url} error={generationError}
                        onDialog={() => void toDialog()} dialogBusy={dialogBusy} dialogError={dialogError} onPreview={setPreview}>
                        {sessionId && !fastUrl && docs?.fast.tone !== 'progress' && !(docs?.target && docs.fast.tone === 'idle') &&
                          <PrepareBrief key={requestId} taskId={requestId} onReady={() => setBriefVersion(v => v + 1)} />}
                      </NoBft>}
          </div>
          <aside className="bm-split-side bm-detail-drawer" aria-label={side === 'info' ? 'Информация о заявке' : 'ИИ-агент правок документа'}
            hidden={!side || (side === 'agent' && !showDoc)}>
            {side === 'info' && <header className="bm-drawer-head"><strong>Информация</strong>
              <button type="button" className="bm-chip" aria-label="Закрыть панель" onClick={() => setSide(null)}>×</button>
            </header>}
            {showDoc ? <div className="bm-side-agent" hidden={side !== 'agent'}><DocumentAgent frame={bridge.frame} /></div> : null}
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
              {fast && sessionId && <button type="button" className="bm-chip" onClick={() => { if (showDoc) setSide('agent'); else void toDialog() }}>Добавить требования</button>}
              {fastDownloads.length > 0 && <div className="bm-ref-row">
                <span className="bm-ref-label">Скачать первичные требования</span>
                <div className="bm-info-downloads">{fastDownloads.map(d => <a key={d.format} href={d.url} download>{downloadLabel(d.format)}</a>)}</div>
              </div>}
              {deepDownloads.length > 0 && <div className="bm-ref-row">
                <span className="bm-ref-label">Скачать полный БФТ</span>
                <div className="bm-info-downloads">{deepDownloads.map(d => <a key={d.format} href={d.url} download>{downloadLabel(d.format)}</a>)}</div>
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

/**
 * Вкладка «БФТ», пока полной БФТ нет: бриф заявки не дублируем — ведём в обычный диалог DeepSeek
 * (сессия заявки или новая), документы заявки — посмотреть на месте, не уходя с доски.
 */
function NoBft({ sessionId, stage, fastTone, fastUrl, targetUrl, error, onDialog, dialogBusy, dialogError, onPreview, children }: {
  sessionId: string | undefined
  stage: string
  fastTone: DocTone | undefined
  fastUrl: string | undefined
  targetUrl: string | undefined
  error: string | undefined
  onDialog(): void
  dialogBusy: boolean
  dialogError: string
  onPreview(target: 'fast' | 'target'): void
  children?: ReactNode
}): ReactElement {
  const dialog = dialogTarget(sessionId)
  const heading = stage === 'failed' ? 'Сборка полного БФТ прервалась' : fastTone === 'ok' ? 'Первичные требования согласованы'
    : fastTone === 'progress' ? 'Готовим первичные требования…' : 'БФТ ещё не сгенерирована'
  const note = !sessionId ? 'Заявку ещё не описывали в диалоге с DeepSeek — начните с новой сессии.'
    : stage === 'failed' ? 'Запустите сборку снова — кнопка в шапке — или разберите замечания в диалоге с DeepSeek.'
    : fastTone === 'wait' ? 'Первичные требования на согласовании: согласуйте их кнопкой в шапке или обсудите в диалоге с DeepSeek.'
    : fastTone === 'ok' ? 'Полный БФТ соберётся по кнопке в шапке.'
    : fastTone === 'progress' ? 'Портал готовит первичные требования из диалога с заказчиком.'
    : 'Заявку описывают в диалоге с DeepSeek — первичные требования готовятся и согласовываются там.'
  return (
    <div className="bm-bftempty">
      <h2>{heading}</h2>
      {error && <p className="bm-err" role="alert">{error}</p>}
      <p>{note}</p>
      <button type="button" className="bm-bigbtn bm-bigbtn--accent" onClick={onDialog} disabled={dialogBusy}>
        {dialogBusy ? 'Открываю…' : dialog.kind === 'session' ? 'Открыть диалог DeepSeek' : 'Новая сессия DeepSeek'}
      </button>
      {dialogError && <p className="bm-err" role="alert">{dialogError}</p>}
      {fastUrl || targetUrl || children ? <div className="bm-nobft-links">
        {fastUrl && <button type="button" className="bm-linkbtn" onClick={() => onPreview('fast')}>Первичные требования</button>}
        {targetUrl && <button type="button" className="bm-linkbtn" onClick={() => onPreview('target')}>Целевой БФТ · черновик</button>}
        {children}
      </div> : null}
    </div>
  )
}

/** Документ заявки во вкладке «БФТ» до генерации — посмотреть на месте, не уходя с доски. */
function DocPreview({ title, src, onBack }: { title: string; src: string; onBack(): void }): ReactElement {
  return (
    <div className="bm-draft-preview">
      <p className="bm-preview-bar"><button type="button" className="bm-chip" onClick={onBack}>← Закрыть просмотр</button><span>{title}</span></p>
      <iframe className="bm-docframe" src={src} title={title} />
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
