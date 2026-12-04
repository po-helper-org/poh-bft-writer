/**
 * Одно и то же замечание со страницы (ref — метка комментария) не должно уходить
 * ИИ-агенту по кругу. Страница возвращает неудавшееся замечание в «к отправке», и
 * другая вкладка или перезагруженная страница отправляла его снова — правка падала
 * на той же проверке, и так каждые полминуты.
 *
 * Сервер сверяет замечание с журналом правок:
 * - уже в очереди или в работе — новую правку не заводим, отвечаем её id;
 * - уже внесено — тоже не заводим (второй раз не вносим);
 * - не вышло `REMARK_FAIL_LIMIT` раз — отказ с причиной: переформулировать или поправить руками.
 * Замечание без ref (текст из поля колонки) — всегда новая правка.
 */
import type { Remark, Revision } from './bft-revise.js'

export const REMARK_FAIL_LIMIT = 3

export interface RemarkScreen {
  /** Новые — завести правки. */
  fresh: Remark[]
  /** Уже в очереди, в работе или внесены — id этих правок. */
  known: string[]
  /** Не вышло `limit` раз — повторять бессмысленно; с последней ошибкой. */
  exhausted: { remark: Remark; failures: number; error: string }[]
}

/** running — агент правок сейчас работает над заявкой (иначе «writing» — обрыв рестартом, не в работе). */
export function screenRemarks(list: readonly Revision[], remarks: readonly Remark[], running: boolean, limit = REMARK_FAIL_LIMIT): RemarkScreen {
  const out: RemarkScreen = { fresh: [], known: [], exhausted: [] }
  for (const remark of remarks) {
    if (!remark.ref) { out.fresh.push(remark); continue }
    const same = list.filter((r) => r.kind === 'revise' && r.remarks.some((m) => m.ref === remark.ref))
    const live = same.find((r) => r.stage === 'queued' || r.stage === 'ready' || (running && (r.stage === 'writing' || r.stage === 'checking')))
    if (live) { out.known.push(live.id); continue }
    const failed = same.filter((r) => r.stage === 'failed')
    if (failed.length >= limit) {
      out.exhausted.push({ remark, failures: failed.length, error: (failed[failed.length - 1]!.error ?? '').split('\n').slice(0, 2).join(' ').slice(0, 300) })
      continue
    }
    out.fresh.push(remark)
  }
  return out
}

/** Отказ для страницы: почему замечание больше не отправляем и что делать. */
export function exhaustedMessage(items: RemarkScreen['exhausted']): string {
  const first = items[0]!
  return `ИИ-агент ${first.failures} раза не смог внести это замечание${first.error ? ` (${first.error})` : ''}. `
    + 'Повторять бессмысленно: переформулируйте замечание (например, что сделать со ссылками на этот пункт) или поправьте текст вручную.'
}
