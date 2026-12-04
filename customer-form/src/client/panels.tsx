/**
 * Панели портала заказчика (ADR-0007 rev10).
 *
 *  - AcceptanceTab — правая панель: страница сценария приёмки с узла
 *    (/api/customer-form.demo: UserFlow + раскадровка + замечания). Тип
 *    вкладки забирает адреса plan-review у ui-plan (полоса extension выше
 *    builtin) — карточка согласования сама открывает нашу страницу.
 *  - InputBridge — невидимый участник слота поля ввода (input.right): запоминает
 *    inputActions сессии, чтобы замечание со страницы сразу встало в строку
 *    ввода (как голосовой ввод dsh вставляет распознанный текст).
 *  - InfoView — вкладка «Информация» рядом с чатом и в правой панели: ссылка на заявку и все
 *    материалы диалога — не надо листать переписку.
 *  - BftTab / BftWatcher — быстрая версия БФТ в правой панели (rev15): новая
 *    версия документа открывается сама, страница отправляет замечания и
 *    согласование сообщением в чат.
 */
import type { DocRow, RequestDocs } from '../request-docs.js'
import { useEffect, useState, type ReactElement, useSyncExternalStore } from 'react'
import { portalHref } from './url.js'
import { FormCard } from './info-form.js'
import { ConfluencePublish, JiraPublish } from './info-publish.js'
import { btn, errorText, field, linkStyle, muted, Pill, Row, Scroll, Section, type Tone } from './info-ui.js'

export const ACCEPTANCE_TAB = 'customer-form/acceptance'
export const ACCEPTANCE_PREFIX = 'dsh-resource://customer-acceptance/'

export interface InputActionsLike {
  captureInsertion(): unknown
  insertText(text: string, span: unknown): boolean
  /** Заменить черновик целиком и отправить — сообщения со страницы документа БФТ. */
  setDraft(text: string): void
  submit(): void
}

/** Поле ввода каждой сессии, последнее активное — первым. */
export const bridges = new Map<string, InputActionsLike>()
export let lastSessionId: string | undefined

/** Сессия по адресу вкладки: plan-review/<session>/… или customer-acceptance/<session>. */
export function sessionOfAddress(address: string): string | undefined {
  const m = /^dsh-resource:\/\/(?:plan-review|customer-acceptance)\/([^/]+)/.exec(address)
  return m ? decodeURIComponent(m[1]) : undefined
}

interface TabInfo { tab: { navigation: { address: string }; title?: string } }

export function AcceptanceTab({ useTabInfo }: { useTabInfo: () => TabInfo }): ReactElement {
  const address = useTabInfo().tab.navigation.address
  const sessionId = sessionOfAddress(address)
  // Новый адрес (новая версия сценария) — новая загрузка страницы.
  const src = sessionId ? portalHref(`/api/customer-form.demo?session=${encodeURIComponent(sessionId)}&v=${encodeURIComponent(address)}`) : undefined
  if (!src) return <div style={{ padding: 16, opacity: 0.7 }}>Сценарий приёмки не найден.</div>
  return (
    <iframe
      key={src}
      src={src}
      title="Сценарий приёмки"
      data-customer-acceptance={sessionId}
      style={{ border: 0, width: '100%', height: '100%', display: 'block', background: 'transparent' }}
    />
  )
}

export function AcceptanceTitle(): ReactElement {
  return <>Сценарий приёмки</>
}

export const BFT_TAB = 'customer-form/bft-fast'
export const BFT_PREFIX = 'dsh-resource://customer-bft/'

/** Сессия по адресу вкладки документа: customer-bft/<session>/<метка>. */
export function sessionOfBftAddress(address: string): string | undefined {
  const m = /^dsh-resource:\/\/customer-bft\/([^/]+)/.exec(address)
  return m ? decodeURIComponent(m[1]) : undefined
}

/**
 * Версия документа в панели: адрес вкладки постоянный (dsh раскрывает уже
 * открытую вкладку, а не плодит новые), перезагрузку даёт номер версии.
 */
