/**
 * «Отгрузить в прод → JIRA» (ADR-0031): эпик в проекте команды, связь эпика с документом БФТ
 * в Confluence, история «Проработка БФТ-требований» в эпике и её закрытие.
 *
 * Здесь всё, что не маршруты и не страница:
 *  - настройки `JiraSettingsStore` — `<том данных>/portal-settings/jira.json`: проекты команды,
 *    переменные (типы задач, название истории, переход «закрыть», адрес JIRA для ссылок),
 *    шаблон шагов и инструкция. Ничего про конкретную JIRA в коде: перенос коробки на другую
 *    систему — правка настроек, не кода;
 *  - шаблон шагов по умолчанию — для mcp-atlassian (инструменты jira_*), его же отдаёт шлюз
 *    записи JIRA (`install-sources-gateway.sh --jira-write`);
 *  - подстановки `{{имя}}`, разбор ответа инструмента, `save` и `pick` — чистые функции;
 *  - активности исполнителя публикации: `jiraStep` (один вызов инструмента JIRA MCP),
 *    `jiraProjects` (проекты для настроек), `jiraWhoAmI` (проверка связи);
 *  - состояние заведения у заявки — `jira-ship.json` в папке заявки.
 *
 * Адрес и токен подключения к JIRA MCP — «Настройки → Ключи и доступы» (JIRA_MCP_URL,
 * JIRA_MCP_TOKEN): токен есть только у исполнителя публикации, порталу — признак «задан».
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Инструменты, которые портал вообще готов вызвать в JIRA (совпадает с профилем jira-write шлюза). */
export const JIRA_TOOLS = [
  'jira_get_all_projects', 'jira_get_issue', 'jira_create_issue', 'jira_create_remote_issue_link',
  'jira_link_to_epic', 'jira_get_transitions', 'jira_transition_issue',
] as const
export type JiraTool = typeof JIRA_TOOLS[number]
export const isJiraTool = (name: unknown): name is JiraTool => typeof name === 'string' && (JIRA_TOOLS as readonly string[]).includes(name)

/** Адрес шлюза записи по умолчанию: он слушает только 127.0.0.1 хоста (исполнитель — в сети хоста). */
export const DEFAULT_JIRA_MCP_URL = 'http://127.0.0.1:3087/mcp'

/** Шаг шаблона (копия — bft-flow/src/jira.ts → JiraStepSpec). */
export interface JiraStepSpec {
  id: string
  title: string
  tool: string
  args: Record<string, unknown>
  save?: Record<string, string>
  pick?: { list?: string; where: Record<string, string>; save: Record<string, string> }
}

export interface JiraProject { key: string; name: string }

export interface JiraSettings {
  /** Проекты команды, куда можно заводить эпик (ключ — то, что спросят у пользователя). */
  projects: JiraProject[]
  /** Переменные шаблона: типы задач, название истории, переход, адрес для ссылок. */
  vars: Record<string, string>
  steps: JiraStepSpec[]
  /** Что и в какой последовательности делать — словами (видно в настройках и в ходе). */
  instruction: string
  changedAt?: string
  by?: string
}

export const DEFAULT_VARS: Record<string, string> = {
  epicType: 'Epic',
  storyType: 'Story',
  storyTitle: 'Проработка БФТ-требований',
  epicTitle: '{{requestTitle}}',
  doneTransition: 'Done',
  jiraBrowse: '',
}

export const DEFAULT_INSTRUCTION = [
  '1. Создать эпик в выбранном проекте: название — название заявки, в описании — ссылка на документ БФТ в Confluence.',
  '2. Связать эпик с документом Confluence (ссылка в разделе «Ссылки» эпика).',
  '3. Создать в проекте историю «Проработка БФТ-требований» и положить её в эпик.',
  '4. Найти у истории переход в завершённый статус и выполнить его — история закрыта.',
].join('\n')

