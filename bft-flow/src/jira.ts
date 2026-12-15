/**
 * JiraShip — «Отгрузить в прод → JIRA» (ADR-0031): эпик в проекте команды, связь эпика с
 * документом БФТ в Confluence, история «Проработка БФТ-требований» в эпике и её закрытие.
 *
 * Отдельный короткий workflow на каждое заведение: `bft-<taskId>-jira-<n>`. Что и в каком
 * порядке делать — не код, а шаблон шагов из «Настройки → Интеграции → JIRA» (снимок кладётся во вход
 * workflow при старте): каждый шаг — один вызов инструмента JIRA MCP с подстановками
 * ({{project}}, {{confluenceUrl}}, {{epicKey}} …). Шаг исполняет исполнитель публикации
 * (очередь bft-confluence: он в сети хоста, где шлюз записи JIRA слушает только 127.0.0.1,
 * и читает адрес и токен подключения из «Ключи и доступы»); итог в трекер — портал
 * (очередь bft-portal). Без модели: всё
 * детерминированно, повтор истории безопасен. Отказ JIRA, который повтором не лечится
 * (нет прав, нет поля, нет перехода), приходит типом `JiraRejected` и не повторяется.
 */
import { ApplicationFailure, defineQuery, isCancellation, proxyActivities, setHandler, upsertSearchAttributes } from '@temporalio/workflow'
import { PORTAL_TASK_QUEUE } from './events.js'
import { CONFLUENCE_TASK_QUEUE } from './publish.js'
import { BFT_TASK_ID } from './search-attributes.js'

export const JIRA_WORKFLOW_TYPE = 'JiraShip'
export const jiraWorkflowId = (taskId: number, run: number): string => `bft-${taskId}-jira-${run}`

/** Шаг шаблона (копия — customer-form/src/jira-ship.ts). */
export interface JiraStepSpec {
  id: string
  title: string
  /** Имя инструмента JIRA MCP (из белого списка подключения). */
  tool: string
  /** Аргументы инструмента; в строках — подстановки {{имя}}. */
  args: Record<string, unknown>
  /** Что запомнить из ответа: имя переменной → путь в JSON ответа (issue.key). */
  save?: Record<string, string>
  /** Выбрать элемент списка из ответа (переходы): where — поле = значение, save — из элемента. */
  pick?: { list?: string; where: Record<string, string>; save: Record<string, string> }
  /**
   * Довести задачу до статуса (закрыть историю по цепочке переходов): на каждом статусе — переход
   * из prefer (по порядку), иначе первый не из avoid; стоп — статус из until. Строки — через запятую.
   */
  walk?: { issue: string; prefer: string; avoid: string; until: string; max?: number }
}

export interface JiraShipRequest {
  taskId: number
  slug: string
  sessionId: string
  run: number
  project: { key: string; name?: string }
  steps: JiraStepSpec[]
  /** Начальные переменные: project, title, confluenceUrl, confluenceTitle, storyTitle, … */
  vars: Record<string, string>
  /** «Повторить» после сбоя: сделанные шаги (id) и запомненное ими — не делать заново. */
  resume?: { done: string[]; vars: Record<string, string> }
  by?: string
}

export interface JiraStepResult {
  /** Новые переменные (epicKey, storyKey …). */
  vars: Record<string, string>
  /** Коротко для хода: «PROJ-12 создан». */
  detail?: string
}

/** jiraStep — исполнитель публикации, jiraAnnounce — портал (копия — customer-form/src/jira-ship.ts). */
export interface JiraActivities {
  jiraStep(req: JiraShipRequest, step: JiraStepSpec, vars: Record<string, string>): Promise<JiraStepResult>
  /** Итог — комментарием в задачу трекера, записью в хронику цикла и в состояние заявки. */
  jiraAnnounce(req: JiraShipRequest, result: { vars: Record<string, string>; links: JiraLink[] }): Promise<void>
}

export interface JiraLink { key: string; url: string; label: string }
export type JiraStepStatus = 'pending' | 'running' | 'done' | 'failed'
export interface JiraProgressStep { key: string; label: string; status: JiraStepStatus; detail?: string }
export interface JiraProgress {
  taskId: number
  run: number
  project: { key: string; name?: string }
  steps: JiraProgressStep[]
  status: 'running' | 'done' | 'failed'
  vars: Record<string, string>
  links: JiraLink[]
  error?: string
  warnings: string[]
  startedAt: string
  finishedAt?: string
}

export const jiraProgressQuery = defineQuery<JiraProgress>('progress')

const REJECTED = 'JiraRejected'
const STEP_TIMEOUTS = { taskQueue: CONFLUENCE_TASK_QUEUE, startToCloseTimeout: '2 minutes', scheduleToCloseTimeout: '20 minutes' } as const
/** Шаги, которые сами по себе ничего не создают (переходы, чтение): сетевой сбой — до трёх попыток. */
const jira = proxyActivities<JiraActivities>({
  ...STEP_TIMEOUTS,
  retry: { initialInterval: '10 seconds', backoffCoefficient: 2, maximumInterval: '1 minute', maximumAttempts: 3, nonRetryableErrorTypes: [REJECTED] },
})
/**
 * Шаги создания (эпик, история, ссылка) не идемпотентны: после таймаута JIRA могла задачу уже
 * завести, и повтор дал бы дубль. Поэтому одна попытка; сбой — шаг «failed», а «Повторить»
 * решает человек, посмотрев в JIRA.
 */