const bftVersions = new Map<string, number>()
/** Версия, с которой страница документа сразу открывает окно «Отправить в Confluence». */
const bftConfluence = new Map<string, number>()
const bftListeners = new Set<() => void>()
export function bumpBft(sessionId: string, intent?: 'confluence'): void {
  const next = (bftVersions.get(sessionId) ?? 0) + 1
  bftVersions.set(sessionId, next)
  if (intent === 'confluence') bftConfluence.set(sessionId, next)
  else bftConfluence.delete(sessionId)
  for (const listener of bftListeners) listener()
}
function useBftVersion(sessionId: string): number {
  return useSyncExternalStore(
    (listener) => { bftListeners.add(listener); return () => { bftListeners.delete(listener) } },
    () => bftVersions.get(sessionId) ?? 0,
  )
}

/** Правая панель: документ БФТ — первичные требования, затем полный БФТ (rev15, ADR-0012). */
export function BftTab({ useTabInfo }: { useTabInfo: () => TabInfo }): ReactElement {
  const address = useTabInfo().tab.navigation.address
  const sessionId = sessionOfBftAddress(address) ?? ''
  const version = useBftVersion(sessionId)
  if (!sessionId) return <div style={{ padding: 16, opacity: 0.7 }}>Документ не найден.</div>
  // «#confluence» — страница полного БФТ сама открывает окно отправки (confluence-publish-page.ts).
  const src = portalHref(`/api/customer-form.bftFast?session=${encodeURIComponent(sessionId)}&v=${version}`) + (bftConfluence.get(sessionId) === version ? '#confluence' : '')
  return (
    <iframe
      key={src}
      src={src}
      title="Документ БФТ"
      data-customer-bft={sessionId}
      style={{ border: 0, width: '100%', height: '100%', display: 'block', background: '#fff' }}
    />
  )
}

export function BftTitle(): ReactElement {
  return <>Документ БФТ</>
}

/** Задаёт клиент при старте: чем читать состояние сессии и как открыть документ и сценарий. */
export const bftWatch: {
  loadInfo?: (sessionId: string) => Promise<SessionInfo | undefined>
  openBft?: (sessionId: string) => void
  openAcceptance?: (sessionId: string) => void
  openConfluence?: (sessionId: string) => void
  saveJira?: (sessionId: string, url: string) => Promise<JiraSave>
  loadStatuses?: (taskId: number) => Promise<TicketStatuses | undefined>
  moveStatus?: (kind: 'requests' | 'bft', taskId: number, status: string) => Promise<StatusMove>
} = {}

/**
 * Сессия чата на экране. Тело вкладки правой панели получает от dsh только
 * useTabInfo (свой inject у слота sidebar.right.pane.tab не доходит), поэтому
 * «Информация» в панели берёт сессию отсюда: её ставит наблюдатель чата.
 */
let screenSession: string | undefined
const screenListeners = new Set<() => void>()
export function setScreenSession(sessionId: string | undefined): void {
  if (screenSession === sessionId) return
  screenSession = sessionId
  for (const listener of screenListeners) listener()
}
export function useScreenSession(): string | undefined {
  return useSyncExternalStore(
    (listener) => { screenListeners.add(listener); return () => { screenListeners.delete(listener) } },
    () => screenSession,
  )
}

/**
 * Невидимый наблюдатель чата: началась сборка документа (заказчик нажал
 * «Согласую» — справа экран ожидания, rev16) или собралась новая версия —
 * открыть правую панель. Уже открытый чат со старым документом панель не
 * трогает: открывает только смена состояния.
 */