export const DEFAULT_STEPS: JiraStepSpec[] = [
  {
    id: 'epic', title: 'Эпик в проекте {{project}}', tool: 'jira_create_issue',
    args: { project_key: '{{project}}', issue_type: '{{epicType}}', summary: '{{epicTitle}}', description: 'Документ БФТ: {{confluenceUrl}}\n\nЗаявка #{{taskId}} портала БФТ.' },
    save: { epicKey: 'issue.key' },
  },
  {
    id: 'link', title: 'Связь эпика {{epicKey}} с документом Confluence', tool: 'jira_create_remote_issue_link',
    args: { issue_key: '{{epicKey}}', url: '{{confluenceUrl}}', title: '{{confluenceTitle}}', relationship: 'Wiki Page' },
  },
  {
    id: 'story', title: 'История «{{storyTitle}}»', tool: 'jira_create_issue',
    args: { project_key: '{{project}}', issue_type: '{{storyType}}', summary: '{{storyTitle}}', description: 'Проработка бизнес-функциональных требований. Документ БФТ: {{confluenceUrl}}' },
    save: { storyKey: 'issue.key' },
  },
  {
    id: 'epic-link', title: 'История {{storyKey}} — в эпик {{epicKey}}', tool: 'jira_link_to_epic',
    args: { issue_key: '{{storyKey}}', epic_key: '{{epicKey}}' },
  },
  {
    id: 'transitions', title: 'Переход «{{doneTransition}}» у истории', tool: 'jira_get_transitions',
    args: { issue_key: '{{storyKey}}' },
    pick: { where: { name: '{{doneTransition}}' }, save: { doneId: 'id' } },
  },
  {
    id: 'close', title: 'История {{storyKey}} закрыта', tool: 'jira_transition_issue',
    args: { issue_key: '{{storyKey}}', transition_id: '{{doneId}}' },
  },
]

export const defaultSettings = (): JiraSettings => ({ projects: [], vars: { ...DEFAULT_VARS }, steps: structuredClone(DEFAULT_STEPS), instruction: DEFAULT_INSTRUCTION })

// ── Подстановки и разбор ответа ──────────────────────────────────────────

const PLACEHOLDER = /\{\{\s*([A-Za-z][\w]*)\s*\}\}/g
const VAR_NAME = /^[A-Za-z][\w]{0,40}$/

export class JiraTemplateError extends Error {}

/** Подставить {{имя}} во всех строках значения; переменной нет — ошибка с её именем. */
export function fill(value: unknown, vars: Record<string, string>, where = 'аргумент'): unknown {
  if (typeof value === 'string') {
    return value.replace(PLACEHOLDER, (_m, name: string) => {
      const v = vars[name]
      if (v === undefined || v === '') throw new JiraTemplateError(`${where}: нет значения {{${name}}}`)
      return v
    })
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars, where))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars, `${where} ${k}`)]))
  return value
}

/** Переменные, которые сами ссылаются на другие ({{requestTitle}} в epicTitle), — раскрыть. */
export function resolveVars(vars: Record<string, string>): Record<string, string> {
  const out = { ...vars }
  for (let round = 0; round < 3; round++) {
    let changed = false
    for (const [k, v] of Object.entries(out)) {
      const next = v.replace(PLACEHOLDER, (m, name: string) => (name !== k && out[name] !== undefined ? out[name]! : m))
      if (next !== v) { out[k] = next; changed = true }
    }
    if (!changed) break
  }
  return out
}

/** Ответ инструмента: JSON, если это JSON, иначе текст. */
export function parseAnswer(text: string): unknown {
  try { return JSON.parse(text) } catch { return text }
}

/** Значение по пути «issue.key», «transitions.0.id»; нет — undefined. */
export function at(value: unknown, path: string): unknown {
  if (!path) return value
  let cur: unknown = value
  for (const part of path.split('.')) {
    if (cur == null) return undefined
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)]
    else if (typeof cur === 'object') cur = (cur as Record<string, unknown>)[part]
    else return undefined
  }
  return cur
}

