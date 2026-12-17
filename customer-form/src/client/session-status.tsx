/**
 * Микростатус воронки в сайдбаре «Сессии» (администратор портала, ADR-0020):
 * у строк сессий workspace «Customer-requests» — пометка стадии заявки и
 * сортировка списка по воронке, чтобы PO из режима чата видел, что требует
 * внимания, не уходя на доску.
 *
 * Механика — только официальные слоты ядра и стабильные data-атрибуты:
 *  - `sidebar.session.row.trailing` — неинтерактивная метка после времени
 *    строки (контракт dsh-client-ui-workspace; скрывается ядром при ховере
 *    строки вместе со временем — полный статус в hover-карточке);
 *  - `sidebar.session.row.hover` — секция hover-карточки строки: воронка,
 *    колонка трекера, номер заявки, дата обновления;
 *  - сортировка — CSS `order` по `data-row-key="session:<id>"`: DOM ядро
 *    не трогаем (React не конфликтует), контейнер группы становится flex-колонкой.
 *
 * Данные — тот же `/api/customer-form.bftList`, что читает «Требования»
 * (request-sidebar.tsx): карта «сессия → стадия» обновляется опросом раз в 30 с.
 * Подключается только администратору (client/index.ts): заказчику сайдбар скрыт.
 */
import { useSyncExternalStore, type ReactElement } from 'react'
import { STAGE_SHORT, STAGE_SORT_RANK, type BftCard, type BftStage } from '../bft-list.js'
import { portalHref } from './url.js'

/** Что строке сессии нужно знать о заявке: всё уже есть в BftCard. */
export interface SessionStageInfo {
  stage: BftStage
  stageLabel: string
  /** Колонка доски «Запросы» в трекере, если известна. */
  status?: string
  taskId: number
  updatedAt: string
}

type StageMap = ReadonlyMap<string, SessionStageInfo>

/** Точка стадии в пилюле — только переменные --dsw-*, как в stage-tone соседнего плагина. */
const STAGE_TONE: Record<BftStage, string> = {
  dialog: 'var(--dsw-alias-label-caption)',
  demo: 'var(--dsw-alias-button-info-fill)',
  'fast-review': 'var(--dsw-alias-state-warn-primary)',
  'fast-approved': 'var(--dsw-alias-label-caption)',
  'deep-building': 'var(--dsw-alias-button-info-fill)',
  'deep-ready': 'var(--dsw-alias-state-success-primary)',
  'deep-failed': 'var(--dsw-alias-state-error-primary)',
}

// ——— Стор «сессия → заявка» (по образцу bftListeners в panels.tsx) ———

let snapshot: StageMap = new Map()
const listeners = new Set<() => void>()

function setStageMap(cards: readonly BftCard[]): void {
  const map = new Map<string, SessionStageInfo>()
  for (const card of cards) {
    if (!card.sessionId) continue
    map.set(card.sessionId, {
      stage: card.stage,
      stageLabel: card.stageLabel,
      ...(card.status ? { status: card.status } : {}),
      taskId: card.taskId,
      updatedAt: card.updatedAt,
    })
  }
  snapshot = map
  writeOrderStyle(map)
  for (const listener of listeners) listener()
}

/** Карта для подписки useSyncExternalStore: ссылка живёт до следующего опроса. */
export function stageMap(): StageMap {
  return snapshot
}