export function BftWatcher({ sessionId }: { sessionId?: string }): null {
  useEffect(() => {
    if (!sessionId) return
    setScreenSession(sessionId)
    let alive = true
    let seen: string | null | undefined
    const tick = () => {
      void bftWatch.loadInfo?.(sessionId).then((info) => {
        if (!alive || !info) return
        const fast = info.bftFast
        const deep = info.bftDeep
        // Полный БФТ (ADR-0012) идёт после первичных требований: его этапы — тоже смена состояния.
        const key = deep ? `deep:${deep.stage}:${deep.startedAt}` : fast ? (fast.building ? 'building' : fast.rev) : null
        // Сборку показываем и при первом опросе: заказчик только что нажал «Согласую».
        const opened = key === 'building' ? seen !== 'building' : seen !== undefined && !!key && key !== seen
        if (opened) bftWatch.openBft?.(sessionId)
        seen = key
      }).catch(() => undefined)
    }
    tick()
    const timer = setInterval(tick, 4000)
    return () => { alive = false; clearInterval(timer) }
  }, [sessionId])
  return null
}

export function InputBridge({ sessionId, inputActions }: { sessionId?: string; inputActions?: InputActionsLike }): null {
  useEffect(() => {
    if (!sessionId || !inputActions) return
    bridges.set(sessionId, inputActions)
    lastSessionId = sessionId
  }, [sessionId, inputActions])
  return null
}

export interface SessionInfo {
  ticket: { taskId: number; url: string; demoApprovedAt?: string } | null
  files: { id: string; name: string; status: 'ready' | 'pending' | 'error'; label: string; error?: string }[]
  demo: { rev: number; title: string; approved: boolean } | null
  /** Быстрая версия БФТ, если документ собран (rev14): версия — хэш, согласование — этой версии. */
  bftFast?: { url: string; rev: string | null; approvedAt: string | null; building: boolean } | null
  /** Полный БФТ (bft-deep в портале, ADR-0012) — после согласования первичных требований. */
  bftDeep?: { stage: 'building' | 'ready' | 'failed'; startedAt: string; finishedAt: string | null } | null
  /** Страница полного БФТ в Confluence («Отправить в Confluence», ADR-0028); не публиковали — null. */
  confluence?: { url: string; title: string | null; publishedAt: string | null } | null
  /** Задача или эпик Jira заявки (ставит PO). */
  jira?: { url: string; key: string; setAt: string; by?: string } | null
  /** Базовый адрес Jira задан на сервере: можно ввести просто ключ. */
  jiraBase?: boolean
  /** Смотрит PO (администратор портала): доска и правка ссылки Jira. */
  manage?: boolean
  /** Карточка заявки на доске «Управление БФТ» (bft-manager) — только PO. */
  board?: { hash: string } | null
  /** Связанные документы заявки — те же, что на доске «Управление БФТ» (src/request-docs.ts). */
  docs?: RequestDocs | null
}

export type JiraSave = { ok: true; jira: SessionInfo['jira'] } | { ok: false; error: string }

export { statusesOf, type StatusMove, type TicketStatuses } from './statuses.js'
import type { StatusMove, TicketStatuses } from './statuses.js'

interface InfoProps {
  sessionId: string
  loadInfo(sessionId: string): Promise<SessionInfo | undefined>
  openAcceptance(sessionId: string): void
  openBft(sessionId: string): void
  /** Документ БФТ в панели с открытым окном «Отправить в Confluence». */
  openConfluence?(sessionId: string): void
  saveJira?(sessionId: string, url: string): Promise<JiraSave>
  loadStatuses?(taskId: number): Promise<TicketStatuses | undefined>
  moveStatus?(kind: 'requests' | 'bft', taskId: number, status: string): Promise<StatusMove>
}

const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/**
 * Детальная страница заявки на доске «Управление БФТ»: доска — оверлей bft-manager в том же
 * окне и слушает hashchange. Ставим только хэш — адрес портала (и base) не трогаем.
 */
export function openBoard(hash: string): void {
  if (location.hash !== hash) location.hash = hash
}

/** Подпись и значение в сетке «Заявки» (две колонки; узкая панель — значение переносится). */
const cellLabel = { ...muted, alignSelf: 'start', paddingTop: 4 } as const
const fullRow = { gridColumn: '1 / -1' } as const

