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
import { useEffect, useState, type ReactElement, useSyncExternalStore } from 'react'
import { portalHref } from './url.js'
import { FormCard } from './info-form.js'
import { ConfluencePublish, JiraPublish } from './info-publish.js'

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

const muted = { opacity: 0.65, fontSize: 13 }
const linkStyle = { color: 'inherit', fontWeight: 600 }
const button = { marginLeft: 10, cursor: 'pointer', borderRadius: 8, padding: '2px 10px', border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' }
const when = (iso: string) => new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })

/**
 * Детальная страница заявки на доске «Управление БФТ»: доска — оверлей bft-manager в том же
 * окне и слушает hashchange. Ставим только хэш — адрес портала (и base) не трогаем.
 */
export function openBoard(hash: string): void {
  if (location.hash !== hash) location.hash = hash
}

/** «Ссылка на JIRA» в карточке «Обращение»: показать ключ, PO — поставить или поменять. */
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
    <form data-jira-form onSubmit={(e) => { e.preventDefault(); save(value) }} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginTop: 4 }}>
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={info.jiraBase ? 'KEY-123 или ссылка …/browse/KEY-123' : 'https://…/browse/KEY-123'}
        aria-label="Ссылка на JIRA"
        style={{ flex: '1 1 220px', minWidth: 0, font: 'inherit', fontSize: 14, padding: '3px 8px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' }}
      />
      <button type="submit" disabled={busy || !value.trim()} style={{ ...button, marginLeft: 0 }}>Сохранить</button>
      {jira ? <button type="button" disabled={busy} onClick={() => { setEditing(false); setError('') }} style={{ ...button, marginLeft: 0 }}>Отмена</button> : null}
    </form>
  )
  return (
    <div style={{ marginTop: 10 }} data-jira>
      <div style={muted}>Ссылка на JIRA</div>
      {jira && !editing
        ? <div style={{ marginTop: 2 }}>
            {jira.url ? <a href={jira.url} target="_blank" rel="noreferrer" style={linkStyle} data-jira-key>{jira.key}</a> : <b data-jira-key>{jira.key}</b>}
            {canEdit
              ? <>
                  <button type="button" onClick={() => { setValue(jira.url); setEditing(true) }} style={button}>Изменить</button>
                  <button type="button" disabled={busy} onClick={() => save('')} style={button}>Убрать</button>
                </>
              : null}
          </div>
        : canEdit ? <>{form}<JiraPublish sessionId={sessionId} info={info} onLinked={reload} /></> : <div style={{ marginTop: 2 }}>не указана</div>}
      {error ? <div role="alert" style={{ ...muted, opacity: 1, color: '#d33', marginTop: 4 }}>{error}</div> : null}
    </div>
  )
}
/**
 * Статусы в карточке «Обращение» (только PO): запрос и его БФТ — теми же колонками и тем же
 * bft-manager.move, что на доске. «Ожидает PO» требует ответственного — тогда подсказка открыть доску.
 */
