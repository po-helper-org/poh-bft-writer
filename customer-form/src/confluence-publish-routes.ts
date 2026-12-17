/**
 * «Отправить в Confluence» (ADR-0028): маршруты портала и клиент workflow ConfluencePublish.
 * Отдельным модулем, чтобы index.ts только подключал его (как «Планирование»).
 *
 *  GET  customer-form.confluenceParents?session=  — ТОП-5 родительских страниц и прошлая отправка
 *  GET  customer-form.confluenceSearch?session=&q= — поиск: название, ссылка, id страницы
 *  POST customer-form.confluencePublish {session, parent} — старт workflow
 *  GET  customer-form.confluenceProgress?session= — ход отправки (query `progress` workflow)
 *  POST customer-form.confluenceAttach {session} — «Прикрепить к заявке» чужую страницу,
 *       о которую споткнулась отправка: ссылка в заявку как у bft_record_publication
 *
 * Поиск и отправка — только PO и администратор (`isAdmin`, как «Отгрузить в прод → JIRA»), иначе 403;
 * родители и ход открыты всем, кто видит заявку: заказчику нужна ссылка на опубликованную страницу.
 *
 * Поиск — через read-only шлюз (ADR-0019, `materials.confluence`); запись — только в
 * активностях workflow (ключ публикации). Ход отправки живёт в Temporal, номер прогона —
 * в confluence-publish.json заявки: перезагрузка страницы продолжает показывать тот же ход.
 */
import { linkedConfluence, recordConfluenceReference } from './request-references.js'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client, Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client'
import { dataConverterFromEnv } from './temporal-codec.js'
import type { ConfluenceHit, ConfluencePage, ConfluenceSource } from './confluence.js'
import { readCustomerPages } from './confluence.js'
import {
  parentQueries, parsePageRef, publishWorkflowId, rankParents, readPublishState, sourcePages, updatePublishState,
  type AncestorInfo, type ParentCandidate, type ParentRef, type ParentSuggestion, type PublishRequest, type PublishState,
} from './confluence-publish.js'
import { withPinned } from './confluence-pinned.js'
import { jiraWorkflowId } from './jira-ship.js'
import { readConfluenceLink } from './request-links.js'

type Register = (route: { path: string; methods: string[]; requestBody: 'buffered'; fetch(request: Request): Promise<Response> }) => () => void

export const PUBLISH_TASK_QUEUE = 'bft-flow'
export const PUBLISH_WORKFLOW_TYPE = 'ConfluencePublish'

/** Ход отправки — копия PublishProgress из bft-flow/src/publish.ts. */
export interface PublishProgress {
  taskId: number
  run: number
  parent: ParentRef
  steps: Array<{ key: string; label: string; status: 'pending' | 'running' | 'done' | 'failed'; detail?: string }>
  status: 'running' | 'done' | 'failed'
  url?: string
  pageId?: string
  error?: string
  warnings: string[]
  startedAt: string
  finishedAt?: string
}

/** Клиент Temporal для отправок: старт и ход. Нет адреса или Temporal недоступен — undefined. */
export class PublishFlow {
  private client?: Promise<Client>
  constructor(
    readonly address = (process.env.TEMPORAL_ADDRESS ?? '').trim(),
    readonly namespace = (process.env.TEMPORAL_NAMESPACE ?? 'bft').trim(),
  ) {}

  get enabled(): boolean { return !!this.address }

  private async connect(): Promise<Client> {
    if (!this.enabled) throw new Error('Temporal не настроен (TEMPORAL_ADDRESS)')
    this.client ??= Connection.connect({ address: this.address, connectTimeout: '5s' }).then((connection) => new Client({ connection, namespace: this.namespace, dataConverter: dataConverterFromEnv(this.namespace) }))
    return this.client.catch((e: Error) => { this.client = undefined; throw new Error(`Temporal недоступен: ${e.message}`) })
  }

  /** Старт прогона; workflow с этим номером уже есть (повтор после потерянного ответа) — тот же id, второй не стартует. */
  async start(req: PublishRequest): Promise<string> {
    const client = await this.connect()
    const workflowId = publishWorkflowId(req.taskId, req.run)
    try {
      await client.workflow.start(PUBLISH_WORKFLOW_TYPE, { workflowId, taskQueue: PUBLISH_TASK_QUEUE, args: [req], workflowIdReusePolicy: 'REJECT_DUPLICATE' })
    } catch (e) {
      if (!(e instanceof WorkflowExecutionAlreadyStartedError)) throw e
    }
    return workflowId
  }