/** «JIRA» в разделе «Заявка»: показать ключ, PO — поставить или поменять. */
function JiraField({ sessionId, info, saveJira, onSaved, reload }: { sessionId: string; info: SessionInfo; saveJira?: InfoProps['saveJira']; onSaved(jira: SessionInfo['jira']): void; reload(): void }): ReactElement {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const jira = info.jira
  const canEdit = !!info.manage && !!saveJira
  const save = (url: string) => {
    if (!saveJira) return
    setBusy(true)
    setError('')
    void saveJira(sessionId, url).then((res) => {
      setBusy(false)
      if (!res.ok) { setError(res.error); return }
      onSaved(res.jira)
      setEditing(false)
      setValue('')
    }, (e: unknown) => { setBusy(false); setError(e instanceof Error ? e.message : String(e)) })
  }
  const form = (
    <form data-jira-form onSubmit={(e) => { e.preventDefault(); save(value) }} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={info.jiraBase ? 'KEY-123 или ссылка …/browse/KEY-123' : 'https://…/browse/KEY-123'}
        aria-label="Ссылка на JIRA"
        style={{ ...field, flex: '1 1 180px', minWidth: 0 }}
      />
      <button type="submit" disabled={busy || !value.trim()} style={btn('primary', busy || !value.trim())}>Сохранить</button>
      {jira ? <button type="button" disabled={busy} onClick={() => { setEditing(false); setError('') }} style={btn()}>Отмена</button> : null}
    </form>
  )
  return (
    <>
      <span style={cellLabel}>Ссылка на JIRA</span>
      <div data-jira style={{ minWidth: 0 }}>
        {jira && !editing
          ? <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              {jira.url ? <a href={jira.url} target="_blank" rel="noreferrer" style={linkStyle} data-jira-key>{jira.key}</a> : <b data-jira-key>{jira.key}</b>}
              {canEdit
                ? <>
                    <button type="button" onClick={() => { setValue(jira.url); setEditing(true) }} style={btn('link')}>Изменить</button>
                    <button type="button" disabled={busy} onClick={() => save('')} style={btn('link', busy)}>Убрать</button>
                  </>
                : null}
            </div>
          : canEdit ? <>{form}<JiraPublish sessionId={sessionId} info={info} onLinked={reload} /></> : <div style={{ marginTop: 2 }}>не указана</div>}
        {error ? <div role="alert" style={errorText}>{error}</div> : null}
      </div>
    </>
  )
}
/**
 * Статусы в разделе «Заявка» (только PO): запрос и его БФТ — теми же колонками и тем же
 * bft-manager.move, что на доске. «Ожидает PO» требует ответственного — тогда подсказка открыть доску.
 */