const jiraOnce = proxyActivities<JiraActivities>({ ...STEP_TIMEOUTS, retry: { maximumAttempts: 1 } })

/** Шаг создаёт что-то в JIRA (jira_create_issue, jira_create_remote_issue_link, jira_add_comment …). */
export const isCreateStep = (step: Pick<JiraStepSpec, 'tool' | 'walk'>): boolean =>
  !step.walk && /(^|_)(create|add)(_|$)/.test(step.tool)
/** Проекты и проверка связи для «Настроек» — у исполнителя (у него токен и сеть до шлюза записи). */
export interface JiraLookupActivities {
  jiraProjects(): Promise<Array<{ key: string; name: string }>>
  jiraWhoAmI(): Promise<{ ok: boolean; text: string }>
}
const lookup = proxyActivities<JiraLookupActivities>({ taskQueue: CONFLUENCE_TASK_QUEUE, startToCloseTimeout: '30 seconds', scheduleToCloseTimeout: '40 seconds', retry: { maximumAttempts: 1 } })

/** Проекты, видные подключению JIRA MCP (выбор в «Настройки → Интеграции → JIRA»). */
export async function JiraProjects(): Promise<Array<{ key: string; name: string }>> {
  return lookup.jiraProjects()
}

/** Проверка связи для «Ключи и доступы». */
export async function JiraCheck(): Promise<{ ok: boolean; text: string }> {
  return lookup.jiraWhoAmI()
}

const announce = proxyActivities<JiraActivities>({
  taskQueue: PORTAL_TASK_QUEUE, startToCloseTimeout: '1 minute', scheduleToCloseTimeout: '10 minutes',
  retry: { initialInterval: '30 seconds', backoffCoefficient: 2, maximumAttempts: 5 },
})

const causeOf = (e: unknown): string => {
  let cur = e as { cause?: unknown; message?: string } | undefined
  while (cur?.cause) cur = cur.cause as typeof cur
  return cur?.message ?? String(e)
}

/** Подпись шага с подстановками (в ходе видно «История «Проработка БФТ-требований»»). */
export function fillTitle(title: string, vars: Record<string, string>): string {
  return title.replace(/\{\{\s*([A-Za-z][\w]*)\s*\}\}/g, (m, name: string) => vars[name] ?? m)
}

/** Ссылки на созданные задачи: переменные *Key → адрес задачи (base — {{jiraBrowse}}). */
export function linksOf(vars: Record<string, string>): JiraLink[] {
  const base = (vars.jiraBrowse ?? '').replace(/\/+$/, '')
  const label: Record<string, string> = { epicKey: 'Эпик', storyKey: 'История' }
  return Object.entries(vars)
    .filter(([name, value]) => /Key$/.test(name) && /^[A-Z][A-Z0-9_]*-\d+$/.test(value))
    .map(([name, key]) => ({ key, url: base ? `${base}/browse/${key}` : '', label: label[name] ?? name.replace(/Key$/, '') }))
}

export async function JiraShip(req: JiraShipRequest): Promise<JiraProgress> {
  const vars: Record<string, string> = { ...req.vars, ...(req.resume?.vars ?? {}) }
  const done = new Set(req.resume?.done ?? [])
  const progress: JiraProgress = {
    taskId: req.taskId, run: req.run, project: req.project, status: 'running', vars, links: [], warnings: [], startedAt: new Date().toISOString(),
    steps: req.steps.map((s) => ({ key: s.id, label: fillTitle(s.title, vars), status: done.has(s.id) ? 'done' as const : 'pending' as const, ...(done.has(s.id) ? { detail: 'сделано раньше' } : {}) })),
  }
  progress.links = linksOf(vars)
  setHandler(jiraProgressQuery, () => progress)
  upsertSearchAttributes([{ key: BFT_TASK_ID, value: req.taskId }])

  for (const [i, step] of req.steps.entries()) {
    const row = progress.steps[i]!
    if (done.has(step.id)) continue
    row.status = 'running'
    row.label = fillTitle(step.title, vars)
    try {
      const result = await (isCreateStep(step) ? jiraOnce : jira).jiraStep(req, step, { ...vars })
      Object.assign(vars, result.vars)
      row.status = 'done'
      if (result.detail) row.detail = result.detail
      progress.links = linksOf(vars)
    } catch (e) {
      // Отмену workflow (Temporal UI, terminate портала) не выдаём за отказ JIRA.
      if (isCancellation(e)) {
        row.status = 'failed'
        row.detail = 'отменено'
        progress.status = 'failed'
        progress.error = `${row.label}: отменено`
        progress.finishedAt = new Date().toISOString()
        throw e
      }
      row.status = 'failed'
      row.detail = causeOf(e)
      progress.status = 'failed'
      progress.error = `${row.label}: ${row.detail}`
      progress.finishedAt = new Date().toISOString()
      throw ApplicationFailure.nonRetryable(progress.error, REJECTED)
    }
  }
  try {
    await announce.jiraAnnounce(req, { vars: { ...vars }, links: progress.links })
  } catch (e) {
    progress.status = 'failed'
    progress.error = 'Не подтверждена запись результата в портале: ' + causeOf(e)
    progress.finishedAt = new Date().toISOString()
    throw ApplicationFailure.nonRetryable(progress.error, REJECTED)
  }
  progress.status = 'done'
  progress.finishedAt = new Date().toISOString()
  return progress
}
