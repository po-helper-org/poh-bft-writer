/**
 * «Отгрузить в прод → JIRA» (ADR-0031): маршруты портала.
 *
 *  GET  customer-form.jiraShip?session=        — что настроено, проекты, документ Confluence, итог и ход
 *  POST customer-form.jiraShip {session, project, once?} — старт workflow JiraShip («Соединить»);
 *       `once` — «Опубликовать в JIRA» во «Информации»: эпик уже есть — ссылка на него, второго нет
 *  POST customer-form.jiraShipAttach {session} — «Прикрепить к заявке» созданное после сбоя:
 *       эпик (и что успело создаться) фиксируется как отгрузка, повтор не нужен
 *  GET  customer-form.jiraSettings             — настройки JIRA (администратору) + шаблон по умолчанию
 *  POST customer-form.jiraSettings {…}         — сохранить настройки целиком (администратору)
 *  POST customer-form.jiraProjects             — проекты, видные подключению (администратору; через Temporal)
 *
 * Заводить можно, только когда всё настроено: подключение к JIRA MCP (токен в «Настройки → Интеграции»),
 * хотя бы один проект там же и опубликованный в Confluence документ — его ссылка
 * связывается с эпиком. Иначе страница показывает, чего не хватает, и кнопки «Соединить» нет.
 */
import type { PublishFlow } from './confluence-publish-routes.js'
import { linkedConfluence } from './request-references.js'
import { epicKeyOf, infoJiraLink, linkShippedEpic } from './info-publish.js'
import {
  defaultSettings, projectId, readShipState, resolveVars, updateShipState, validateSettings,
  type JiraProject, type JiraSettingsStore, type JiraShipState, type JiraStepSpec,
} from './jira-ship.js'

type Register = (route: { path: string; methods: string[]; requestBody: 'buffered'; fetch(request: Request): Promise<Response> }) => () => void

export const JIRA_SHIP_ROUTE = '/api/customer-form.jiraShip'
export const JIRA_ATTACH_ROUTE = '/api/customer-form.jiraShipAttach'
export const JIRA_SETTINGS_ROUTE = '/api/customer-form.jiraSettings'
export const JIRA_PROJECTS_ROUTE = '/api/customer-form.jiraProjects'

/** Вход workflow JiraShip (копия — bft-flow/src/jira.ts → JiraShipRequest). */
export interface JiraShipRequest {
  taskId: number
  slug: string
  sessionId: string
  run: number
  project: JiraProject
  steps: JiraStepSpec[]
  vars: Record<string, string>
  /** «Повторить» после сбоя: что уже сделано и запомнено — не делать заново (эпик не дублируется). */
  resume?: { done: string[]; vars: Record<string, string> }
  by?: string
}