/** Первый список в ответе: сам ответ, поле по пути или первое поле-массив (transitions). */
function listOf(answer: unknown, path?: string): unknown[] | undefined {
  const v = path ? at(answer, path) : answer
  if (Array.isArray(v)) return v
  if (v && typeof v === 'object') return Object.values(v).find(Array.isArray) as unknown[] | undefined
  return undefined
}

const scalar = (v: unknown): string | undefined => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined)
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Переменные из ответа шага по save и pick; чего-то нет — понятная ошибка. */
export function extract(step: JiraStepSpec, answer: unknown, vars: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, path] of Object.entries(step.save ?? {})) {
    const v = scalar(at(answer, path))
    if (v === undefined) throw new JiraTemplateError(`в ответе ${step.tool} нет поля «${path}»`)
    out[name] = v
  }
  if (step.pick) {
    const list = listOf(answer, step.pick.list)
    if (!list) throw new JiraTemplateError(`в ответе ${step.tool} нет списка${step.pick.list ? ` «${step.pick.list}»` : ''}`)
    const where = fill(step.pick.where, vars, 'условие выбора') as Record<string, string>
    const found = list.find((item) => Object.entries(where).every(([field, want]) => {
      const got = scalar(at(item, field))
      return got !== undefined && same(got, String(want))
    }))
    if (!found) {
      const names = list.map((item) => scalar(at(item, Object.keys(where)[0] ?? 'name'))).filter(Boolean).slice(0, 12)
      throw new JiraTemplateError(`не найдено: ${Object.entries(where).map(([f, v]) => `${f} = «${v}»`).join(', ')}${names.length ? `; есть: ${names.join(', ')}` : ''}`)
    }
    for (const [name, path] of Object.entries(step.pick.save)) {
      const v = scalar(at(found, path))
      if (v === undefined) throw new JiraTemplateError(`у найденного элемента нет поля «${path}»`)
      out[name] = v
    }
  }
  return out
}

/** Коротко для хода: созданный ключ или «готово». */
export function detailOf(step: JiraStepSpec, saved: Record<string, string>): string | undefined {
  const keys = Object.values(saved).filter((v) => /^[A-Z][A-Z0-9_]+-\d+$/.test(v))
  if (keys.length) return keys.join(', ')
  if (step.tool === 'jira_transition_issue') return 'статус изменён'
  if (step.tool === 'jira_create_remote_issue_link' || step.tool === 'jira_link_to_epic') return 'связано'
  return undefined
}

// ── Проверка настроек ─────────────────────────────────────────────────────

const MAX_STEPS = 20

