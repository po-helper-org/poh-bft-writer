/**
 * Архивный чат по ссылке `?session=<id>` (Инбокс PO, ADR-0020).
 *
 * Ядро dsh не открывает архивные сессии: ui-workspace сбрасывает выбранную
 * архивную сессию (clearArchivedCurrent), а правая панель живёт только у
 * выбранной сессии. Поэтому портал сам решает ДО openSession: сессия в архиве —
 * показываем экран «Разархивировать» (client/archived.tsx) вместо чата.
 * Здесь — чистая логика без браузера, чтобы её можно было проверить тестом.
 */

/** Допустимый вид id сессии в ссылке (тот же фильтр, что и раньше в client/index.ts). */
export const SESSION_ID_RE = /^[\w-]{6,80}$/

/** id сессии из строки поиска адреса (`?session=…`) или undefined, если его нет или он подозрителен. */
export function linkedSessionOf(search: string): string | undefined {
  const value = new URLSearchParams(search).get('session')
  return value && SESSION_ID_RE.test(value) ? value : undefined
}

/** Что известно клиенту о списке workspace ядра (подмножество WorkspaceSnapshot). */
export interface WorkspaceListLike {
  readonly phase: string
  readonly archivedSessionIds: readonly string[]
}

/**
 * Решение при открытии ссылки на чат:
 *  - `wait`    — список workspace ядра ещё не пришёл, архивность неизвестна;
 *  - `archived`— сессия в архиве: показать экран «Разархивировать»;
 *  - `open`    — обычный чат.
 */
export type LinkedChatPlan = 'wait' | 'archived' | 'open'

export function planLinkedChat(list: WorkspaceListLike, sessionId: string): LinkedChatPlan {
  if (list.phase !== 'ready') return 'wait'
  return list.archivedSessionIds.includes(sessionId) ? 'archived' : 'open'
}

/** Тексты экрана архивного чата. */
export const ARCHIVED_TEXT = {
  title: 'Этот чат в архиве',
  note: 'Чат нельзя просматривать, пока он в архиве. Верните его из архива — откроется обычный чат.',
  restore: 'Разархивировать',
  restoring: 'Возвращаю из архива…',
  failed: 'Не получилось вернуть чат из архива',
  sidebar: 'Информация о заявке',
  sidebarClose: 'Закрыть панель',
  back: '← К списку документов',
} as const
