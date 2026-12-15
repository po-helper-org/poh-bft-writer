/**
 * BftLifecycle — один долгий workflow на заявку (ADR-0022).
 *
 * Цикл принимает события (signal `event`), считает стадию чистой `reduce` и отдаёт
 * статус и хронику (queries).
 * - Шаг 2: паузу до пересборки по ответам формы отсчитывает цикл (таймер Temporal).
 * - Шаг 3: полный БФТ собирает цикл — дочерний `DeepBuild` (активность портала
 *   `buildDeep` с пульсом: рестарт портала посреди сборки → повтор). Одна сборка за раз;
 *   ответы, пришедшие во время сборки, — ещё одна после неё.
 * Бриф собирается в ходе чата, правки ИИ-агента — своей очередью портала: цикл их
 * только записывает. Длинная история закрывается continueAsNew с переносом состояния.
 */
import {
  allHandlersFinished, condition, continueAsNew, defineQuery, defineSignal, executeChild, patched,
  proxyActivities, setHandler, upsertSearchAttributes, workflowInfo,
} from '@temporalio/workflow'
import {
  AUTO_COLUMNS, COLUMN_ESTIMATE, COLUMNS_BEFORE_ESTIMATE, PORTAL_TASK_QUEUE, columnFor, type BftEvent, type DeepBuildRequest, type DeepBuildResult, type InboxEntry, type LifecycleInput,
  type LifecycleState, type LifecycleStatus, type PortalActivities, type RebuildPending, type TimelineEntry,
} from './events.js'
import { initialState, isTerminal, reduce, statusOf } from './reduce.js'
import { BFT_ROUND, BFT_STAGE, BFT_TASK_ID, BFT_UPDATED_AT, BFT_WAITING_FOR } from './search-attributes.js'

export const eventSignal = defineSignal<[BftEvent]>('event')
export const statusQuery = defineQuery<LifecycleStatus>('status')
export const timelineQuery = defineQuery<TimelineEntry[], [string?]>('timeline')
/** Входящие события заявки (отправки формы) со статусом пересборки — сайдбар документа. */
export const inboxQuery = defineQuery<InboxEntry[]>('inbox')

/** Больше событий в одном прогоне — continueAsNew (история Temporal не раздувается). */
export const EVENTS_PER_RUN = 1000

// Шаг 2 (только для историй, начатых до шага 3): портал сам решал, собирать ли.
const portal = proxyActivities<PortalActivities>({
  taskQueue: PORTAL_TASK_QUEUE,
  startToCloseTimeout: '2 minutes',
  scheduleToCloseTimeout: '3 days',
  retry: { initialInterval: '30 seconds', backoffCoefficient: 2, maximumInterval: '10 minutes' },
})

// Сборка идёт до ~20 мин; пульс раз в 20 с — портал пропал (выкладка) → через 2 мин повтор.
const builder = proxyActivities<PortalActivities>({
  taskQueue: PORTAL_TASK_QUEUE,
  startToCloseTimeout: '45 minutes',
  heartbeatTimeout: '2 minutes',
  retry: { initialInterval: '1 minute', backoffCoefficient: 3, maximumAttempts: 3 },
})

// Перенос карточки в трекере (шаг 4): быстрый вызов, трекер может быть недоступен — повторяем сутки.
const tracker = proxyActivities<PortalActivities>({
  taskQueue: PORTAL_TASK_QUEUE,
  startToCloseTimeout: '1 minute',
  scheduleToCloseTimeout: '1 day',
  retry: { initialInterval: '30 seconds', backoffCoefficient: 2, maximumInterval: '10 minutes' },
})

const MOVE_REASON: Record<string, string> = {
  deep: 'собирается полный БФТ', deep_failed: 'полный БФТ не собран — ждём PO', agreement: 'полный БФТ на согласовании',
  rebuilding: 'пересборка по ответам', intake: 'диалог с заказчиком', scenario: 'сценарий приёмки на согласовании',
  brief: 'собираются первичные требования', brief_review: 'первичные требования на проверке',
}

/** Сборка полного БФТ — отдельный workflow: видна в Temporal UI сама по себе, со своими повторами. */
export async function DeepBuild(request: DeepBuildRequest): Promise<DeepBuildResult> {
  return builder.buildDeep(request)
}

const system = { kind: 'system' as const }