/** Настройки из формы → проверенные; ошибки — по-русски, списком. */
export function validateSettings(raw: unknown): { settings?: Omit<JiraSettings, 'changedAt' | 'by'>; errors: string[] } {
  const errors: string[] = []
  const body = (raw ?? {}) as { projects?: unknown; vars?: unknown; steps?: unknown; instruction?: unknown }
  const projects: JiraProject[] = []
  for (const p of Array.isArray(body.projects) ? body.projects : []) {
    const key = String((p as JiraProject)?.key ?? '').trim().toUpperCase()
    const name = String((p as JiraProject)?.name ?? '').trim().slice(0, 120)
    if (!key) continue
    if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(key)) { errors.push(`Проект «${key.slice(0, 30)}»: ключ — латиница и цифры, как префикс задач (DEMO)`); continue }
    if (!projects.some((x) => x.key === key)) projects.push({ key, name: name || key })
  }
  if (projects.length > 30) errors.push('Не больше 30 проектов')
  const vars: Record<string, string> = {}
  for (const [k, v] of Object.entries(body.vars && typeof body.vars === 'object' ? body.vars as Record<string, unknown> : {})) {
    if (!VAR_NAME.test(k)) { errors.push(`Переменная «${k.slice(0, 30)}»: имя — латиница и цифры`); continue }
    vars[k] = String(v ?? '').slice(0, 500)
  }
  if (vars.jiraBrowse && !/^https?:\/\/[^\s]+$/.test(vars.jiraBrowse)) errors.push('jiraBrowse — адрес JIRA вида https://jira.example.ru')
  const steps: JiraStepSpec[] = []
  const list = Array.isArray(body.steps) ? body.steps : []
  if (!list.length) errors.push('Шаблон шагов пуст')
  if (list.length > MAX_STEPS) errors.push(`Не больше ${MAX_STEPS} шагов`)
  const ids = new Set<string>()
  list.slice(0, MAX_STEPS).forEach((s, i) => {
    const step = s as Partial<JiraStepSpec>
    const n = `Шаг ${i + 1}`
    const id = String(step.id ?? '').trim()
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(id)) errors.push(`${n}: id — строчная латиница (epic, story)`)
    else if (ids.has(id)) errors.push(`${n}: id «${id}» повторяется`)
    ids.add(id)
    if (!isJiraTool(step.tool)) errors.push(`${n}: инструмент «${String(step.tool ?? '').slice(0, 40)}» не из разрешённых: ${JIRA_TOOLS.join(', ')}`)
    if (!step.args || typeof step.args !== 'object' || Array.isArray(step.args)) errors.push(`${n}: args — объект аргументов инструмента`)
    const maps = { save: step.save, ...(step.pick ? { 'pick.save': step.pick.save, 'pick.where': step.pick.where } : {}) }
    for (const [what, map] of Object.entries(maps)) {
      if (map === undefined) continue
      if (!map || typeof map !== 'object' || Array.isArray(map)) { errors.push(`${n}: ${what} — объект`); continue }
      for (const k of Object.keys(map)) if (!VAR_NAME.test(k) && what !== 'pick.where') errors.push(`${n}: ${what}: имя переменной «${k.slice(0, 30)}» — латиница и цифры`)
    }
    if (step.pick && (!step.pick.where || !step.pick.save)) errors.push(`${n}: pick — where и save`)
    steps.push({
      id, title: String(step.title ?? id).slice(0, 200), tool: String(step.tool ?? ''), args: (step.args ?? {}) as Record<string, unknown>,
      ...(step.save ? { save: step.save } : {}), ...(step.pick ? { pick: step.pick } : {}),
    })
  })
  const instruction = String(body.instruction ?? '').slice(0, 4000)
  return errors.length ? { errors } : { settings: { projects, vars, steps, instruction }, errors }
}

export class JiraSettingsStore {
  constructor(readonly dir = join(process.env.DSH_HOME ?? '/data', 'portal-settings')) {}

  private get file(): string { return join(this.dir, 'jira.json') }

  /** Сохранённые настройки; файла нет — по умолчанию (без проектов). */
  read(): JiraSettings {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<JiraSettings>
      const base = defaultSettings()
      return {
        projects: Array.isArray(data.projects) ? data.projects : [],
        vars: { ...base.vars, ...(data.vars ?? {}) },
        steps: Array.isArray(data.steps) && data.steps.length ? data.steps : base.steps,
        instruction: typeof data.instruction === 'string' ? data.instruction : base.instruction,
        ...(data.changedAt ? { changedAt: data.changedAt } : {}), ...(data.by ? { by: data.by } : {}),
      }
    } catch {
      return defaultSettings()
    }
  }

  saved(): boolean {
    try { readFileSync(this.file); return true } catch { return false }
  }

  write(data: JiraSettings): void {
    mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, this.file)
  }
}

// ── Состояние у заявки ────────────────────────────────────────────────────

export interface JiraShipState {
  runs: number
  workflowId?: string
  project?: JiraProject
  epicKey?: string
  storyKey?: string
  links?: Array<{ key: string; url: string; label: string }>
  shippedAt?: string
}

const STATE_FILE = 'jira-ship.json'

export async function readShipState(dir: string): Promise<JiraShipState> {
  const raw = await readFile(join(dir, STATE_FILE), 'utf8').then((t) => JSON.parse(t) as Partial<JiraShipState>, () => ({} as Partial<JiraShipState>))
  return { ...raw, runs: raw.runs ?? 0 }
}

