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
 * Адрес и токен подключения к JIRA MCP — «Настройки → Интеграции» (JIRA_MCP_URL,
 * JIRA_MCP_TOKEN): токен есть только у исполнителя публикации, порталу — признак «задан».
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Инструменты, которые портал вообще готов вызвать в JIRA (совпадает с профилем jira-write шлюза). */
export const JIRA_TOOLS = [
  'jira_get_all_projects', 'jira_get_issue', 'jira_create_issue', 'jira_create_remote_issue_link',
  'jira_link_to_epic', 'jira_get_transitions', 'jira_transition_issue', 'jira_update_issue', 'jira_complete_smart_checklist',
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
  /**
   * Довести задачу до статуса (закрыть историю по цепочке переходов): на каждом статусе — переход
   * из prefer (по порядку), иначе первый не из avoid; стоп — статус из until. Строки — через запятую.
   */
  walk?: { issue: string; prefer: string; avoid: string; until: string; max?: number }
}

export interface JiraProject {
  /** Ключ проекта JIRA (префикс задач). */
  key: string
  /** Что видит пользователь при выборе: команда («Live»). */
  name: string
  /** Свой id выбора, когда у нескольких команд один проект (DEMO-LIVE); нет — ключ. */
  id?: string
  /** Свои значения переменных проекта (тип истории, переход «закрыть» …) — главнее общих. */
  vars?: Record<string, string>
  /** Поля, которые выделяют команду в общем проекте: в эпик и в историю (customfield_… → значение). */
  epicFields?: Record<string, unknown>
  storyFields?: Record<string, unknown>
}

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
  jiraBrowse: '',
  /** Закрытие истории: переходы по предпочтению; каких избегать (подстрока); статус «закрыта». */
  closePrefer: 'Done, Close, Closed, Installed, Finish Work (skip Testing), Ready for Test (skip Review), Start Work, Ready to Work (skip PBR), Start PBR (skip Analysis)',
  closeAvoid: 'Cancel, Hold, Back, Return, Reopen, Reject, Отмен, Назад, Вернуть',
  closedStatus: 'Закрыт, Closed',
  /** Поле «Ссылка на эпик» при создании истории: epicKey — пусть MCP найдёт поле сам; на Jira Server — customfield_…. */
  epicLinkField: 'epicKey',
  /**
   * Текстовое поле чек-листа (Smart Checklist: «Checklists», customfield_…). Задано — перед закрытием
   * все пункты истории отмечаются выполненными: шаблон DOD проекта к проработке требований не относится,
   * а валидатор перехода без отметок историю не закрывает (решение владельца). Пусто — не трогать.
   */
  checklistField: '',
}

export const DEFAULT_INSTRUCTION = [
  '1. Создать эпик в выбранном проекте: название — название заявки, в описании — ссылка на документ БФТ в Confluence.',
  '2. Связать эпик с документом Confluence (ссылка в разделе «Ссылки» эпика).',
  '3. Создать в проекте историю «Проработка БФТ-требований» сразу в эпике (поле {{epicLinkField}}).',
  '4. Довести историю до статуса «Закрыт»: если задано поле чек-листа (checklistField) — сначала отметить все его пункты выполненными; затем на каждом статусе — переход из списка closePrefer, иначе первый не из closeAvoid (без отмены и «назад»).',
].join('\n')