function StatusField({ taskId, board, docs, loadStatuses, moveStatus }: { taskId: number; board?: { hash: string } | null; docs?: RequestDocs | null | undefined; loadStatuses: NonNullable<InfoProps['loadStatuses']>; moveStatus: NonNullable<InfoProps['moveStatus']> }): ReactElement | null {
  const [st, setSt] = useState<TicketStatuses | undefined | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const reload = () => loadStatuses(taskId).then((v) => setSt(v)).catch(() => setSt(undefined))
  useEffect(() => {
    void reload()
    // Статус меняет и цикл заявки (публикация → «Оценка»), и PO на доске — догоняем, пока вкладка открыта.
    const timer = setInterval(() => { void reload() }, STATUS_POLL_MS)
    return () => clearInterval(timer)
  }, [taskId]) // eslint-disable-line react-hooks/exhaustive-deps
  if (st === null) return <div data-status-field style={{ ...muted, ...fullRow }}>Статус: загружаю…</div>
  if (!st) return <div data-status-field style={{ ...muted, ...fullRow }}>Статус: заявки нет на доске «Управление БФТ».</div>
  const change = (kind: 'requests' | 'bft', id: number, status: string) => {
    setBusy(kind); setError(''); setDone('')
    void moveStatus(kind, id, status).then((res) => {
      setBusy('')
      if (!res.ok) { setError(res.error); return }
      setDone(kind === 'bft' ? `БФТ → «${status}»` : `Запрос → «${status}»`)
      void reload()
    }, (e: unknown) => { setBusy(''); setError(e instanceof Error ? e.message : String(e)) })
  }
  const select = (kind: 'requests' | 'bft', id: number, value: string, options: string[], label: string) => (
    <select data-status={kind} aria-label={label} value={value} disabled={!!busy} onChange={(e) => change(kind, id, e.target.value)} style={field}>
      {(options.includes(value) ? options : [value, ...options]).map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  )
  return (
    <>
      <span style={cellLabel} data-status-field>Статус запроса</span>
      <span>{select('requests', st.request.id, st.request.status, st.request.options, 'Статус запроса')}</span>
      <span style={cellLabel}>Статус БФТ</span>
      <span>{st.bft
        ? <>{select('bft', st.bft.id, st.bft.status, st.bft.options, 'Статус БФТ')}<span style={{ ...muted, marginLeft: 8 }}>#{st.bft.id}</span></>
        : <span data-bft-doc-state={docs?.bft.state ?? ''} style={muted}>{bftDocLabel(docs)}</span>}</span>
      {busy ? <div style={{ ...muted, ...fullRow }}>Меняю статус…</div> : null}
      {done && !busy && !error ? <div style={{ ...muted, ...fullRow }} role="status">{done}</div> : null}
      {error
        ? <div role="alert" style={{ ...errorText, ...fullRow, marginTop: 0 }}>
            {error}
            {board ? <> <a href={location.pathname + location.search + board.hash} onClick={(e) => { e.preventDefault(); openBoard(board.hash) }} style={linkStyle}>Открыть на доске</a></> : null}
          </div>
        : null}
    </>
  )
}

/** Опрос статусов доски во вкладке «Информация» (overview трекера — тяжелее sessionInfo). */
const STATUS_POLL_MS = 10_000

/**
 * «Статус БФТ» без задачи проработки на доске БФТ: фактическое состояние документа и публикаций
 * (request-docs.ts), а не обещание «появится, когда запрос перейдёт дальше» — документ мог давно быть готов и опубликован.
 */
export function bftDocLabel(docs: Pick<RequestDocs, 'bft'> | null | undefined): string {
  if (!docs) return 'задачи проработки на доске БФТ нет'
  return docs.bft.hasDocument ? `${docs.bft.label} (задачи на доске БФТ нет)` : `${docs.bft.label} · задачи на доске БФТ нет`
}

/** Строка документа из общей модели: тон, слово статуса и пометка со временем. */
export function docStatus(row: DocRow, note?: (at: string) => string): { tone: Tone; label: string; note?: string } {
  return { tone: row.tone, label: row.label, ...(row.at && note ? { note: note(row.at) } : {}) }
}

/** Документ: статус словом и цветом. */
const fastStatus = (f: NonNullable<SessionInfo['bftFast']>): { tone: Tone; label: string; note?: string } =>
  f.building ? { tone: 'progress', label: 'Собирается' } : f.approvedAt ? { tone: 'ok', label: 'Согласован', note: when(f.approvedAt) } : { tone: 'wait', label: 'На согласовании' }
const deepStatus = (d: NonNullable<SessionInfo['bftDeep']>): { tone: Tone; label: string; note?: string } =>
  d.stage === 'building' ? { tone: 'progress', label: 'Собирается' }
    : d.stage === 'failed' ? { tone: 'error', label: 'Не собран', note: 'Откройте документ, чтобы собрать заново.' }
      : { tone: 'ok', label: 'Готов', ...(d.finishedAt ? { note: `собран ${when(d.finishedAt)}` } : {}) }
const MATERIAL: Record<SessionInfo['files'][number]['status'], Tone> = { ready: 'ok', pending: 'progress', error: 'error' }

export function InfoView({ sessionId, loadInfo, openAcceptance, openBft, openConfluence, saveJira, loadStatuses, moveStatus }: InfoProps): ReactElement {
  const [info, setInfo] = useState<SessionInfo | undefined>()
  const reload = () => { void loadInfo(sessionId).then((value) => { if (value) setInfo(value) }).catch(() => undefined) }
  useEffect(() => {
    let alive = true
    const tick = () => { void loadInfo(sessionId).then((value) => { if (alive && value) setInfo(value) }).catch(() => undefined) }
    tick()
    const timer = setInterval(tick, 3000) // материалы разбираются в фоне — статус догоняет
    return () => { alive = false; clearInterval(timer) }
  }, [sessionId, loadInfo])
  const open = (onClick: () => void, data?: string) => <button type="button" {...(data ? { [data]: '' } : {})} onClick={onClick} style={btn()}>Открыть</button>
  // Общая модель (request-docs.ts) — та же, что на доске; старый портал без docs — по-прежнему из bftFast/bftDeep.
  const docs = info?.docs ?? undefined
  const fast = docs ? (docs.fast.tone === 'idle' ? undefined : docStatus(docs.fast, when)) : info?.bftFast ? fastStatus(info.bftFast) : undefined
  const deep = docs
    ? (docs.deep.stage === 'none' ? undefined : docStatus(docs.deep, (at) => docs.deep.stage === 'ready' ? `собран ${when(at)}` : `сборка с ${when(at)}`))
    : info?.bftDeep ? deepStatus(info.bftDeep) : undefined
  const deepNote = docs?.deep.stage === 'rebuilding' ? `${deep?.note ? `${deep.note} · ` : ''}скачать можно готовую версию`
    : docs?.deep.stage === 'failed' ? 'Откройте документ, чтобы собрать заново.' : deep?.note
  const deepDownloads = docs ? docs.deep.downloads.map((d) => d.format) : info?.bftDeep?.stage === 'ready' ? (['docx', 'pdf', 'md'] as const) : []
  return (
    <Scroll data-customer-info={sessionId}>
      <Section title="Заявка" aside={info?.board ? 'на доске «Управление БФТ»' : undefined}>
        <Row
          first
          title={info?.ticket
            ? <span style={{ fontSize: 17 }}>
                {/* PO — карточка заявки на доске «Управление БФТ» в том же окне; заказчику — номер
                    (и ссылка трекера, если он публичный: TRACKER_PUBLIC_URL). */}
                {info.board
                  ? <a href={location.pathname + location.search + info.board.hash} data-board-link onClick={(e) => { e.preventDefault(); openBoard(info.board!.hash) }} style={linkStyle} title="Открыть заявку на доске «Управление БФТ»">Заявка #{info.ticket.taskId}</a>
                  : info.ticket.url
                    ? <a href={info.ticket.url} target="_blank" rel="noreferrer" style={linkStyle}>Заявка #{info.ticket.taskId}</a>
                    : <span>Заявка #{info.ticket.taskId}</span>}
              </span>
            : info ? 'Заявка появится после первого сообщения.' : 'Загружаю…'}
        >
          {info?.ticket
            ? <div style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, auto) 1fr', gap: '8px 14px', alignItems: 'center', marginTop: 10 }}>
                {info.manage && loadStatuses && moveStatus
                  ? <StatusField taskId={info.ticket.taskId} board={info.board} docs={docs} loadStatuses={loadStatuses} moveStatus={moveStatus} />
                  : null}
                <JiraField sessionId={sessionId} info={info} saveJira={saveJira} onSaved={(jira) => setInfo((cur) => (cur ? { ...cur, jira } : cur))} reload={reload} />
              </div>
            : null}
        </Row>
      </Section>

      <Section title="Документы">
        <Row
          first
          data-demo-card=""
          title="Сценарий приёмки"
          status={info?.demo ? <Pill tone={info.demo.approved ? 'ok' : 'wait'}>{info.demo.approved ? 'Согласован' : 'На согласовании'}</Pill> : <Pill tone="idle">Не составлен</Pill>}
          note={info?.demo ? `«${info.demo.title}»` : undefined}
          actions={info?.demo ? open(() => openAcceptance(sessionId)) : null}
        />
        <Row
          data-bft-fast-card=""
          title="Быстрая версия БФТ"
          status={fast ? <Pill tone={fast.tone}>{fast.label}</Pill> : <Pill tone="idle">Не собрана</Pill>}
          note={fast ? fast.note : 'Соберётся в чате после подтверждения заявки.'}
          actions={info?.bftFast ? open(() => openBft(sessionId), 'data-bft-fast') : null}
        />
        <Row
          data-bft-deep-card=""
          title="Полный БФТ"
          status={deep ? <Pill tone={deep.tone}>{deep.label}</Pill> : <Pill tone="idle">Не собран</Pill>}
          note={deep ? deepNote : 'Соберётся после «Да, согласен» на первичных требованиях.'}
          actions={info?.bftDeep
            ? <>
                {deepDownloads.length
                  ? deepDownloads.map((format) => (
                      <a key={format} href={portalHref(`/api/customer-form.bftDownload?session=${encodeURIComponent(sessionId)}&doc=deep&format=${format}`)} download title={`Скачать .${format}`} style={{ ...muted, opacity: 0.8, color: 'inherit', textUnderlineOffset: 3, padding: '0 2px' }}>.{format}</a>
                    ))
                  : null}
                {open(() => openBft(sessionId))}
              </>
            : null}
        />
        <Row
          data-confluence-card=""
          title="Confluence"
          status={info?.confluence ? <Pill tone="ok">Опубликован</Pill> : <Pill tone="idle">Не опубликован</Pill>}
          note={info?.confluence
            ? <>{info.confluence.title ? `«${info.confluence.title}»` : 'Страница БФТ'}{info.confluence.publishedAt ? ` · ${when(info.confluence.publishedAt)}` : ''}</>
            : undefined}
          actions={info?.confluence
            ? <a href={info.confluence.url} target="_blank" rel="noreferrer" style={{ ...btn(), textDecoration: 'none', display: 'inline-block', boxSizing: 'border-box' }} data-confluence-link>Открыть ↗</a>
            : null}
        >
          {info && !info.confluence ? <div style={{ marginTop: 6 }}><ConfluencePublish sessionId={sessionId} info={info} openConfluence={openConfluence} /></div> : null}
        </Row>
      </Section>

      <FormCard sessionId={sessionId} form={info?.form} loaded={!!info} openBft={openBft} />

      <Section title="Материалы диалога" aside={String(info?.files.length ?? 0)}>
        {info?.files.length
          ? info.files.map((file, i) => (
              <Row
                key={file.id}
                first={i === 0}
                data-material={file.name}
                title={<><span style={{ ...muted, fontWeight: 600, marginRight: 6 }}>{file.id}</span>{file.name}</>}
                status={file.status === 'ready' ? null : <Pill tone={MATERIAL[file.status]}>{file.status === 'pending' ? 'Разбирается' : 'Не разобран'}</Pill>}
                note={file.status === 'error' ? file.error ?? '' : file.status === 'ready' ? file.label : undefined}
              />
            ))
          : <Row first title="Файлов и ссылок пока нет" note="Приложите их в чате — здесь появится разбор." />}
      </Section>
      {info?.ticket && info.files.length ? <div style={{ ...muted, margin: '-10px 2px 0' }}>Исходные файлы и расшифровки лежат в заявке — по ссылке выше.</div> : null}
    </Scroll>
  )
}

/** «Информация» вкладкой правой панели: сессия — чата на экране, загрузчик — от клиента. */
export function InfoTab(): ReactElement {
  const sessionId = useScreenSession()
  const { loadInfo, openAcceptance, openBft, openConfluence, saveJira, loadStatuses, moveStatus } = bftWatch
  if (!sessionId || !loadInfo || !openAcceptance || !openBft) {
    return <Scroll data-customer-info=""><div style={muted}>Откройте чат заявки — здесь появятся заявка, сценарий приёмки и документы БФТ.</div></Scroll>
  }
  return <InfoView sessionId={sessionId} loadInfo={loadInfo} openAcceptance={openAcceptance} openBft={openBft} openConfluence={openConfluence} saveJira={saveJira} loadStatuses={loadStatuses} moveStatus={moveStatus} />
}
