/**
 * Теневой режим жизненного цикла (ADR-0022, шаг 1): события заявки — из её файлов.
 *
 * Один путь и для истории старых заявок, и для живых изменений: портал периодически
 * снимает «снимок» заявки (трекер, сценарий, первичные, полный БФТ, форма, правки) и
 * переводит его в события с ПОСТОЯННЫМИ eventId — цикл повтор отбрасывает, так что
 * отправлять можно сколько угодно раз. Ловит всё, что меняет файлы: инструменты
 * чата, маршруты портала, MCP внешних агентов, правки ИИ-агента.
 *
 * Чего в файлах нет — нет и здесь: ходы чата и время, когда сценарий был предложен
 * (у согласованного сценария его заменяет согласование). Это события шагов 2–3.
 */
import type { LifecycleEvent } from './lifecycle.js'

export interface RequestSnapshot {
  taskId: number
  title: string
  /** ISO-время создания задачи в трекере. */
  created: string
  /** Колонка доски «Запросы» (в события не идёт: её сверяет с циклом trackerObservedEvent, шаг 4). */
  status?: string
  /** Сценарий приёмки: ревизия, согласован ли. */
  demo?: { rev: number; approvedAt?: string }
  /** Первичные требования: хэш версии, когда записаны (mtime), согласование. */
  fast?: { rev: string; builtAt: string; approvedAt?: string }
  /** Полный БФТ: состояние последней сборки. */
  deep?: { stage: 'building' | 'ready' | 'failed'; startedAt: string; finishedAt?: string; error?: string }
  form?: {
    id: string
    createdAt: string
    publishedAt?: string
    revokedAt?: string
    total: number
    /** Ответы: время отправки, «не знаю», подпись и адресат вопроса (раздел «Для: …»). */
    answers: Array<{ at: string; status: 'answer' | 'unknown'; author?: string; addressee?: string }>
  }
  revisions?: Array<{ id: string; kind: string; at: string; stage: string; finishedAt?: string; edits?: number; error?: string }>
  /** Страница Confluence заявки (отправка портала или запись агента через MCP): когда опубликована. */
  confluence?: { publishedAt: string; url: string }
  /** «Отгрузить в прод → JIRA»: когда отгружено, ссылка на эпик (первая из заведённых). */
  ship?: { shippedAt: string; url?: string; project?: string }
  /** Время снимка — для событий без своего времени (перенос в трекере). */
  now: string
  /** Пауза после ответа формы до пересборки полного БФТ — её отсчитывает цикл (шаг 2). */
  rebuildAfterMs?: number
  /** Ответы формы вносит ИИ-агент точечными правками (ADR-0027, дополнение): пересборки нет. */
  formApplyBy?: 'agent'
}

const system = { kind: 'system' as const }
const customer = { kind: 'customer' as const }
const po = { kind: 'po' as const }

/** Время — в UTC ISO: трекер отдаёт со смещением (+03:00), файлы — в UTC; сравниваем строки. */
export function isoUtc(at: string | undefined): string {
  const t = at ? Date.parse(at) : NaN
  return Number.isNaN(t) ? '' : new Date(t).toISOString()
}

/**
 * Колонка трекера, как её видит портал (шаг 4) — только если цикл знает другую. Время —
 * момент чтения трекера: снимок, сделанный до переноса циклом, цикл отбросит как устаревший.
 */
export function trackerObservedEvent(status: string, observedAt: string, cycleColumn: string | undefined): LifecycleEvent | undefined {
  if (!status || status === cycleColumn) return undefined
  return { eventId: `tracker:seen:${status}:${observedAt}`, at: observedAt, actor: po, kind: 'trackerObserved', summary: `В трекере: «${status}»`, data: { to: status } }
}

/** Сводка одной отправки формы для цикла: кто подписался, чьи вопросы, сколько ответов (без текстов). */
export function submissionOf(formId: string, answers: ReadonlyArray<{ status: 'answer' | 'unknown'; author?: string; addressee?: string }>) {
  const author = answers.find((a) => a.author?.trim())?.author?.trim()
  return {
    formId, ...(author ? { author } : {}),
    addressees: [...new Set(answers.map((a) => a.addressee).filter((a): a is string => !!a))],
    saved: answers.length, unknown: answers.filter((a) => a.status === 'unknown').length,
  }
}

/** Публикация БФТ для цикла: одно событие на отправку — по времени, записанному в файл заявки. */
export const publishedEventId = (target: 'confluence' | 'jira', at: string): string => `published:${target}:${isoUtc(at) || at}`

