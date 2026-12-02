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
const bftListeners = new Set<() => void>()
export function bumpBft(sessionId: string): void {
  bftVersions.set(sessionId, (bftVersions.get(sessionId) ?? 0) + 1)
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
  const src = portalHref(`/api/customer-form.bftFast?session=${encodeURIComponent(sessionId)}&v=${version}`)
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
}

interface InfoProps {
  sessionId: string
  loadInfo(sessionId: string): Promise<SessionInfo | undefined>
  openAcceptance(sessionId: string): void
  openBft(sessionId: string): void
}

const muted = { opacity: 0.65, fontSize: 13 }
const card = { border: '1px solid rgba(127,127,127,.28)', borderRadius: 12, padding: '12px 14px', margin: '0 0 14px' }

export function InfoView({ sessionId, loadInfo, openAcceptance, openBft }: InfoProps): ReactElement {
  const [info, setInfo] = useState<SessionInfo | undefined>()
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
          ? <div style={{ fontSize: 16, marginTop: 4 }}>
              {/* Без публичного трекера (TRACKER_PUBLIC_URL='') ссылки нет — только номер. */}
              {info.ticket.url
                ? <><a href={info.ticket.url} target="_blank" rel="noreferrer" style={{ color: 'inherit', fontWeight: 600 }}>Заявка #{info.ticket.taskId}</a>
                    <span style={{ ...muted, marginLeft: 8 }}>{info.ticket.url}</span></>
                : <span style={{ fontWeight: 600 }}>Заявка #{info.ticket.taskId}</span>}
            </div>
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
              {info.bftFast.building ? 'собирается…' : info.bftFast.approvedAt ? `согласован ${new Date(info.bftFast.approvedAt).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}` : 'на согласовании'}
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
    </div>
  )
}

/** «Информация» вкладкой правой панели: сессия — чата на экране, загрузчик — от клиента. */
export function InfoTab(): ReactElement {
  const sessionId = useScreenSession()
  const { loadInfo, openAcceptance, openBft } = bftWatch
  if (!sessionId || !loadInfo || !openAcceptance || !openBft) {
    return <div style={{ padding: '20px 24px', opacity: 0.7 }} data-customer-info="">Откройте чат заявки — здесь появятся заявка, сценарий приёмки и документы БФТ.</div>
  }
  return <InfoView sessionId={sessionId} loadInfo={loadInfo} openAcceptance={openAcceptance} openBft={openBft} />
}