export interface JiraRouteDeps {
  request(sessionId: string): Promise<{ taskId: number; slug: string; dir: string; ready: boolean; title: string } | undefined>
  store: JiraSettingsStore
  flow: PublishFlow
  /** Токен подключения к JIRA MCP задан (в настройках или окружении исполнителя). */
  connected(): boolean
  isAdmin(request: Request): boolean
  who?(request: Request): string | undefined
  /** Ссылка на «Настройки → Интеграции» (вход администратора). */
  settingsUrl: string
  /** Базовый адрес JIRA для ссылки на эпик (jiraBrowse настроек JIRA), если в ходе её нет. */
  jiraBase?(): string | undefined
  /** Заведение началось — запись в хронику цикла. */
  started?(req: JiraShipRequest): Promise<void>
  /** «Прикрепить к заявке» созданное после сбоя: комментарий в трекер и запись в хронику цикла. */
  attached?(req: { taskId: number; slug: string; sessionId: string }, ship: { project: string; links: Array<{ key: string; url: string; label: string }>; at: string }): Promise<void>
  now?(): string
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

/** Переменные заведения: настройки + свои у проекта + заявка + проект + документ Confluence. */
export function shipVars(settingsVars: Record<string, string>, ctx: { taskId: number; slug?: string; title: string; project: JiraProject; confluenceUrl: string; confluenceTitle: string }): Record<string, string> {
  return resolveVars({
    ...settingsVars,
    ...(ctx.project.vars ?? {}),
    epicFields: JSON.stringify(ctx.project.epicFields ?? {}),
    storyFields: JSON.stringify(ctx.project.storyFields ?? {}),
    taskId: String(ctx.taskId),
    requestTitle: ctx.title,
    project: ctx.project.key,
    slug: ctx.slug || `zayavka-${ctx.taskId}`,
    projectName: ctx.project.name,
    confluenceUrl: ctx.confluenceUrl,
    confluenceTitle: ctx.confluenceTitle,
  })
}

/** Прошлое заведение в тот же проект упало — продолжить: сделанные шаги и запомненное (epicKey …). */
export function resumeOf(progress: unknown, projectKey: string): JiraShipRequest['resume'] | undefined {
  const p = progress as { status?: string; project?: { key?: string; id?: string }; steps?: Array<{ key: string; status: string }>; vars?: Record<string, string> } | undefined
  if (!p || p.status !== 'failed' || (p.project?.id || p.project?.key) !== projectKey || !Array.isArray(p.steps)) return undefined
  const done = p.steps.filter((s) => s.status === 'done').map((s) => s.key)
  if (!done.length) return undefined
  // Только то, что запомнили шаги (ключи задач, id перехода): настройки берутся свежие.
  const vars = Object.fromEntries(Object.entries(p.vars ?? {}).filter(([k, v]) => /^(\w+Key|\w+Id)$/.test(k) && typeof v === 'string'))
  return { done, vars }
}

export function registerJiraShip(register: Register, deps: JiraRouteDeps): Array<() => void> {
  const now = deps.now ?? (() => new Date().toISOString())
  const progressOf = async (state: JiraShipState) => {
    if (!state.workflowId || !deps.flow.enabled) return undefined
    return deps.flow.progress(state.workflowId).catch((e: Error) => ({ status: 'unknown' as const, error: e.message }))
  }
  /** Чего не хватает, чтобы заводить: пусто — можно. */
  const missing = (settings: ReturnType<JiraSettingsStore['read']>, published: boolean): string[] => [
    ...(deps.connected() ? [] : ['подключение к JIRA MCP (токен — «Настройки → Интеграции»)']),
    ...(settings.projects.length ? [] : ['проекты команды («Настройки → Интеграции»)']),
    ...(deps.flow.enabled ? [] : ['Temporal (TEMPORAL_ADDRESS)']),
    ...(published ? [] : ['документ в Confluence — сначала отправьте БФТ в разделе «Confluence»']),
  ]

  return [
    register({
      path: JIRA_SHIP_ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (request.method === 'GET') {
          const sessionId = new URL(request.url).searchParams.get('session') ?? ''
          const req = await deps.request(sessionId)
          if (!req) return json({ error: 'Заявка не найдена' }, 404)
          const settings = deps.store.read()
          const pub = await linkedConfluence(req.dir)
          const published = !!pub?.url
          const state = await readShipState(req.dir)
          return json({
            admin: deps.isAdmin(request),
            settingsUrl: deps.settingsUrl,
            connected: deps.connected(),
            missing: missing(settings, published),
            projects: settings.projects.map((p) => ({ id: projectId(p), key: p.key, name: p.name })),
            instruction: settings.instruction,
            steps: settings.steps.map((s) => s.title),
            confluence: pub ? { url: pub.url, title: pub?.title ?? req.title } : null,
            shipped: state.shippedAt ? { at: state.shippedAt, project: state.project ?? null, links: state.links ?? [] } : null,
            project: state.project ?? null,
            progress: (await progressOf(state)) ?? null,
          })
        }
        // Заводит эпик PO (он же администратор портала, ADR-0012); заказчик видит только ссылки.
        if (!deps.isAdmin(request)) return json({ error: 'Заводить эпик в JIRA может PO или администратор портала.' }, 403)
        const body = (await request.json().catch(() => ({}))) as { session?: unknown; project?: unknown; once?: unknown }
        const sessionId = typeof body.session === 'string' ? body.session : ''
        const once = body.once === true
        const req = await deps.request(sessionId)
        if (!req) return json({ error: 'Заявка не найдена' }, 404)
        const linked = await infoJiraLink(req.dir, deps.jiraBase?.())
        if (once && linked?.url) return json({ already: true, jira: linked })
        const settings = deps.store.read()
        const pub = await linkedConfluence(req.dir)
        const lack = missing(settings, !!pub?.url)
        if (lack.length) return json({ error: `Заведение в JIRA не настроено: ${lack.join('; ')}.` }, 409)
        const state = await readShipState(req.dir)
        // Без проекта во «Информации» — прошлый проект заявки или единственный в настройках (по id: команды в одном проекте).
        const wanted = String(body.project ?? '').trim().toUpperCase() || (once ? (state.project ? projectId(state.project) : (settings.projects.length === 1 ? projectId(settings.projects[0]!) : '')) : '')
        const project = settings.projects.find((p) => projectId(p).toUpperCase() === wanted)
        if (!project) return json({ error: 'Выберите проект из списка настроек.' }, 400)
        const current = await progressOf(state)
        if (current && current.status === 'running') return json({ workflowId: state.workflowId, already: true })
        if (once) {
          // Эпик уже заведён (в т. ч. попыткой, упавшей на следующих шагах) — второй не заводим.
          const epic = epicKeyOf(state, current)
          if (epic) return json({ already: true, jira: await linkShippedEpic(req.dir, epic, state.links ?? (current as { links?: [] } | undefined)?.links, deps.jiraBase?.(), deps.who?.(request)) })
        }
        const run = state.runs + 1
        const by = deps.who?.(request)
        let resume = resumeOf(current, projectId(project))
        if (linked) {
          if (!linked.key.startsWith(project.key.toUpperCase() + '-')) return json({ error: 'Выберите проект привязанного эпика.' }, 409)
          if (resume?.vars.epicKey && resume.vars.epicKey !== linked.key) return json({ error: 'В прерванной отгрузке использован другой эпик. Проверьте привязку.' }, 409)
          const createEpic = settings.steps.filter(step => step.tool === 'jira_create_issue' && step.save?.epicKey)
          if (createEpic.length !== 1) return json({ error: 'В настройках укажите один шаг создания эпика с сохранением epicKey.' }, 409)
          resume = { done: [...new Set([...(resume?.done ?? []), createEpic[0]!.id])], vars: { ...resume?.vars, epicKey: linked.key } }
        }
        const ship: JiraShipRequest = {
          taskId: req.taskId, slug: req.slug, sessionId, run, project, steps: settings.steps,
          vars: shipVars({ ...settings.vars, jiraBrowse: settings.vars.jiraBrowse || deps.jiraBase?.() || linked?.url.split('/browse/')[0] || '' }, { taskId: req.taskId, slug: req.slug, title: req.title, project, confluenceUrl: pub!.url, confluenceTitle: pub?.title ?? req.title }),
          ...(resume ? { resume } : {}),
          ...(by ? { by } : {}),
        }
        try {
          const workflowId = await deps.flow.startJira(ship)
          await updateShipState(req.dir, { runs: run, workflowId, project })
          await deps.started?.(ship).catch(() => undefined)
          return json({ workflowId })
        } catch (e) {
          return json({ error: `Не удалось начать заведение: ${(e as Error).message.slice(0, 200)}` }, 503)
        }
      },
    }),
    register({
      path: JIRA_ATTACH_ROUTE, methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: 'Заводить эпик в JIRA может PO или администратор портала.' }, 403)
        const body = (await request.json().catch(() => ({}))) as { session?: unknown }
        const sessionId = typeof body.session === 'string' ? body.session : ''
        const req = await deps.request(sessionId)
        if (!req) return json({ error: 'Заявка не найдена' }, 404)
        const state = await readShipState(req.dir)
        const current = await progressOf(state)
        const epicKey = epicKeyOf(state, current)
        if (!epicKey) return json({ error: 'Прикреплять нечего: эпик ещё не создан.' }, 409)
        const run = current as { links?: JiraShipState['links']; project?: JiraProject } | undefined
        // Что создано к моменту сбоя: ссылки хода (с адресами задач), иначе состояние заявки.
        const links = run?.links ?? state.links ?? []
        const project = state.project ?? run?.project
        const storyKey = links.find((l) => l.label === 'История')?.key
        const at = now()
        await updateShipState(req.dir, { shippedAt: at, ...(project ? { project } : {}), epicKey, ...(storyKey ? { storyKey } : {}), links })
        const jira = await linkShippedEpic(req.dir, epicKey, links, deps.jiraBase?.(), deps.who?.(request))
        await deps.attached?.({ taskId: req.taskId, slug: req.slug, sessionId }, { project: project?.key ?? epicKey.replace(/-\d+$/, ''), links, at }).catch(() => undefined)
        return json({ jira })
      },
    }),
    register({
      path: JIRA_SETTINGS_ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: 'Только администратор портала' }, 403)
        if (request.method === 'GET') return json({ ...deps.store.read(), saved: deps.store.saved(), connected: deps.connected(), defaults: defaultSettings() })
        const { settings, errors } = validateSettings(await request.json().catch(() => ({})))
        if (!settings) return json({ error: errors.join('\n') }, 400)
        const by = deps.who?.(request)
        deps.store.write({ ...settings, changedAt: now(), ...(by ? { by } : {}) })
        console.error(`[customer-form] JIRA: проектов — ${settings.projects.length}, шагов — ${settings.steps.length}`)
        return json({ ...deps.store.read(), saved: true, connected: deps.connected(), defaults: defaultSettings() })
      },
    }),
    register({
      path: JIRA_PROJECTS_ROUTE, methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: 'Только администратор портала' }, 403)
        if (!deps.connected()) return json({ error: 'Подключение к JIRA MCP не настроено: «Настройки → Интеграции» — JIRA_MCP_TOKEN.' }, 409)
        if (!deps.flow.enabled) return json({ error: 'Temporal не настроен (TEMPORAL_ADDRESS).' }, 409)
        try {
          return json({ projects: await deps.flow.jiraProjects() })
        } catch (e) {
          return json({ error: `JIRA MCP не ответил: ${(e as Error).message.slice(0, 200)}` }, 502)
        }
      },
    }),
  ]
}