  /** Родители страниц — у исполнителя публикации (workflow ConfluenceLookup, ~1 с); не вышло — пусто. */
  async lookup(ids: string[]): Promise<AncestorInfo[]> {
    if (!ids.length) return []
    const client = await this.connect()
    return client.workflow.execute<(ids: string[]) => Promise<AncestorInfo[]>>('ConfluenceLookup', {
      workflowId: `confluence-lookup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      taskQueue: PUBLISH_TASK_QUEUE, args: [ids], workflowExecutionTimeout: '30 seconds',
    })
  }

  /** Проверка ключа записи у исполнителя публикации (ADR-0030). */
  async check(): Promise<{ ok: boolean; text: string }> {
    const client = await this.connect()
    return client.workflow.execute<() => Promise<{ ok: boolean; text: string }>>('ConfluenceCheck', {
      workflowId: `confluence-check-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      taskQueue: PUBLISH_TASK_QUEUE, args: [], workflowExecutionTimeout: '30 seconds',
    })
  }

  /** «Отгрузить в прод → JIRA» (ADR-0031): старт JiraShip. */
  async startJira(req: { taskId: number; run: number }): Promise<string> {
    const client = await this.connect()
    const workflowId = jiraWorkflowId(req.taskId, req.run)
    await client.workflow.start('JiraShip', { workflowId, taskQueue: PUBLISH_TASK_QUEUE, args: [req], workflowIdReusePolicy: 'REJECT_DUPLICATE' })
    return workflowId
  }

  /** Проекты, видные подключению JIRA MCP (у исполнителя публикации). */
  async jiraProjects(): Promise<Array<{ key: string; name: string }>> {
    const client = await this.connect()
    return client.workflow.execute<() => Promise<Array<{ key: string; name: string }>>>('JiraProjects', {
      workflowId: `jira-projects-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      taskQueue: PUBLISH_TASK_QUEUE, args: [], workflowExecutionTimeout: '45 seconds',
    })
  }

  /** Проверка подключения к JIRA MCP для «Ключи и доступы». */
  async jiraCheck(): Promise<{ ok: boolean; text: string }> {
    const client = await this.connect()
    return client.workflow.execute<() => Promise<{ ok: boolean; text: string }>>('JiraCheck', {
      workflowId: `jira-check-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      taskQueue: PUBLISH_TASK_QUEUE, args: [], workflowExecutionTimeout: '45 seconds',
    })
  }

  /** Ход: query `progress`; workflow ещё не начал шаг или воркер bft-flow недоступен — по describe. */
  async progress<P = PublishProgress>(workflowId: string): Promise<P | { status: 'running' | 'failed' | 'done'; error?: string } | undefined> {
    const client = await this.connect()
    const handle = client.workflow.getHandle(workflowId)
    try {
      return await handle.query<P>('progress')
    } catch (e) {
      const desc = await handle.describe().catch(() => undefined)
      if (!desc) return undefined
      const name = desc.status.name
      if (name === 'RUNNING') return { status: 'running' }
      if (name === 'COMPLETED') return { status: 'done' }
      return { status: 'failed', error: `Отправка остановлена (${name}): ${(e as Error).message.slice(0, 160)}` }
    }
  }
}

export interface PublishRouteDeps {
  /** Заявка по сессии: номер, slug, папка, путь к полному БФТ (готов ли), название. */
  request(sessionId: string): Promise<{ taskId: number; slug: string; dir: string; md: string; ready: boolean; title: string; systems: string[] } | undefined>
  /** Папки всех заявок — для «сюда уже публиковали». */
  root: string
  confluence(): ConfluenceSource | undefined
  /** Адрес Confluence для записи задан (сам ключ — только у исполнителя публикации). */
  configured(): boolean
  flow: PublishFlow
  /** PO или администратор портала: только они ищут страницы и отправляют (заказчик видит ссылку). */
  isAdmin(request: Request): boolean
  who?(request: Request): string | undefined
  /** Отправка началась — запись в хронику цикла заявки. */
  started?(req: PublishRequest): Promise<void>
  /** «Прикрепить к заявке» чужую страницу: комментарий в трекер и запись в хронику цикла. */
  attached?(req: { taskId: number; slug: string; sessionId: string }, page: { url: string; title: string; at: string }): Promise<void>
  /** Рекомендуемые страницы из «Настройки → Интеграции → Confluence» — первыми в списке. */
  pinned?(): ParentRef[]
}