export const DEFAULT_STEPS: JiraStepSpec[] = [
  {
    id: 'epic', title: 'Эпик в проекте {{project}}', tool: 'jira_create_issue',
    args: { project_key: '{{project}}', issue_type: '{{epicType}}', summary: '{{epicTitle}}', description: 'Документ БФТ: {{confluenceUrl}}\n\nЗаявка #{{taskId}} портала БФТ.', additional_fields: { '...': '{{@epicFields}}' } },
    save: { epicKey: 'issue.key' },
  },
  {
    id: 'link', title: 'Связь эпика {{epicKey}} с документом Confluence', tool: 'jira_create_remote_issue_link',
    args: { issue_key: '{{epicKey}}', url: '{{confluenceUrl}}', title: '{{confluenceTitle}}', relationship: 'Wiki Page' },
  },
  {
    id: 'story', title: 'История «{{storyTitle}}» в эпике {{epicKey}}', tool: 'jira_create_issue',
    args: {
      project_key: '{{project}}', issue_type: '{{storyType}}', summary: '{{storyTitle}}', description: 'Проработка бизнес-функциональных требований. Документ БФТ: {{confluenceUrl}}',
      additional_fields: { '{{epicLinkField}}': '{{epicKey}}', '...': '{{@storyFields}}' },
    },
    save: { storyKey: 'issue.key' },
  },
  {
    id: 'close', title: 'История {{storyKey}} закрыта', tool: 'jira_transition_issue', args: {},
    walk: { issue: '{{storyKey}}', prefer: '{{closePrefer}}', avoid: '{{closeAvoid}}', until: '{{closedStatus}}', max: 25 },
  },
]

export const defaultSettings = (): JiraSettings => ({ projects: [], vars: { ...DEFAULT_VARS }, steps: structuredClone(DEFAULT_STEPS), instruction: DEFAULT_INSTRUCTION })

// ── Подстановки и разбор ответа ──────────────────────────────────────────

const PLACEHOLDER = /\{\{\s*([A-Za-z][\w]*)\s*\}\}/g
const VAR_NAME = /^[A-Za-z][\w]{0,40}$/

export class JiraTemplateError extends Error {}

const OBJECT_VAR = /^\{\{\s*@([A-Za-z][\w]*)\s*\}\}$/

/** Переменная-объект {{@имя}}: JSON в переменной; пусто — пустой объект. */
function objectVar(ref: string, vars: Record<string, string>, where: string): Record<string, unknown> {
  const name = OBJECT_VAR.exec(ref.trim())?.[1]
  if (!name) throw new JiraTemplateError(`${where}: «...» — только {{@имя}} (поля проекта)`)
  const raw = (vars[name] ?? '').trim()
  if (!raw) return {}
  try {
    const v = JSON.parse(raw) as unknown
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
  } catch { /* ниже */ }
  throw new JiraTemplateError(`${where}: {{@${name}}} — не объект JSON`)
}

/**
 * Подставить {{имя}} во всех строках значения и в именах полей; переменной нет — ошибка с её
 * именем. Поле «...»: {{@имя}} — влить объект из переменной (поля проекта: epicFields, storyFields).
 */
export function fill(value: unknown, vars: Record<string, string>, where = 'аргумент'): unknown {
  if (typeof value === 'string') {
    const obj = OBJECT_VAR.exec(value.trim())
    if (obj) return objectVar(value, vars, where)
    return value.replace(PLACEHOLDER, (_m, name: string) => {
      const v = vars[name]
      if (v === undefined || v === '') throw new JiraTemplateError(`${where}: нет значения {{${name}}}`)
      return v
    })
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars, where))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (k === '...') { Object.assign(out, fill(objectVar(String(v), vars, where), vars, where)); continue }
      out[fill(k, vars, `${where}: имя поля`) as string] = fill(v, vars, `${where} ${k}`)
    }
    return out
  }
  return value
}

/** Аргументы инструмента: объекты (additional_fields) — строкой JSON, как их ждёт JIRA MCP; пустой объект — не передавать. */
export function toolArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args)) {
    if (v && typeof v === 'object') { if (Array.isArray(v) ? v.length : Object.keys(v).length) out[k] = JSON.stringify(v) }
    else out[k] = v
  }
  return out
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

