/**
 * Проверка дубля при первичном приёме запроса (ADR-0035): до сценария приёмки
 * новый запрос сверяется с уже заведёнными на портале, заказчику показывается
 * до пяти похожих (Preview — страница документа заявки), а при согласии новый
 * запрос отменяется как дубль со ссылкой на оригинал.
 *
 * Схожесть — по тем же основам слов, что у фильтра Кортекса (stems.ts): внешних
 * сервисов и ключей не нужно, результат воспроизводим и проверяется тестами.
 * Здесь — чистая часть (оценка, текст для чата, комментарии); чтение заявок и
 * трекер — через deps, их подставляет tool.ts.
 */
import { contentTerms, hasTerm, words } from './stems.js'

/** Сколько похожих показываем заказчику. */
export const TOP_LIMIT = 5
/** Ниже — не похоже, в список не попадает. */
export const MIN_SCORE = 0.25
/** От этого значения запрос «возможно уже решает задачу» — подсветка и предложение дополнить. */
export const STRONG_SCORE = 0.5
/** Общих содержательных терминов — не меньше (иначе совпал один общий термин вроде «отчёт»). */
export const MIN_SHARED = 3

/** Колонки доски «Запросы», заявки из которых не предлагаем: отменены или уже ушли в работу как дубль. */
export const CLOSED_COLUMNS: readonly string[] = ['Отменено', 'Отменен', 'Закрыта']
/** Из каких колонок новый запрос отменяется как дубль (дальше решает PO). */
export const CANCELLABLE_FROM: readonly string[] = ['Создан', 'Ожидает PO', 'Проработка БФТ']
export const COLUMN_CANCELLED = 'Отменено'

/** Что известно о запросе для сверки. */
export interface DupQuery { title?: string; summary?: string; asis?: string; gap?: string; tobe?: string; extra?: string[] }

/** Существующий запрос портала. */
export interface DupCandidate {
  sessionId: string
  taskId: number
  title: string
  status?: string | undefined
  /** Текст постановки: сводка, ASIS/GAP/TOBE, суть из первичных требований. */
  text: string
  /** Это запрос того же заказчика-сессии (сам себя не предлагаем). */
  same?: boolean
}

export interface SimilarRequest {
  sessionId: string
  taskId: number
  title: string
  status?: string | undefined
  /** 0…1: среднее долей общих терминов в запросе и в кандидате. */
  score: number
  /** Общие термины (основы слов) — чем объяснить схожесть. */
  shared: string[]
  /** Возможно, уже решает запрос: score ≥ STRONG_SCORE. */
  solves: boolean
}

const queryTexts = (q: DupQuery): string[] => [q.title, q.title, q.summary, q.asis, q.gap, q.tobe, ...(q.extra ?? [])].filter((s): s is string => !!s?.trim())

/** Схожесть двух текстов: (доля терминов запроса в кандидате + доля терминов кандидата в запросе) / 2. */
export function similarity(query: string[], candidate: string[]): { score: number; shared: string[] } {
  const q = contentTerms(query)
  const c = contentTerms(candidate)
  if (!q.length || !c.length) return { score: 0, shared: [] }
  const qWords = words(query.join(' '))
  const cWords = words(candidate.join(' '))
  const shared = q.filter((t) => hasTerm(cWords, t))
  const back = c.filter((t) => hasTerm(qWords, t))
  const score = (shared.length / q.length + back.length / c.length) / 2
  return { score, shared: shared.map((t) => t.key) }
}

/** До TOP_LIMIT самых похожих запросов, по убыванию схожести; свой запрос и закрытые не берём. */
export function rankSimilar(query: DupQuery, candidates: readonly DupCandidate[], limit = TOP_LIMIT): SimilarRequest[] {
  const texts = queryTexts(query)
  const out: SimilarRequest[] = []
  for (const c of candidates) {
    if (c.same || (c.status && CLOSED_COLUMNS.includes(c.status))) continue
    const { score, shared } = similarity(texts, [c.title, c.title, c.text])
    if (score < MIN_SCORE || shared.length < MIN_SHARED) continue
    out.push({ sessionId: c.sessionId, taskId: c.taskId, title: c.title, status: c.status, score, shared, solves: score >= STRONG_SCORE })
  }
  return out.sort((a, b) => b.score - a.score || b.taskId - a.taskId).slice(0, limit)
}

export interface DupLinks {
  /** Страница документа заявки — Preview для ознакомления и место, где добавляют пожелания. */
  preview(sessionId: string): string
}

