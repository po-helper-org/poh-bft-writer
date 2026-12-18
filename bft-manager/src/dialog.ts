/**
 * Обычный диалог DeepSeek по заявке — куда уходит вкладка «БФТ», пока полная БФТ не сгенерирована.
 *
 * Адрес решает model.dialogTarget: сессия заявки или новая. Здесь — только гарантия, что сессия
 * заявки откроется: заявки из воронки инициатив (ADR-0033) приходят сессией src-…, которой в DSH
 * не было, — заводим её под тем же идентификатором, и портал узнаёт заявку по этому id.
 */
import { dialogTarget } from './model.js'

type Store<T> = { getSnapshot(): T; subscribe(listener: () => void): () => void }
export interface ChatSessions {
  /** Каталог сессий: оболочка догружает его на старте (phase: pending → ready). */
  list: Store<{ phase: 'pending' | 'ready'; byId: Record<string, unknown> }>
  /**
   * Создать сессию хоста (ClientSessions.create): под незанятым идентификатором заводит новую с тем же id,
   * занятый — может подменить; отказ — бросает SessionCreateError. Возвращает id созданной сессии.
   */
  create(opts?: { sessionId?: string }): Promise<string>
}
export type GetChatSessions = () => ChatSessions

/** Каталог сессий оболочка догружает на старте: ждём готовности, но не дольше трёх секунд. */
const CATALOG_WAIT_MS = 3_000
async function catalogOf(sessions: ChatSessions): Promise<Record<string, unknown>> {
  let done = () => {}
  const ready = new Promise<void>((resolve) => { done = resolve })
  const check = () => { if (sessions.list.getSnapshot().phase === 'ready') done() }
  const unsubscribe = sessions.list.subscribe(check)
  const timer = setTimeout(done, CATALOG_WAIT_MS)
  check()
  await ready
  clearTimeout(timer)
  unsubscribe()
  return sessions.list.getSnapshot().byId
}

/** Адрес диалога, готовый к переходу; DSH не смог завести сессию заявки — ошибка, с доски не уходим. */
export async function dialogHref(getSessions: GetChatSessions, sessionId: string | undefined): Promise<string> {
  const target = dialogTarget(sessionId)
  if (target.kind === 'new') return target.href
  const sessions = getSessions()
  if (!(await catalogOf(sessions))[target.sessionId]) {
    let created: string
    try { created = await sessions.create({ sessionId: target.sessionId }) }
    catch (e) { throw new Error(`DSH не смог завести чат заявки: ${e instanceof Error ? e.message : String(e)}`) }
    if (created !== target.sessionId) throw new Error('DSH завёл чат под другим идентификатором')
  }
  return target.href
}