/** Чем проект выбирают на странице БФТ: свой id или ключ. */
export const projectId = (p: { key: string; id?: string }): string => p.id || p.key

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Свои переменные и поля проекта: проверить и оставить только заданное. */
function projectExtras(p: Record<string, unknown>, key: string, errors: string[]): Pick<JiraProject, 'vars' | 'epicFields' | 'storyFields'> {
  const out: Pick<JiraProject, 'vars' | 'epicFields' | 'storyFields'> = {}
  if (p.vars !== undefined) {
    if (!isPlainObject(p.vars)) errors.push(`Проект ${key}: vars — объект «имя: значение»`)
    else {
      const vars: Record<string, string> = {}
      for (const [k, v] of Object.entries(p.vars)) {
        if (!VAR_NAME.test(k)) { errors.push(`Проект ${key}: переменная «${k.slice(0, 30)}» — латиница и цифры`); continue }
        vars[k] = String(v ?? '').slice(0, 500)
      }
      if (Object.keys(vars).length) out.vars = vars
    }
  }
  for (const field of ['epicFields', 'storyFields'] as const) {
    const v = p[field]
    if (v === undefined) continue
    if (!isPlainObject(v)) { errors.push(`Проект ${key}: ${field} — объект полей JIRA (customfield_… → значение)`); continue }
    if (JSON.stringify(v).length > 4000) { errors.push(`Проект ${key}: ${field} — слишком длинно`); continue }
    if (Object.keys(v).length) out[field] = v
  }
  return out
}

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
    const id = String((p as JiraProject)?.id ?? '').trim().toUpperCase()
    if (id && !/^[A-Z][A-Z0-9_-]{0,39}$/.test(id)) { errors.push(`Проект ${key}: id «${id.slice(0, 40)}» — латиница, цифры, «-» (${key}-LIVE)`); continue }
    if (projects.some((x) => projectId(x) === (id || key))) { errors.push(`Проект ${id || key} повторяется — у команд в одном проекте задайте разный id`); continue }
    const extra = projectExtras(p as Record<string, unknown>, key, errors)
    projects.push({ key, name: name || key, ...(id && id !== key ? { id } : {}), ...extra })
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
    if (step.walk !== undefined && (!step.walk || typeof step.walk.issue !== 'string' || typeof step.walk.until !== 'string' || !step.walk.until.trim())) errors.push(`${n}: walk — issue, prefer, avoid, until (строки)`)
    if (step.walk && step.tool !== 'jira_transition_issue') errors.push(`${n}: walk — только с jira_transition_issue`)
    steps.push({
      id, title: String(step.title ?? id).slice(0, 200), tool: String(step.tool ?? ''), args: (step.args ?? {}) as Record<string, unknown>,
      ...(step.save ? { save: step.save } : {}), ...(step.pick ? { pick: step.pick } : {}), ...(step.walk ? { walk: step.walk } : {}),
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

const names = (list: string): string[] => list.split(',').map((x) => x.trim()).filter(Boolean)

/** Переход на этом статусе: первый из prefer, иначе первый не из avoid; нет — undefined. */
export function chooseTransition(available: Array<{ id: string; name: string }>, prefer: string[], avoid: string[]): { id: string; name: string } | undefined {
  for (const want of prefer) {
    const t = available.find((x) => same(x.name, want))
    if (t) return t
  }
  return available.find((x) => !avoid.some((a) => x.name.toLowerCase().includes(a.toLowerCase())))
}

/**
 * Чек-лист (разметка Smart Checklist: «- » к выполнению, «~ » в работе, «x » отменён, «+ » выполнен;
 * «#» заголовок, «>» пояснение) — все пункты выполненными. Остальные строки — как были.
 */
export function checkAllItems(text: string): { text: string; checked: number } {
  let checked = 0
  const out = text.split('\n').map((row) => row.replace(/^(\s*)[-~xX](\s+)(?=\S)/, (_m, pad: string, gap: string) => { checked++; return `${pad}+${gap}` }))
  return { text: out.join('\n'), checked }
}

/** Отметить все пункты чек-листа задачи (поле field); детальность — для подписи хода. */
async function checkChecklist(
  issueKey: string,
  field: string,
  run: (tool: JiraTool, args: Record<string, unknown>) => Promise<string>,
): Promise<string> {
  const issue = parseAnswer(await run('jira_get_issue', { issue_key: issueKey, fields: field, comment_limit: 0, update_history: false }))
  const raw = scalar(at(issue, `${field}.value`)) ?? scalar(at(issue, field)) ?? scalar(at(issue, `fields.${field}`))
  if (!raw) return ''
  const { text, checked } = checkAllItems(raw)
  if (!checked) return ''
  const updated = parseAnswer(await run('jira_update_issue', { issue_key: issueKey, fields: JSON.stringify({ [field]: text }) }))
  const failed = at(updated, 'operations_failed')
  if (Array.isArray(failed) && failed.length) throw new JiraTemplateError(failed.join(', '))
  return `чек-лист: отмечено ${checked}`
}

/** Довести задачу до статуса из until: путь статусов — в подписи хода. */
async function walkIssue(
  walk: NonNullable<JiraStepSpec['walk']>,
  run: (tool: JiraTool, args: Record<string, unknown>) => Promise<string>,
  reject: (message: string) => Error,
  checklistField = '',
  smartChecklistDoneId = '',
): Promise<{ vars: Record<string, string>; detail: string }> {
  const until = names(walk.until), prefer = names(walk.prefer), avoid = names(walk.avoid)
  const statusOf = async (): Promise<string> => {
    const issue = parseAnswer(await run('jira_get_issue', { issue_key: walk.issue, fields: 'status', comment_limit: 0, update_history: false }))
    const name = scalar(at(issue, 'status.name')) ?? scalar(at(issue, 'fields.status.name'))
    if (!name) throw reject(`у задачи ${walk.issue} не виден статус`)
    return name
  }
  const path: string[] = []
  const seen = new Map<string, number>()
  let status = await statusOf()
  // Чек-лист — до первого перехода: валидатор «All checklist items must be checked» стоит на закрытии.
  const completeChecklist = async (): Promise<string> => {
    if (!smartChecklistDoneId) return checklistField ? checkChecklist(walk.issue, checklistField, run) : ''
    if (!/^[1-9]\d*$/.test(smartChecklistDoneId)) throw reject('smartChecklistDoneId должен быть положительным ID статуса DONE')
    const answer = parseAnswer(await run('jira_complete_smart_checklist', { issue_key: walk.issue, done_id: Number(smartChecklistDoneId) }))
    const count = at(answer, 'checked')
    if (typeof count !== 'number') throw reject('Smart Checklist не подтвердил результат')
    return count ? `чек-лист: отмечено ${count}` : ''
  }
  let note = !until.some((u) => same(u, status)) ? await completeChecklist() : ''
  for (let i = 0; i <= (walk.max ?? 25); i++) {
    path.push(status)
    if (until.some((u) => same(u, status))) return { vars: {}, detail: path.join(' → ') + (note ? ` · ${note}` : '') }
    seen.set(status, (seen.get(status) ?? 0) + 1)
    if ((seen.get(status) ?? 0) > 2) throw reject(`переходы ходят по кругу: ${path.join(' → ')}. Поправьте closePrefer / closeAvoid в «Настройки → Интеграции → Публикация в JIRA».`)
    const list = listOf(parseAnswer(await run('jira_get_transitions', { issue_key: walk.issue }))) ?? []
    const available = list.map((t) => ({ id: scalar(at(t, 'id')) ?? '', name: scalar(at(t, 'name')) ?? '' })).filter((t) => t.id && t.name)
    const t = chooseTransition(available, prefer, avoid)
    if (!t) throw reject(`на статусе «${status}» нет подходящего перехода (есть: ${available.map((x) => x.name).join(', ') || 'ничего'}). Путь: ${path.join(' → ')}. Добавьте нужный в closePrefer («Настройки → Интеграции → Публикация в JIRA»).`)
    try {
      await run('jira_transition_issue', { issue_key: walk.issue, transition_id: t.id })
    } catch (e) {
      const message = (e as Error).message
      if (/All checklist items must be checked/i.test(message) && (checklistField || smartChecklistDoneId)) {
        // Шаблон DOD может добавиться уже после начала переходов.
        const late = await completeChecklist()
        if (!late) throw e
        note = [note, late].filter(Boolean).join(', ')
        await run('jira_transition_issue', { issue_key: walk.issue, transition_id: t.id })
      } else if (/checklist/i.test(message) && !checklistField) throw reject(`${message}. Переход требует отмеченного чек-листа: задайте поле чек-листа (checklistField, например customfield_…) в «Настройки → Интеграции → Публикация в JIRA» — портал отметит пункты перед закрытием.`)
      else throw e
    }
    status = await statusOf()
  }
  throw reject(`за ${walk.max ?? 25} переходов не дошли до «${walk.until}»: ${path.join(' → ')}`)
}

export function jiraActivities(deps: JiraActivityDeps) {
  const client = (): JiraCall => {
    const call = deps.call()
    if (!call) throw deps.reject('Подключение к JIRA MCP не настроено: «Настройки → Интеграции → Публикация в JIRA» — JIRA_MCP_URL и JIRA_MCP_TOKEN.')
    return call
  }
  const visibleProjects = async (): Promise<JiraProject[]> => {
    const answer = parseAnswer(await client()('jira_get_all_projects', {}))
    if (at(answer, 'success') === false) throw new Error(String(at(answer, 'error') ?? 'JIRA не вернула проекты').slice(0, 300))
    const list = listOf(answer)
    if (!list) throw new Error('В ответе JIRA нет списка проектов')
    return list
      .map((p) => ({ key: scalar(at(p, 'key')) ?? '', name: scalar(at(p, 'name')) ?? '' }))
      .filter((p) => /^[A-Z][A-Z0-9_]+$/.test(p.key))
  }
  const accessHint = 'Проверьте токен учётной записи Jira на шлюзе записи и её права в проекте.'
  const run = async (tool: JiraTool, args: Record<string, unknown>): Promise<string> => {
    try {
      return await client()(tool, args)
    } catch (e) {
      const message = (e as Error).message
      if (retryable(message)) throw e
      if (tool === 'jira_create_issue' && typeof args.project_key === 'string' && /Field 'summary' cannot be set/i.test(message)) {
        const projects = await visibleProjects().catch(() => undefined)
        if (projects && !projects.some((p) => same(p.key, String(args.project_key)))) {
          throw deps.reject(`Проект ${args.project_key} не виден шлюзу записи JIRA. ${accessHint} Ответ Jira: ${message}`)
        }
      }
      throw deps.reject(message)
    }
  }
  return {
    async jiraStep(_req: JiraShipRequestLike, step: JiraStepSpec, vars: Record<string, string>): Promise<{ vars: Record<string, string>; detail?: string }> {
      if (!isJiraTool(step.tool)) throw deps.reject(`Инструмент «${step.tool}» не из разрешённых`)
      if (step.walk) {
        let walk: NonNullable<JiraStepSpec['walk']>
        try { walk = fill(step.walk, vars, `«${step.title}»`) as typeof walk } catch (e) { throw deps.reject((e as Error).message) }
        return walkIssue(walk, run, deps.reject, (vars.checklistField ?? '').trim(), (vars.smartChecklistDoneId ?? '').trim())
      }
      let args: Record<string, unknown>
      try {
        args = fill(step.args, vars, `«${step.title}»`) as Record<string, unknown>
      } catch (e) {
        throw deps.reject((e as Error).message)
      }
      const answer = parseAnswer(await run(step.tool, toolArgs(args)))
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
      try {
        return (await visibleProjects()).slice(0, 500)
      } catch (e) {
        if (retryable((e as Error).message)) throw e
        throw deps.reject((e as Error).message)
      }
    },
    /** Проверка связи для «Ключи и доступы»: подключение отвечает и видит проекты. */
    async jiraWhoAmI(): Promise<{ ok: boolean; text: string }> {
      try {
        const projects = await visibleProjects()
        if (!projects.length) return { ok: false, text: `Шлюз записи JIRA не видит ни одного проекта. ${accessHint}` }
        return { ok: true, text: `JIRA MCP отвечает: проектов видно — ${projects.length}` }
      } catch (e) {
        return { ok: false, text: `JIRA MCP: ${(e as Error).message.slice(0, 200)}` }
      }
    },
  }
}