/** Ответ инструмента find_similar_requests: список для заказчика и что делать модели дальше. */
export function similarText(found: readonly SimilarRequest[], links: DupLinks): string {
  if (!found.length) return 'Похожих запросов на портале нет — продолжай обычный приём.'
  const lines = found.map((s, i) => `${i + 1}. ${s.solves ? '⭐ ' : ''}#${s.taskId} «${s.title}»${s.status ? ` (${s.status})` : ''} — схожесть ${Math.round(s.score * 100)}%${s.solves ? ', возможно, уже решает ваш запрос' : ''}\n   Ознакомиться (Preview): ${links.preview(s.sessionId)}`)
  const strong = found.some((s) => s.solves)
  return [
    `Нашлись похожие запросы (${found.length}, до ${TOP_LIMIT} показываем):`, ...lines, '',
    'Что делать: покажи список заказчику как есть (номер, название, схожесть, ссылка Preview) — пусть ознакомится.',
    strong
      ? 'Подсвеченные ⭐ возможно уже решают его задачу: предложи не создавать новый запрос, а провести ревью требований существующего и добавить свои пожелания к БФТ.'
      : 'Явного совпадения нет: спроси, не решает ли что-то из списка его задачу.',
    'Спроси формой ask_user_question: «Дополнить существующий запрос #N» (по одному варианту на каждый ⭐-запрос, иначе — на каждый из списка) или «Нет, мой запрос другой — продолжаем».',
    'Согласился — вызови merge_into_existing (request_number — номер выбранного, wishes — его пожелания и отличия его слов, дословно). «Мой другой» — продолжай приём как обычно, не возвращайся к проверке.',
  ].join('\n')
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!))

/** Комментарий в новый запрос: отменён как дубль, со ссылкой на оригинал. */
export const duplicateComment = (original: { taskId: number; title: string }, url: string): string =>
  `<p><strong>🔁 Дубль запроса #${original.taskId}</strong> «${esc(original.title)}» — заказчик согласился дополнить существующий запрос, этот отменён.</p>${url ? `<p>Оригинал: <a href="${esc(url)}">${esc(url)}</a></p>` : ''}`

/** Комментарий в оригинал: пожелания из отменённого дубля — PO видит, что и откуда пришло. */
export const wishesComment = (dup: { taskId?: number }, wishes: string, who: string): string =>
  `<p><strong>🧭 Пожелания к БФТ из дубля${dup.taskId ? ` #${dup.taskId}` : ''}</strong>${who ? ` — ${esc(who)}` : ''}</p>${wishes.trim() ? `<p>${esc(wishes.trim()).replace(/\n+/g, '<br>')}</p>` : '<p>Заказчик просит учесть его запрос при ревью требований.</p>'}`

/** Маркер отменённого дубля: файл в папке заявки, по нему список запросов не предлагает её повторно и показывает оригинал. */
export interface DuplicateMark { of: number; ofSession: string; at: string; wishes?: string }
export const DUPLICATE_FILE = 'duplicate-of.json'

export interface MergeDeps {
  /** Перенос карточки в колонку доски «Запросы». */
  move(taskId: number, to: string, allowedFrom: readonly string[]): Promise<{ moved: boolean; column: string }>
  comment(taskId: number, html: string): Promise<void>
  mark(taskId: number, mark: DuplicateMark): Promise<void>
}

export interface MergeResult { cancelled: boolean; column?: string; note: string }

/**
 * Отмена нового запроса как дубля: маркер → комментарий-ссылка → колонка «Отменено» (цикл
 * заявки сам видит перенос и переходит в «Заявка отменена»), пожелания — комментарием в оригинал.
 * Нового запроса ещё нет (null) — отменять нечего, пожелания всё равно доходят до оригинала.
 * Сбой одного шага не отменяет остальных: каждый пишется в note.
 */
export async function mergeIntoExisting(
  deps: MergeDeps,
  args: { dup: { taskId: number; sessionId: string } | null; original: { taskId: number; sessionId: string; title: string }; originalUrl: string; wishes: string; who: string },
): Promise<MergeResult> {
  const notes: string[] = []
  const attempt = async (what: string, fn: () => Promise<void>) => { try { await fn() } catch (e) { notes.push(`${what}: ${(e as Error).message}`) } }
  const { dup, original } = args
  await attempt('пожелания не ушли в оригинал', () => deps.comment(original.taskId, wishesComment({ ...(dup ? { taskId: dup.taskId } : {}) }, args.wishes, args.who)))
  if (!dup) return { cancelled: false, note: notes.join('; ') }
  await attempt('маркер дубля не записан', () => deps.mark(dup.taskId, { of: original.taskId, ofSession: original.sessionId, at: new Date().toISOString(), ...(args.wishes.trim() ? { wishes: args.wishes.trim() } : {}) }))
  await attempt('комментарий в дубль не добавлен', () => deps.comment(dup.taskId, duplicateComment(original, args.originalUrl)))
  let column: string | undefined
  let cancelled = false
  await attempt('карточка не перенесена в «Отменено»', async () => {
    const moved = await deps.move(dup.taskId, COLUMN_CANCELLED, CANCELLABLE_FROM)
    column = moved.column
    cancelled = moved.moved || moved.column === COLUMN_CANCELLED
    if (!cancelled) notes.push(`PO уже перенёс карточку в «${moved.column}» — не трогаем`)
  })
  return { cancelled, ...(column ? { column } : {}), note: notes.join('; ') }
}