function StatusField({ taskId, board, loadStatuses, moveStatus }: { taskId: number; board?: { hash: string } | null; loadStatuses: NonNullable<InfoProps['loadStatuses']>; moveStatus: NonNullable<InfoProps['moveStatus']> }): ReactElement | null {
  const [st, setSt] = useState<TicketStatuses | undefined | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const reload = () => loadStatuses(taskId).then((v) => setSt(v)).catch(() => setSt(undefined))
  useEffect(() => { void reload() }, [taskId]) // eslint-disable-line react-hooks/exhaustive-deps
  if (st === null) return <div style={{ ...muted, marginTop: 10 }}>Статус: загружаю…</div>
  if (!st) return <div style={{ ...muted, marginTop: 10 }}>Статус: заявки нет на доске «Управление БФТ».</div>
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
    <select
      data-status={kind}
      aria-label={label}
      value={value}
      disabled={!!busy}
      onChange={(e) => change(kind, id, e.target.value)}
      style={{ font: 'inherit', fontSize: 14, padding: '3px 8px', borderRadius: 8, border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit', maxWidth: '100%' }}
    >
      {(options.includes(value) ? options : [value, ...options]).map((o) => <option key={o} value={o}>{o}</option>)}
    </select>
  )
  return (
    <div style={{ marginTop: 10 }} data-status-field>
      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', alignItems: 'center' }}>
        <span style={muted}>Статус запроса</span>
        <span>{select('requests', st.request.id, st.request.status, st.request.options, 'Статус запроса')}</span>
        <span style={muted}>Статус БФТ</span>
        <span>{st.bft
          ? <>{select('bft', st.bft.id, st.bft.status, st.bft.options, 'Статус БФТ')}<span style={{ ...muted, marginLeft: 8 }}>#{st.bft.id}</span></>
          : <span style={muted}>проработки БФТ ещё нет — появится при «Ожидает PO»</span>}</span>
      </div>
      {busy ? <div style={{ ...muted, marginTop: 4 }}>Меняю статус…</div> : null}
      {done && !busy && !error ? <div style={{ ...muted, marginTop: 4 }} role="status">{done}</div> : null}
      {error
        ? <div role="alert" style={{ ...muted, opacity: 1, color: '#d33', marginTop: 4 }}>
            {error}
            {board ? <> <a href={location.pathname + location.search + board.hash} onClick={(e) => { e.preventDefault(); openBoard(board.hash) }} style={{ color: 'inherit', fontWeight: 600 }}>Открыть на доске</a></> : null}
          </div>
        : null}
    </div>
  )
}

const card = { border: '1px solid rgba(127,127,127,.28)', borderRadius: 12, padding: '12px 14px', margin: '0 0 14px' }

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
  return (
    <div style={{ padding: '20px 24px', maxWidth: 820, margin: '0 auto', lineHeight: 1.5 }} data-customer-info={sessionId}>
      <div style={card}>
        <div style={muted}>Обращение</div>
        {info?.ticket
          ? <>
              <div style={{ fontSize: 16, marginTop: 4 }}>
                {/* PO — карточка заявки на доске «Управление БФТ» в том же окне; заказчику — номер
                    (и ссылка трекера, если он публичный: TRACKER_PUBLIC_URL). */}
                {info.board
                  ? <a href={location.pathname + location.search + info.board.hash} data-board-link onClick={(e) => { e.preventDefault(); openBoard(info.board!.hash) }} style={linkStyle} title="Открыть заявку на доске «Управление БФТ»">Заявка #{info.ticket.taskId}</a>
                  : info.ticket.url
                    ? <a href={info.ticket.url} target="_blank" rel="noreferrer" style={linkStyle}>Заявка #{info.ticket.taskId}</a>
                    : <span style={{ fontWeight: 600 }}>Заявка #{info.ticket.taskId}</span>}
                {info.board ? <span style={{ ...muted, marginLeft: 8 }}>на доске «Управление БФТ»</span> : info.ticket.url ? <span style={{ ...muted, marginLeft: 8 }}>{info.ticket.url}</span> : null}
              </div>
              {info.manage && loadStatuses && moveStatus
                ? <StatusField taskId={info.ticket.taskId} board={info.board} loadStatuses={loadStatuses} moveStatus={moveStatus} />
                : null}
              <JiraField sessionId={sessionId} info={info} saveJira={saveJira} onSaved={(jira) => setInfo((cur) => (cur ? { ...cur, jira } : cur))} reload={reload} />
            </>
          : <div style={{ marginTop: 4 }}>{info ? 'Заявка появится после первого сообщения.' : 'Загружаю…'}</div>}
      </div>
      <div style={card}>
        <div style={muted}>Сценарий приёмки</div>
        {info?.demo
          ? <div style={{ marginTop: 4 }}>
              «{info.demo.title}» — {info.demo.approved ? 'согласован' : 'на согласовании'}
              <button type="button" onClick={() => openAcceptance(sessionId)} style={{ marginLeft: 10, cursor: 'pointer', borderRadius: 8, padding: '2px 10px', border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' }}>Открыть</button>
            </div>
          : <div style={{ marginTop: 4 }}>Ещё не составлен.</div>}
      </div>
      <div style={card}>
        <div style={muted}>Быстрая версия БФТ</div>
        {info?.bftFast
          ? <div style={{ marginTop: 4 }}>
              {info.bftFast.building ? 'собирается…' : info.bftFast.approvedAt ? `согласован ${when(info.bftFast.approvedAt)}` : 'на согласовании'}
              <button type="button" data-bft-fast onClick={() => openBft(sessionId)} style={{ marginLeft: 10, cursor: 'pointer', borderRadius: 8, padding: '2px 10px', border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' }}>Открыть</button>
            </div>
          : <div style={{ marginTop: 4 }}>Соберётся в чате после подтверждения заявки.</div>}
      </div>
      <div style={card} data-bft-deep-card>
        <div style={muted}>Полный БФТ</div>
        {info?.bftDeep
          ? <div style={{ marginTop: 4 }}>
              {info.bftDeep.stage === 'building' ? 'собирается…' : info.bftDeep.stage === 'failed' ? 'не собран — откройте, чтобы собрать заново' : 'готов'}
              <button type="button" onClick={() => openBft(sessionId)} style={{ marginLeft: 10, cursor: 'pointer', borderRadius: 8, padding: '2px 10px', border: '1px solid rgba(127,127,127,.4)', background: 'transparent', color: 'inherit' }}>Открыть</button>
              {info.bftDeep.stage === 'ready' && (
                <div style={{ marginTop: 6 }}>
                  Скачать:{' '}
                  {(['docx', 'pdf', 'md'] as const).map((format) => (
                    <a key={format} href={portalHref(`/api/customer-form.bftDownload?session=${encodeURIComponent(sessionId)}&doc=deep&format=${format}`)} download style={{ color: 'inherit', fontWeight: 600, marginRight: 12 }}>.{format}</a>
                  ))}
                </div>
              )}
            </div>
          : <div style={{ marginTop: 4 }}>Соберётся после «Да, согласен» на первичных требованиях.</div>}
      </div>
      <div style={card} data-confluence-card>
        <div style={muted}>Confluence</div>
        {info?.confluence
          ? <div style={{ marginTop: 4 }}>
              {info.confluence.title ? <>«{info.confluence.title}» </> : 'Страница БФТ '}
              <a href={info.confluence.url} target="_blank" rel="noreferrer" style={{ ...linkStyle, marginLeft: 4 }} data-confluence-link>открыть</a>
              {info.confluence.publishedAt ? <div style={muted}>опубликовано {when(info.confluence.publishedAt)}</div> : null}
            </div>
          : <div style={{ marginTop: 4 }}>
              Не опубликован
              {info ? <ConfluencePublish sessionId={sessionId} info={info} openConfluence={openConfluence} /> : null}
            </div>}
      </div>
      <div style={card}>
        <div style={muted}>Материалы диалога ({info?.files.length ?? 0})</div>
        {info?.files.length
          ? <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {info.files.map((file) => (
                <li key={file.id} data-material={file.name} style={{ margin: '4px 0' }}>
                  <b>{file.id}</b> {file.name}
                  <div style={muted}>{file.status === 'pending' ? 'разбирается…' : file.status === 'error' ? `не разобран: ${file.error ?? ''}` : file.label}</div>
                </li>
              ))}
            </ul>
          : <div style={{ marginTop: 4 }}>Файлов и ссылок пока нет.</div>}
        {info?.ticket && info.files.length ? <div style={{ ...muted, marginTop: 8 }}>Исходные файлы и расшифровки лежат в заявке — по ссылке выше.</div> : null}
      </div>
      <FormCard sessionId={sessionId} form={info?.form} loaded={!!info} openBft={openBft} />
    </div>
  )
}

/** «Информация» вкладкой правой панели: сессия — чата на экране, загрузчик — от клиента. */
export function InfoTab(): ReactElement {
  const sessionId = useScreenSession()
  const { loadInfo, openAcceptance, openBft, openConfluence, saveJira, loadStatuses, moveStatus } = bftWatch
  if (!sessionId || !loadInfo || !openAcceptance || !openBft) {
    return <div style={{ padding: '20px 24px', opacity: 0.7 }} data-customer-info="">Откройте чат заявки — здесь появятся заявка, сценарий приёмки и документы БФТ.</div>
  }
  return <InfoView sessionId={sessionId} loadInfo={loadInfo} openAcceptance={openAcceptance} openBft={openBft} openConfluence={openConfluence} saveJira={saveJira} loadStatuses={loadStatuses} moveStatus={moveStatus} />
}