const FORBIDDEN = 'Отправлять в Confluence может PO или администратор портала.'

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

const hitRef = (h: ConfluenceHit | ConfluencePage): ParentRef => {
  const space = 'container' in h ? h.container : 'space' in h ? h.space : undefined
  return { id: h.id, title: h.title, ...(space ? { space } : {}), ...(h.url ? { url: h.url } : {}) }
}

/** Прошлые родители всех заявок портала: id → сколько раз и последний заголовок. */
async function previousParents(root: string): Promise<Map<string, { ref: ParentRef; n: number }>> {
  const out = new Map<string, { ref: ParentRef; n: number }>()
  for (const name of (await readdir(root).catch(() => [] as string[])).sort()) {
    const state = await readPublishState(join(root, name))
    if (!state.parent || !state.publishedAt) continue
    const cur = out.get(state.parent.id)
    out.set(state.parent.id, { ref: state.parent, n: (cur?.n ?? 0) + 1 })
  }
  return out
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))])

export function registerConfluencePublish(register: Register, deps: PublishRouteDeps): Array<() => void> {
  const cache = new Map<string, { at: number; body: { suggestions: ParentSuggestion[]; exclude: string[] } }>()

  const suggestions = async (sessionId: string) => {
    const req = await deps.request(sessionId)
    if (!req) return undefined
    const state = await readPublishState(req.dir)
    const source = deps.confluence()
    const searchable = !!source && await withTimeout(source.available(), 5_000, false)
    const candidates: ParentCandidate[] = []
    for (const [id, p] of await previousParents(deps.root)) {
      for (let i = 0; i < Math.min(p.n, 3); i++) candidates.push({ id, title: p.ref.title, source: 'previous', ...(p.ref.space ? { space: p.ref.space } : {}), ...(p.ref.url ? { url: p.ref.url } : {}) })
    }
    if (state.parent) candidates.push({ ...state.parent, source: 'previous' }, { ...state.parent, source: 'previous' })
    const sourcesMd = await readFile(join(req.dir, 'sources.md'), 'utf8').catch(() => '')
    for (const p of [...sourcePages(sourcesMd), ...(await readCustomerPages(req.dir)).map((p) => ({ id: p.id, title: p.title, url: p.url }))]) {
      candidates.push({ id: p.id, title: p.title, url: p.url, source: 'sources' })
    }
    if (searchable && source) {
      const queries = parentQueries(req.title, req.systems)
      const results = await Promise.all(queries.map((q) => withTimeout(source.searchConfluence(q, 8), 15_000, [] as ConfluenceHit[]).then((hits) => ({ q, hits }))))
      const siblings: ConfluenceHit[] = []
      for (const { q, hits } of results) {
        hits.forEach((h, rank) => {
          if (/^\[?БФТ\]?/i.test(h.title) && h.id !== state.pageId) siblings.push(h)
          else candidates.push({ ...hitRef(h), source: 'search', rank, via: q })
        })
      }
      // Похожий БФТ найден — его родитель и есть «где у вас лежат БФТ». Предков шлюз чтения не
      // отдаёт: спрашиваем исполнителя публикации (у него ключ); нет ключа — без этой подсказки.
      const seen = new Set<string>()
      const uniq = siblings.filter((h) => !seen.has(h.id) && seen.add(h.id)).slice(0, 6)
      const titles = new Map(uniq.map((h) => [h.id, h.title]))
      const ancestors = deps.configured() && deps.flow.enabled ? await withTimeout(deps.flow.lookup(uniq.map((h) => h.id)), 12_000, [] as AncestorInfo[]) : []
      for (const a of ancestors) {
        if (a.parent) candidates.push({ id: a.parent.id, title: a.parent.title, ...(a.space ? { space: a.space } : {}), source: 'sibling', via: titles.get(a.id) ?? '' })
      }
    }
    const top = rankParents(candidates, { limit: 5, ...(state.pageId ? { exclude: [state.pageId] } : {}) })
    return { req, state, searchable, top }
  }

  const resolve = async (q: string): Promise<{ results: ParentRef[]; message?: string }> => {
    const ref = parsePageRef(q)
    if (!ref) return { results: [] }
    if ('tiny' in ref) return { results: [], message: 'Короткая ссылка «Поделиться» не содержит номера страницы. Откройте страницу и скопируйте адрес из строки браузера.' }
    const source = deps.confluence()
    if ('pageId' in ref) {
      const page = source ? await source.readConfluencePage(ref.pageId).then(hitRef, () => undefined) : undefined
      if (page) return { results: [page] }
      return { results: [], message: 'Страница по этой ссылке не найдена или к ней нет доступа.' }
    }
    if (!source || !(await withTimeout(source.available(), 5_000, false))) return { results: [], message: 'Поиск по Confluence сейчас недоступен — вставьте ссылку на страницу.' }
    const query = 'title' in ref ? ref.title : ref.query
    const hits = await withTimeout(source.searchConfluence(query, 10), 15_000, [] as ConfluenceHit[])
    const filtered = 'space' in ref ? hits.filter((h) => h.title.toLowerCase() === ref.title.toLowerCase() && (!h.container || h.container === ref.space)) : hits
    return { results: filtered.map(hitRef), ...(filtered.length ? {} : { message: 'Ничего не нашлось — попробуйте другое название или вставьте ссылку.' }) }
  }

  const progressOf = async (state: PublishState) => {
    if (!state.workflowId) return undefined
    return deps.flow.progress(state.workflowId).catch((e: Error) => ({ status: 'unknown' as const, error: e.message }))
  }

  return [
    register({
      path: '/api/customer-form.confluenceParents', methods: ['GET'], requestBody: 'buffered',
      fetch: async (request) => {
        const sessionId = new URL(request.url).searchParams.get('session') ?? ''
        // Рекомендуемые из настроек подставляются при каждом ответе — кэш их не держит.
        const pin = (body: { suggestions: ParentSuggestion[]; exclude: string[] }) => {
          const { exclude, ...rest } = body
          return json({ ...rest, suggestions: withPinned(deps.pinned?.() ?? [], body.suggestions, exclude) })
        }
        const hit = cache.get(sessionId)
        if (hit && Date.now() - hit.at < 10 * 60_000) return pin(hit.body)
        const got = await suggestions(sessionId)
        if (!got) return json({ error: 'Заявка не найдена' }, 404)
        // Ссылка заявки — и отправки портала, и записи агента/прикрепления (confluence.json).
        const link = await readConfluenceLink(got.req.dir)
        const body = {
          exclude: got.state.pageId ? [got.state.pageId] : [],
          configured: deps.configured() && deps.flow.enabled,
          searchable: got.searchable,
          title: got.req.title,
          current: got.state.parent ?? null,
          published: link ? { url: link.url, at: link.publishedAt } : null,
          suggestions: got.top,
        }
        if (got.searchable) cache.set(sessionId, { at: Date.now(), body })
        return pin(body)
      },
    }),
    register({
      path: '/api/customer-form.confluenceSearch', methods: ['GET'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: FORBIDDEN }, 403)
        const params = new URL(request.url).searchParams
        if (!(await deps.request(params.get('session') ?? ''))) return json({ error: 'Заявка не найдена' }, 404)
        return json(await resolve(params.get('q') ?? ''))
      },
    }),
    register({
      path: '/api/customer-form.confluencePublish', methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: FORBIDDEN }, 403)
        const body = (await request.json().catch(() => ({}))) as { session?: unknown; boundUrl?: unknown; attempt?: unknown; parent?: { id?: unknown; title?: unknown; space?: unknown; url?: unknown } }
        const sessionId = typeof body.session === 'string' ? body.session : ''
        const req = await deps.request(sessionId)
        if (!req) return json({ error: 'Заявка не найдена' }, 404)
        if (!req.ready) return json({ error: 'Полный БФТ ещё не собран — отправлять нечего.' }, 409)
        const linked = (await linkedConfluence(req.dir))?.url ?? ''
        const boundUrl = typeof body.boundUrl === 'string' ? body.boundUrl : ''
        if (Object.hasOwn(body, 'boundUrl') && linked !== boundUrl) return json({ error: 'Привязка изменилась. Проверьте страницу перед отправкой.' }, 409)
        const id = String(body.parent?.id ?? '')
        if (!linked && !/^\d{1,20}$/.test(id)) return json({ error: 'Выберите родительскую страницу.' }, 400)
        if (!deps.configured()) return json({ error: 'Публикация в Confluence не настроена: администратору — задать адрес CONFLUENCE_PUBLISH_URL и ключ CONFLUENCE_PUBLISH_TOKEN.' }, 409)
        if (!deps.flow.enabled) return json({ error: 'Отправка идёт через Temporal, а он не настроен (TEMPORAL_ADDRESS).' }, 409)
        const state = await readPublishState(req.dir)
        // Повтор того же нажатия «Отправить» (ответ на первый POST не дошёл: 502 при выкладке, обрыв) —
        // отправка уже начата этим ключом, вторую не запускаем.
        const attempt = typeof body.attempt === 'string' && /^[\w-]{6,64}$/.test(body.attempt) ? body.attempt : undefined
        if (attempt && state.attempt === attempt && state.workflowId) return json({ workflowId: state.workflowId, already: true })
        const current = await progressOf(state)
        if (current && current.status === 'running') return json({ workflowId: state.workflowId, already: true })
        const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 300) : undefined)
        const parent: ParentRef = { id, title: str(body.parent?.title) ?? `страница ${id}`, ...(str(body.parent?.space) ? { space: str(body.parent?.space)! } : {}), ...(str(body.parent?.url) ? { url: str(body.parent?.url)! } : {}) }
        const run = state.runs + 1
        const by = deps.who?.(request)
        const publish: PublishRequest = { taskId: req.taskId, slug: req.slug, sessionId, parent, run, ...(linked ? { boundUrl: linked } : {}), ...(by ? { by } : {}) }
        try {
          const workflowId = await deps.flow.start(publish)
          // Новая попытка: страница прошлого «столкновения» больше не кандидат на прикрепление.
          await updatePublishState(req.dir, { runs: run, workflowId, duplicate: undefined, ...(attempt ? { attempt } : {}) })
          cache.delete(sessionId)
          await deps.started?.(publish).catch(() => undefined)
          return json({ workflowId })
        } catch (e) {
          return json({ error: `Не удалось начать отправку: ${(e as Error).message.slice(0, 200)}` }, 503)
        }
      },
    }),
    register({
      path: '/api/customer-form.confluenceProgress', methods: ['GET'], requestBody: 'buffered',
      fetch: async (request) => {
        const sessionId = new URL(request.url).searchParams.get('session') ?? ''
        const req = await deps.request(sessionId)
        if (!req) return json({ error: 'Заявка не найдена' }, 404)
        const state = await readPublishState(req.dir)
        const progress = await progressOf(state)
        const link = await readConfluenceLink(req.dir)
        return json({
          workflowId: state.workflowId ?? null,
          published: link ? { url: link.url, at: link.publishedAt } : null,
          parent: state.parent ?? null,
          progress: progress ?? null,
          // Отправка споткнулась о чужую страницу — её можно прикрепить к заявке (кнопка в окне).
          ...(progress?.status === 'failed' && state.duplicate ? { duplicate: state.duplicate } : {}),
        })
      },
    }),
    register({
      path: '/api/customer-form.confluenceAttach', methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: FORBIDDEN }, 403)
        const body = (await request.json().catch(() => ({}))) as { session?: unknown }
        const sessionId = typeof body.session === 'string' ? body.session : ''
        const req = await deps.request(sessionId)
        if (!req) return json({ error: 'Заявка не найдена' }, 404)
        const state = await readPublishState(req.dir)
        const page = state.duplicate
        if (!page) return json({ error: 'Нет страницы, которую можно прикрепить: отправка не спотыкалась о чужую страницу.' }, 409)
        const at = new Date().toISOString()
        // Тот же файл, что пишет MCP bft_record_publication и confluenceFinish: список БФТ и агенты видят ссылку.
        await writeFile(join(req.dir, 'confluence.json'), JSON.stringify({ url: page.url, at, by: deps.who?.(request) ?? 'портал', pageId: page.pageId, title: page.title }), 'utf8')
        // Привязка «Страница Confluence» читает ту же ссылку: поле покажет прикреплённую страницу,
        // а повторная отправка пойдёт по ней (boundUrl) — без нового столкновения.
        await recordConfluenceReference(req.dir, page.url).catch(() => undefined)
        await updatePublishState(req.dir, { duplicate: undefined })
        cache.delete(sessionId)
        await deps.attached?.({ taskId: req.taskId, slug: req.slug, sessionId }, { url: page.url, title: page.title, at }).catch(() => undefined)
        return json({ url: page.url, title: page.title })
      },
    }),
  ]
}