function subscribeStages(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// ——— Сортировка списка по воронке ———

/**
 * Заявки получают order от 10: заголовки групп и сессии без заявки остаются
 * на 0 (порядок ядра, DOM-порядок среди равных), ранги стадий — STAGE_SORT_RANK.
 */
const ORDER_BASE = 10
const ORDER_STYLE_PLUGIN = 'customer-form-session-order'

function orderCss(map: StageMap): string {
  // Родитель строк сессий (секция группы ядра) — flex-колонка, иначе `order` не
  // работает. Селектор без хэш-классов ядра: data-row-key — стабильный контракт
  // (ui-workspace 0.2.2-rc.1, пин Dockerfile); :has() ядро уже допускает в CSS
  // соседних разделов портала.
  const rows = Array.from(map, ([id, info]) =>
    `[data-row-key="session:${CSS.escape(id)}"]{order:${ORDER_BASE + STAGE_SORT_RANK[info.stage]}}`)
  return ['div:has(> [data-row-key^="session:"]){display:flex;flex-direction:column}', ...rows].join('')
}

function writeOrderStyle(map: StageMap): void {
  const style = document.head.querySelector<HTMLStyleElement>(`style[data-plugin="${ORDER_STYLE_PLUGIN}"]`)
  // Пустая карта (ничего не известно или опрос остановлен) — правил не нужно;
  // существующий элемент снимаем, чтобы не оставлять пустой <style>.
  if (map.size === 0) {
    style?.remove()
    return
  }
  const element = style ?? document.head.appendChild(document.createElement('style'))
  element.setAttribute('data-plugin', ORDER_STYLE_PLUGIN)
  element.textContent = orderCss(map)
}

// ——— Опрос списка заявок (как «Требования» в request-sidebar.tsx) ———

const POLL_MS = 30_000

/**
 * Держать карту стадий свежей, пока возвращённая функция не остановит опрос.
 * Сбой сети или узла — тихо: без карты пилюль и сортировки просто нет, следующая
 * итерация через 30 с.
 */
export function startSessionStagePolling(): () => void {
  const controller = new AbortController()
  let timer: number
  let stopped = false
  const tick = async (): Promise<void> => {
    try {
      const res = await fetch(portalHref('api/customer-form.bftList'), { cache: 'no-store', signal: controller.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json() as { ok: boolean; items?: BftCard[] }
      if (data.ok && Array.isArray(data.items)) setStageMap(data.items)
    } catch {
      // Прерванный запрос после остановки сюда уже не попадает (stopped), прочее — ретрай.
    } finally {
      if (!stopped) timer = window.setTimeout(() => { void tick() }, POLL_MS)
    }
  }
  void tick()
  return () => {
    stopped = true
    controller.abort()
    clearTimeout(timer)
    setStageMap([]) // пустая карта снимает и правила порядка (writeOrderStyle)
  }
}

// ——— Компоненты слотов строки сессии ———

/** Пилюля микростатуса для `sidebar.session.row.trailing`; чужой сессии — null. */
export function SessionStagePill({ sessionId }: { sessionId?: string }): ReactElement | null {
  const map = useSyncExternalStore(subscribeStages, stageMap)
  const info = sessionId === undefined ? undefined : map.get(sessionId)
  if (info === undefined) return null
  return (
    <span
      data-session-stage={info.stage}
      title={info.stageLabel}
      style={{
        flex: 'none', display: 'inline-flex', alignItems: 'center', gap: 4,
        fontSize: 10, lineHeight: 1, padding: '2px 6px', borderRadius: 999,
        color: 'var(--dsw-alias-label-tertiary)', background: 'var(--dsw-alias-interactive-bg-hover)',
      }}
    >
      <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: '50%', background: STAGE_TONE[info.stage] }} />
      {STAGE_SHORT[info.stage]}
    </span>
  )
}

/** Полная строка статуса для `sidebar.session.row.hover` (карточка при наведении). */
export function SessionStageHover({ sessionId }: { sessionId?: string }): ReactElement | null {
  const map = useSyncExternalStore(subscribeStages, stageMap)
  const info = sessionId === undefined ? undefined : map.get(sessionId)
  if (info === undefined) return null
  const parts = [`Воронка: ${info.stageLabel}`]
  if (info.status !== undefined) parts.push(`трекер: ${info.status}`)
  parts.push(`#${info.taskId}`)
  parts.push(`обновлено ${new Date(info.updatedAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}`)
  return (
    <div data-session-stage-hover={info.stage} style={{ color: '#cfd3d6', fontSize: 12, lineHeight: '16px' }}>
      {parts.join(' · ')}
    </div>
  )
}