export function historyEvents(s: RequestSnapshot): LifecycleEvent[] {
  const out: LifecycleEvent[] = []
  const push = (e: LifecycleEvent) => { const at = isoUtc(e.at); if (at) out.push({ ...e, at }) }

  if (s.demo) {
    // Время предложения сценария в файлах не хранится: согласованный — только согласованием.
    if (s.demo.approvedAt) push({ eventId: 'scenario:approved', at: s.demo.approvedAt, actor: customer, kind: 'scenarioApproved' })
    else push({ eventId: `scenario:proposed:${s.demo.rev}`, at: s.now, actor: system, kind: 'scenarioProposed', summary: `Предложен сценарий приёмки (версия ${s.demo.rev})` })
  }
  if (s.fast) {
    push({ eventId: `brief:built:${s.fast.rev}`, at: s.fast.builtAt, actor: system, kind: 'briefBuilt', data: { artifact: { path: 'fast.md', rev: s.fast.rev } } })
    if (s.fast.approvedAt) push({ eventId: `brief:approved:${s.fast.rev}`, at: s.fast.approvedAt, actor: customer, kind: 'briefApproved' })
  }
  if (s.deep) {
    const run = s.deep.startedAt
    push({ eventId: `deep:started:${run}`, at: run, actor: system, kind: 'deepStarted' })
    // Правки ИИ-агента переписывают finishedAt: готов документ был не позже первой правки после сборки.
    const firstRevision = (s.revisions ?? []).map((r) => isoUtc(r.at)).filter((at) => at && at >= isoUtc(run)).sort()[0]
    const readyAt = [isoUtc(s.deep.finishedAt ?? run), firstRevision].filter(Boolean).sort()[0]!
    if (s.deep.stage === 'ready') push({ eventId: `deep:ready:${run}`, at: readyAt, actor: system, kind: 'deepReady', data: { artifact: { path: 'deep.md', rev: run } } })
    if (s.deep.stage === 'failed') push({ eventId: `deep:failed:${run}`, at: s.deep.finishedAt ?? run, actor: system, kind: 'deepFailed', data: { startedAt: run, ...(s.deep.error ? { error: s.deep.error.slice(0, 500) } : {}) }, ...(s.deep.error ? { summary: `Полный БФТ не собран: ${s.deep.error.slice(0, 160)}` } : {}) })
  }
  if (s.form?.publishedAt) {
    const f = s.form
    push({ eventId: `form:published:${f.id}`, at: f.publishedAt!, actor: po, kind: 'formPublished', data: { artifact: { path: `bft-forms/${f.id}.json` }, questions: { total: f.total, answered: 0 } } })
    // Одна отправка формы — одно событие: ответы с одним временем сохранены одной отправкой.
    const submits = [...new Set(f.answers.map((a) => a.at))].sort()
    for (const at of submits) {
      const upTo = f.answers.filter((a) => a.at <= at)
      const answered = upTo.filter((a) => a.status === 'answer').length
      const unknown = upTo.filter((a) => a.status === 'unknown').length
      // Готовый полный БФТ, начатый после отправки, её уже учёл: событие, впервые дошедшее до цикла
      // позже (форма переиздана под новым ключом, отправка до входящих событий), пересборку не ставит.
      const coveredBy = s.deep?.stage === 'ready' && isoUtc(s.deep.startedAt) > at ? isoUtc(s.deep.startedAt) : undefined
      const sub = { ...submissionOf(f.id, f.answers.filter((a) => a.at === at)), ...(coveredBy ? { coveredBy } : {}) }
      const from = sub.author ?? 'без подписи'
      push({
        eventId: `form:answers:${f.id}:${at}`, at, actor: { kind: 'customer', ...(sub.author ? { name: sub.author } : {}) }, kind: 'formAnswered',
        summary: `Форма заполнена (${from}): +${sub.saved}, всего отвечено ${answered} из ${f.total}`,
        data: { questions: { total: f.total, answered, unknown }, submission: sub, ...(s.rebuildAfterMs !== undefined && !coveredBy ? { rebuildAfterMs: s.rebuildAfterMs } : s.formApplyBy && !coveredBy ? { applyBy: s.formApplyBy } : {}) },
      })
    }
    if (f.revokedAt) push({ eventId: `form:revoked:${f.id}`, at: f.revokedAt, actor: po, kind: 'formRevoked' })
  }
  for (const r of s.revisions ?? []) {
    if (r.stage !== 'ready' && r.stage !== 'failed') continue
    const what = r.kind === 'undo' ? 'Откат правки' : r.kind === 'review' ? 'Полное ревью' : 'Правки ИИ-агента'
    push({
      eventId: `revise:${r.id}:${r.stage}`, at: r.finishedAt ?? r.at, actor: po,
      kind: r.stage === 'ready' ? 'reviseApplied' : 'note',
      summary: r.stage === 'ready' ? `${what}: внесено ${r.edits ?? 0}` : `${what} не внесены${r.error ? `: ${r.error.slice(0, 120)}` : ''}`,
    })
  }
  // Публикации — и старые (до правила «публикация → «Оценка»»), и записанные агентом через MCP:
  // цикл сверяет их с колонкой сам (автопроверка, bft-flow). eventId — время из файла, то же
  // шлёт итог отправки (publishedEventId): событие одно, сколько бы раз ни пришло.
  if (s.confluence?.publishedAt) push({ eventId: publishedEventId('confluence', s.confluence.publishedAt), at: s.confluence.publishedAt, actor: system, kind: 'published', data: { target: 'confluence', url: s.confluence.url } })
  if (s.ship?.shippedAt) push({ eventId: publishedEventId('jira', s.ship.shippedAt), at: s.ship.shippedAt, actor: system, kind: 'published', data: { target: 'jira', url: s.ship.url ?? '', ...(s.ship.project ? { project: s.ship.project } : {}) } })
  // Цикл применяет события по порядку прихода — отправляем в порядке времени.
  return out.sort((a, b) => a.at.localeCompare(b.at))
}