export async function updateShipState(dir: string, patch: Partial<JiraShipState>): Promise<JiraShipState> {
  const next = { ...(await readShipState(dir)), ...patch }
  await writeFile(join(dir, STATE_FILE), JSON.stringify(next, null, 2), 'utf8')
  return next
}

export const jiraWorkflowId = (taskId: number, run: number): string => `bft-${taskId}-jira-${run}`

// ── Активности исполнителя публикации ─────────────────────────────────────

/** Вызов инструмента JIRA MCP: текст ответа; ошибка инструмента — исключение. */
export type JiraCall = (tool: JiraTool, args: Record<string, unknown>) => Promise<string>

export interface JiraShipRequestLike {
  taskId: number
  run: number
  project: { key: string; name?: string }
}

/** Отказ, который повтором не лечится (нет прав, нет поля, нет перехода) — тип для Temporal. */
export const JIRA_REJECTED = 'JiraRejected'

export interface JiraActivityDeps {
  /** Клиент JIRA MCP по текущим настройкам; не настроено — undefined. */
  call(): JiraCall | undefined
  /** Ошибка без повтора (ApplicationFailure.nonRetryable) — от исполнителя. */
  reject(message: string): Error
}

/** Сетевой сбой (повторить) или отказ JIRA (не повторять). */
export function retryable(message: string): boolean {
  return /HTTP 5\d\d|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout|aborted|fetch failed|нет ответа сервера/i.test(message)
}

export function jiraActivities(deps: JiraActivityDeps) {
  const client = (): JiraCall => {
    const call = deps.call()
    if (!call) throw deps.reject('Подключение к JIRA MCP не настроено: «Настройки → Ключи и доступы» — JIRA_MCP_URL и JIRA_MCP_TOKEN.')
    return call
  }
  const run = async (tool: JiraTool, args: Record<string, unknown>): Promise<string> => {
    try {
      return await client()(tool, args)
    } catch (e) {
      const message = (e as Error).message
      if (retryable(message)) throw e
      throw deps.reject(message)
    }
  }
  return {
    async jiraStep(_req: JiraShipRequestLike, step: JiraStepSpec, vars: Record<string, string>): Promise<{ vars: Record<string, string>; detail?: string }> {
      if (!isJiraTool(step.tool)) throw deps.reject(`Инструмент «${step.tool}» не из разрешённых`)
      let args: Record<string, unknown>
      try {
        args = fill(step.args, vars, `«${step.title}»`) as Record<string, unknown>
      } catch (e) {
        throw deps.reject((e as Error).message)
      }
      const answer = parseAnswer(await run(step.tool, args))
      try {
        const saved = extract(step, answer, vars)
        const detail = detailOf(step, saved)
        return { vars: saved, ...(detail ? { detail } : {}) }
      } catch (e) {
        throw deps.reject((e as Error).message)
      }
    },
    /** Проекты, видные подключению: для выбора в настройках. */
    async jiraProjects(): Promise<JiraProject[]> {
      const answer = parseAnswer(await run('jira_get_all_projects', {}))
      const list = Array.isArray(answer) ? answer : (listOf(answer) ?? [])
      return list
        .map((p) => ({ key: scalar(at(p, 'key')) ?? '', name: scalar(at(p, 'name')) ?? '' }))
        .filter((p) => /^[A-Z][A-Z0-9_]+$/.test(p.key))
        .slice(0, 500)
    },
    /** Проверка связи для «Ключи и доступы»: подключение отвечает и видит проекты. */
    async jiraWhoAmI(): Promise<{ ok: boolean; text: string }> {
      try {
        const answer = parseAnswer(await client()('jira_get_all_projects', {}))
        const list = Array.isArray(answer) ? answer : (listOf(answer) ?? [])
        return { ok: true, text: `JIRA MCP отвечает: проектов видно — ${list.length}` }
      } catch (e) {
        return { ok: false, text: `JIRA MCP: ${(e as Error).message.slice(0, 200)}` }
      }
    },
  }
}