/** Патч «публикация → «Оценка»»: ставится там, где цикл применяет событие `published`. */
export const PUBLISH_PATCH = 'publish-to-estimate'
const PUBLISH_REASON: Record<string, string> = {
  confluence: 'БФТ опубликован в Confluence — проработка завершена',
  jira: 'БФТ отгружен в JIRA — проработка завершена',
}

/** Итог запроса пересборки — событием в собственную очередь (то же применение, что у сигналов). */
function rebuildEvent(pending: RebuildPending, result: { started: boolean; reason?: string; queued?: boolean; requested?: boolean } | { error: string }, summary?: string): BftEvent {
  const at = new Date().toISOString()
  summary ??= 'error' in result ? `Пересборка по ответам формы не запущена: ${result.error.slice(0, 160)}`
    : result.started ? 'Ответы формы — портал пересобирает полный БФТ'
    : `Пересборка по ответам не нужна${result.reason ? `: ${result.reason}` : ''}`
  return {
    eventId: `rebuild:${pending.lastSubmitAt}:${at}`, at, actor: system, kind: 'rebuildRequested', summary,
    data: {
      lastSubmitAt: pending.lastSubmitAt, started: !('error' in result) && result.started,
      ...('error' in result ? { error: result.error.slice(0, 500) } : result.reason ? { reason: result.reason.slice(0, 200) } : {}),
      ...(!('error' in result) && result.queued ? { queued: true } : {}),
      // Сборка запрошена (цикл ведёт её сам): стадию поставит её начало, отправки формы — «собирается».
      ...(!('error' in result) && result.requested ? { requested: true } : {}),
    },
  }
}

/** Итог сборки → события хроники; eventId те же, что шлёт сверка портала по файлам (повтор отбросится). */
function buildEvents(result: DeepBuildResult): BftEvent[] {
  const run = result.startedAt
  if (result.stage === 'skipped') return [{ eventId: `deep:skipped:${run}`, at: new Date().toISOString(), actor: system, kind: 'note', summary: `Полный БФТ не собирали: ${result.reason ?? 'не нужно'}`, data: { skipped: true, startedAt: run, ...(result.reason ? { reason: result.reason } : {}) } }]
  const started: BftEvent = { eventId: `deep:started:${run}`, at: run, actor: system, kind: 'deepStarted' }
  const at = result.finishedAt ?? new Date().toISOString()
  return result.stage === 'ready'
    ? [started, { eventId: `deep:ready:${run}`, at, actor: system, kind: 'deepReady', data: { artifact: { path: 'deep.md', rev: run } } }]
    : [started, { eventId: `deep:failed:${run}`, at, actor: system, kind: 'deepFailed', data: { startedAt: run, ...(result.error ? { error: result.error.slice(0, 500) } : {}) }, ...(result.error ? { summary: `Полный БФТ не собран: ${result.error.slice(0, 160)}` } : {}) }]
}

const causeOf = (e: unknown): string => {
  let cur = e as { cause?: unknown; message?: string } | undefined
  while (cur?.cause) cur = cur.cause as typeof cur
  return cur?.message ?? String(e)
}

