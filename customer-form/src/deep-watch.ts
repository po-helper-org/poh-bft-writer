/**
 * Сборка полного БФТ не должна висеть «собирается» вечно.
 *
 * - `requestDeep` — куда отдать сборку: в цикл заявки (Temporal), только если цикл
 *   принял событие; цикл закрыт (заявку уже перенесли «В работу», отменили) или
 *   Temporal недоступен — собираем в портале. Раньше закрытый цикл считался
 *   «доставлено», и deep.json оставался «building» без сборки.
 * - `failStaleDeep` — сторож: «building» дольше `DEEP_STALE_MS`, а сборка в этом
 *   процессе не идёт — помечаем «failed» с понятной причиной; на странице
 *   документа появляется «Собрать заново».
 */
import { readDeepState, saveDeepState, type DeepFiles, type DeepState } from './bft-deep.js'
import type { LifecycleDelivery } from './lifecycle.js'

/**
 * Сколько сборка может идти, прежде чем считать её зависшей: генерация ограничена
 * 15 мин (buildDeep), плюс разведка по источникам, страница ревью и повтор Temporal
 * после рестарта портала (пульс 2 мин + пауза 1 мин).
 */
export const DEEP_STALE_MS = 30 * 60_000

export const staleDeepError = (minutes: number) =>
  `Сборка не завершилась за ${minutes} мин и, похоже, зависла (процесс сборки не идёт). Нажмите «Собрать заново».`

/** «building» дольше порога и сборка не идёт — зависла. Непонятное время начала — не трогаем. */
export function isStaleDeep(state: Pick<DeepState, 'stage' | 'startedAt'> | undefined, now: number, running: boolean, staleMs = DEEP_STALE_MS): boolean {
  if (!state || state.stage !== 'building' || running) return false
  const started = Date.parse(state.startedAt)
  return Number.isFinite(started) && now - started > staleMs
}

/** Зависшую сборку — в «failed» (состояние на диске). Возвращает актуальное состояние. */
export async function failStaleDeep(files: DeepFiles, running: boolean, now = Date.now(), staleMs = DEEP_STALE_MS): Promise<DeepState | undefined> {
  const state = await readDeepState(files)
  if (!isStaleDeep(state, now, running, staleMs)) return state
  const failed: DeepState = { stage: 'failed', startedAt: state!.startedAt, finishedAt: new Date(now).toISOString(), error: staleDeepError(Math.round(staleMs / 60_000)) }
  await saveDeepState(files, failed)
  return failed
}

export interface DeepRequestDeps {
  /** Цикл заявки подключён (TEMPORAL_ADDRESS задан). */
  lifecycleEnabled: boolean
  /** Отправить «deepRequested» в цикл заявки. */
  deliver(): Promise<LifecycleDelivery>
  /** Собрать в этом процессе. */
  buildHere(): Promise<unknown>
  log(message: string): void
}

/**
 * Попросить сборку: цикл принял — собирает он ('lifecycle', сразу); иначе собирает
 * портал ('portal', после конца сборки).
 */
export async function requestDeep(slug: string, deps: DeepRequestDeps): Promise<'lifecycle' | 'portal'> {
  const delivery: LifecycleDelivery | 'off' = deps.lifecycleEnabled ? await deps.deliver() : 'off'
  if (delivery === 'delivered') return 'lifecycle'
  const why = delivery === 'closed' ? 'цикл заявки закрыт' : delivery === 'failed' ? 'цикл заявки недоступен' : 'цикла заявки нет'
  deps.log(`[customer-form] bft-deep ${slug}: ${why} — собираю в портале`)
  await deps.buildHere()
  return 'portal'
}
