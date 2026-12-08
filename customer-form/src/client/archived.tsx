/**
 * Экран архивного чата (ссылка `?session=<id>` на сессию из архива).
 *
 * Ядро dsh архивные чаты не открывает, а правая панель у него живёт только у выбранной
 * сессии — значит, штатного сайдбара у архивного чата нет. Портал показывает свою
 * страницу поверх главной (слот `shell.overlay`, как «Управление БФТ»):
 *  - по центру — «Разархивировать» (возвращает сессию из архива и открывает чат);
 *  - справа — кнопка «Информация о заявке»: та же «Информация», что во вкладке обычного чата
 *    (заявка, документы БФТ, сценарий приёмки, материалы); документы открываются тут же, в панели.
 */
import { useState, useSyncExternalStore, type ReactElement } from 'react'
import { ARCHIVED_TEXT } from '../archived.js'
import { portalHref } from './url.js'
import { bftWatch, InfoView } from './panels.js'
import { btn, errorText, muted } from './info-ui.js'

interface ArchivedState {
  readonly sessionId: string
  /** Вернуть из архива и открыть чат; бросает с понятным текстом при отказе. */
  readonly restore: () => Promise<void>
}

let state: ArchivedState | undefined
const listeners = new Set<() => void>()
const emit = () => { for (const listener of listeners) listener() }

/** Показать экран архивного чата; возвращает снятие экрана. */
export function showArchivedChat(next: ArchivedState): () => void {
  state = next
  emit()
  return hideArchivedChat
}
export function hideArchivedChat(): void {
  if (!state) return
  state = undefined
  emit()
}

function useArchived(): ArchivedState | undefined {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => state,
  )
}

type Viewer = { title: string; src: string }

const asideStyle = {
  width: 'min(520px, 100vw)', flex: 'none', display: 'flex', flexDirection: 'column',
  borderLeft: '1px solid rgba(127,127,127,.3)', minWidth: 0, minHeight: 0,
} as const

/** Содержимое правой панели: «Информация» или открытый из неё документ (iframe). */
function Sidebar({ sessionId, onClose }: { sessionId: string; onClose: () => void }): ReactElement {
  const [viewer, setViewer] = useState<Viewer | undefined>()
  const { loadInfo, loadStatuses, moveStatus, saveJira } = bftWatch
  const page = (title: string, path: string, hash = '') => setViewer({ title, src: portalHref(`${path}?session=${encodeURIComponent(sessionId)}`) + hash })
  return (
    <aside data-archived-sidebar="" aria-label={ARCHIVED_TEXT.sidebar} style={asideStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderBottom: '1px solid rgba(127,127,127,.2)' }}>
        {viewer ? <button type="button" data-archived-back="" onClick={() => setViewer(undefined)} style={btn('link')}>{ARCHIVED_TEXT.back}</button> : null}
        <strong style={{ flex: 1, fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{viewer?.title ?? ARCHIVED_TEXT.sidebar}</strong>
        <button type="button" data-archived-sidebar-close="" aria-label={ARCHIVED_TEXT.sidebarClose} title={ARCHIVED_TEXT.sidebarClose} onClick={onClose} style={btn()}>✕</button>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        {viewer
          ? <iframe key={viewer.src} src={viewer.src} title={viewer.title} data-archived-doc="" style={{ border: 0, width: '100%', height: '100%', display: 'block', background: '#fff' }} />
          : loadInfo
            ? <InfoView
                sessionId={sessionId}
                loadInfo={loadInfo}
                openAcceptance={() => page('Сценарий приёмки', '/api/customer-form.demo')}
                openBft={() => page('Документ БФТ', '/api/customer-form.bftFast')}
                openConfluence={() => page('Документ БФТ', '/api/customer-form.bftFast', '#confluence')}
                {...(saveJira ? { saveJira } : {})}
                {...(loadStatuses ? { loadStatuses } : {})}
                {...(moveStatus ? { moveStatus } : {})}
              />
            : <div style={{ ...muted, padding: 16 }}>Загружаю…</div>}
      </div>
    </aside>
  )
}

/** Слот `shell.overlay`: пока открыта ссылка на архивный чат — экран «Разархивировать» вместо чата. */
export function ArchivedChat(): ReactElement | null {
  const archived = useArchived()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [open, setOpen] = useState(false)
  if (!archived) return null
  const restore = () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    archived.restore().catch((e: unknown) => {
      setError(`${ARCHIVED_TEXT.failed}${e instanceof Error && e.message ? `: ${e.message}` : ''}`)
    }).finally(() => setBusy(false))
  }
  return (
    // z-index ниже кнопки меню «Управление БФТ» (35): меню портала остаётся доступным.
    <div data-archived-chat={archived.sessionId} style={{ position: 'fixed', inset: 0, zIndex: 30, display: 'flex', background: 'var(--dsw-alias-bg-base, Canvas)', color: 'var(--dsw-alias-label-primary, CanvasText)' }}>
      <main style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, textAlign: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>{ARCHIVED_TEXT.title}</h2>
        <p style={{ ...muted, margin: 0, maxWidth: 420, lineHeight: 1.45 }}>{ARCHIVED_TEXT.note}</p>
        <button type="button" data-archived-restore="" disabled={busy} onClick={restore} style={{ ...btn('primary', busy), padding: '8px 20px', fontSize: 15, minHeight: 40, borderRadius: 10 }}>
          {busy ? ARCHIVED_TEXT.restoring : ARCHIVED_TEXT.restore}
        </button>
        {error ? <div role="alert" data-archived-error="" style={errorText}>{error}</div> : null}
      </main>
      {open
        ? <Sidebar sessionId={archived.sessionId} onClose={() => setOpen(false)} />
        : <button type="button" data-archived-sidebar-open="" aria-label={ARCHIVED_TEXT.sidebar} aria-expanded="false" title={ARCHIVED_TEXT.sidebar} onClick={() => setOpen(true)} style={{ ...btn(), position: 'absolute', top: 10, right: 12 }}>{ARCHIVED_TEXT.sidebar}</button>}
    </div>
  )
}