export async function BftLifecycle(input: LifecycleInput): Promise<LifecycleStatus> {
  let state: LifecycleState = input.carry ?? initialState(input)
  // «В работу» ждёт полный БФТ (#98) — только в историях, записанных с этим правилом:
  // закрытый раньше цикл при повторе (запрос статуса) иначе расходится с историей.
  const rules = { handoffWaitsDeep: patched('handoff-waits-deep') }
  const queue: BftEvent[] = []
  /** Итоги дочерних сборок, ещё не применённые. */
  const finished: DeepBuildResult[] = []
  let inRun = 0
  /** Запрос пересборки у портала в пути (шаг 2): цикл тем временем принимает события. */
  let requesting = false
  setHandler(eventSignal, (event) => { queue.push(event) })
  setHandler(statusQuery, () => statusOf(state))
  setHandler(inboxQuery, () => state.inbox ?? [])
  setHandler(timelineQuery, (since) => (since ? state.timeline.filter((t) => t.at > since) : state.timeline))

  const publish = () => upsertSearchAttributes([
    { key: BFT_STAGE, value: state.stage },
    { key: BFT_TASK_ID, value: state.taskId },
    { key: BFT_ROUND, value: state.round },
    { key: BFT_WAITING_FOR, value: state.waitingFor },
    ...(Number.isNaN(Date.parse(state.updatedAt)) ? [] : [{ key: BFT_UPDATED_AT, value: new Date(state.updatedAt) }]),
  ])
  publish()

  /** Перенос карточки в пути; перенос, который не удался, — не повторяем, пока стадия та же. */
  let moving = false
  let failedMove: string | undefined
  /**
   * Трекер — проекция (шаг 4): цикл переносит карточку между AUTO_COLUMNS, когда стадия
   * требует другой колонки. Колонка, поставленная PO (не из AUTO_COLUMNS), — его решение.
   * Пока колонка циклу неизвестна (до первого trackerObserved — все истории до шага 4), молчит.
   */
  const project = () => {
    if (moving) return
    if (state.estimate) { toEstimate(state.estimate); return }
    const from = state.column
    if (moving || from === undefined || !AUTO_COLUMNS.includes(from)) return
    const to = columnFor(state.stage)
    if (!to || to === from || to === failedMove) return
    moving = true
    tracker.moveTicket({ taskId: state.taskId, to, from, reason: MOVE_REASON[state.stage] ?? state.stage }).then(
      (result) => {
        moving = false
        failedMove = undefined
        const at = new Date().toISOString()
        queue.push({
          eventId: `tracker:auto:${result.column}:${at}`, at, actor: system, kind: 'trackerObserved', data: { to: result.column },
          summary: result.moved ? `Цикл перенёс заявку в трекере: «${from}» → «${result.column}»` : `В трекере: «${result.column}»`,
        })
      },
      (e: unknown) => {
        moving = false
        failedMove = to
        const at = new Date().toISOString()
        queue.push({ eventId: `tracker:failed:${to}:${at}`, at, actor: system, kind: 'note', summary: `Не удалось перенести заявку в «${to}»: ${causeOf(e).slice(0, 160)}` })
      },
    )
  }

  /**
   * Публикация в Confluence / JIRA (отметка `estimate` — только из событий, применённых с
   * патчем PUBLISH_PATCH): карточка из колонок до «Оценки» — в «Оценку». Портал сверяет
   * колонку в трекере сам (allowedFrom): PO успел перенести дальше — не трогает.
   */
  const toEstimate = (estimate: NonNullable<LifecycleState['estimate']>) => {
    moving = true
    const from = state.column ?? ''
    tracker.moveTicket({ taskId: state.taskId, to: COLUMN_ESTIMATE, from, reason: PUBLISH_REASON[estimate.target] ?? 'БФТ опубликован — проработка завершена', allowedFrom: COLUMNS_BEFORE_ESTIMATE }).then(
      (result) => {
        moving = false
        // Сверено: перенёс или PO успел дальше. Вернёт назад — его решение (до новой публикации).
        state = { ...state, estimate: undefined, ...(state.published ? { published: { ...state.published, settled: true } } : {}) }
        const at = new Date().toISOString()
        queue.push({
          eventId: `tracker:estimate:${result.column}:${at}`, at, actor: system, kind: 'trackerObserved', data: { to: result.column },
          summary: result.moved ? `Цикл перенёс заявку в трекере: «${from || '—'}» → «${result.column}»` : `В трекере: «${result.column}»`,
        })
      },
      (e: unknown) => {
        moving = false
        // Не сверено: повторит автопроверка, когда карточку снова увидят в колонке до «Оценки».
        state = { ...state, estimate: undefined }
        const at = new Date().toISOString()
        queue.push({ eventId: `tracker:failed:${COLUMN_ESTIMATE}:${at}`, at, actor: system, kind: 'note', summary: `Не удалось перенести заявку в «${COLUMN_ESTIMATE}»: ${causeOf(e).slice(0, 160)}` })
      },
    )
  }

  const requestRebuild = (pending: RebuildPending) => {
    requesting = true
    portal.rebuildFromAnswers({ taskId: state.taskId, slug: state.slug, sessionId: state.sessionId, lastSubmitAt: pending.lastSubmitAt }).then(
      (result) => { requesting = false; queue.push(rebuildEvent(pending, result)) },
      (e: Error) => { requesting = false; queue.push(rebuildEvent(pending, { error: causeOf(e) })) },
    )
  }

  /** Запустить сборку (дочерний DeepBuild); идёт другая — поставить в очередь. */
  const build = (reason: string, startedAt?: string, lastSubmitAt?: string) => {
    if (state.build) {
      state = { ...state, build: { ...state.build, queued: { reason, ...(lastSubmitAt ? { lastSubmitAt } : {}) } } }
      return
    }
    const at = startedAt ?? new Date().toISOString()
    const n = (state.builds ?? 0) + 1
    state = { ...state, builds: n, build: { reason, startedAt: at } }
    const request: DeepBuildRequest = { taskId: state.taskId, slug: state.slug, sessionId: state.sessionId, startedAt: at, reason, ...(lastSubmitAt ? { lastSubmitAt } : {}) }
    executeChild(DeepBuild, { workflowId: `${workflowInfo().workflowId}-deep-${n}`, args: [request] }).then(
      (result) => { finished.push(result) },
      (e: unknown) => { finished.push({ stage: 'failed', startedAt: at, finishedAt: new Date().toISOString(), error: causeOf(e) }) },
    )
  }

  while (!isTerminal(state.stage)) {
    // Date.now() в workflow — время цикла (детерминировано), таймер condition переживает рестарты.
    const due = state.rebuild && !requesting ? Date.parse(state.rebuild.dueAt) - Date.now() : undefined
    const ready = () => queue.length > 0 || finished.length > 0
    if (due === undefined) await condition(ready)
    else if (due > 0) await condition(ready, due)
    if (state.rebuild && !requesting && !ready() && Date.now() >= Date.parse(state.rebuild.dueAt)) {
      const pending = state.rebuild
      if (patched('deep-build-child')) {
        // Шаг 3: собирает цикл; идёт сборка — ещё одна после неё (ответы она могла не учесть).
        const queued = !!state.build
        build('answers', undefined, pending.lastSubmitAt)
        // Стадию «пересборка» ставит начало сборки (deepStarted), не просьба: портал может и не собирать
        // (ответы уже учтены). До этой развилки просьба ставила стадию сразу — так и повторяем.
        const started = !patched('rebuild-stage-on-start')
        queue.push(rebuildEvent(pending, { started, queued, requested: true }, queued ? 'Ответы формы — пересборка после текущей сборки' : 'Ответы формы — цикл пересобирает полный БФТ'))
      } else requestRebuild(pending)
    }
    while (finished.length) {
      const result = finished.shift()!
      const queued = state.build?.queued
      state = { ...state, build: undefined }
      queue.push(...buildEvents(result))
      if (queued) build(queued.reason, undefined, queued.lastSubmitAt)
    }
    while (queue.length) {
      const event = queue.shift()!
      const before = state
      // Публикация → «Оценка» — с этим кодом; `published`, применённый без правила, так и повторяем.
      state = reduce(state, event, event.kind === 'published' ? { ...rules, publishToEstimate: patched(PUBLISH_PATCH) } : rules)
      if (state !== before) {
        inRun++
        // Просьба собрать (не повтор): идёт сборка — уже собираем, вторую не ставим.
        if (event.kind === 'deepRequested' && !before.build) build(String(event.data?.reason ?? 'retry'), typeof event.data?.startedAt === 'string' ? event.data.startedAt : undefined)
      }
      if (state.stage !== before.stage || state.round !== before.round || state.waitingFor.join() !== before.waitingFor.join() || state.updatedAt !== before.updatedAt) publish()
      if (state.stage !== before.stage || state.column !== before.column) failedMove = undefined
    }
    if (!isTerminal(state.stage)) project()
    if (!isTerminal(state.stage) && !requesting && !moving && !state.build && (inRun >= EVENTS_PER_RUN || workflowInfo().continueAsNewSuggested)) {
      await condition(allHandlersFinished)
      if (!queue.length && !finished.length) await continueAsNew<typeof BftLifecycle>({ ...input, carry: state })
    }
  }
  return statusOf(state)
}

// Отправка БФТ в Confluence (ADR-0028) — отдельный короткий workflow на каждую отправку.
export { ConfluenceCheck, ConfluenceLookup, ConfluencePublish, progressQuery } from './publish.js'
export { JiraCheck, JiraProjects, JiraShip, jiraProgressQuery } from './jira.js'

export { McpBftGeneration } from "./mcp-generation.js"
