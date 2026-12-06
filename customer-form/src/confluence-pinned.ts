/**
 * «Настройки → Интеграции → Confluence»: рекомендуемые страницы-родители для отправки БФТ (ADR-0028, дополнение).
 *
 * Администратор вставляет ссылки на страницы, куда принято класть БФТ. В сайдбаре «Отправить в
 * Confluence» они стоят первыми, над ТОП-5 по смыслу заявки.
 *
 *  GET  customer-form.confluencePinned          — список (только администратору)
 *  POST customer-form.confluencePinned {links}  — сохранить список целиком: ссылки или id страниц
 *
 * Хранилище — `<том данных>/portal-settings/confluence-pinned.json`: адреса и id реальных
 * страниц живут только на сервере, не в репозитории.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ConfluenceSource } from './confluence.js'
import { parsePageRef, type ParentRef, type ParentSuggestion } from './confluence-publish.js'

type Register = (route: { path: string; methods: string[]; requestBody: 'buffered'; fetch(request: Request): Promise<Response> }) => () => void

export const PINNED_ROUTE = '/api/customer-form.confluencePinned'
export const PINNED_REASON = 'рекомендовано в настройках портала'
const MAX_PINNED = 10

export interface PinnedFile { pages: ParentRef[]; changedAt?: string; by?: string }

export class PinnedStore {
  constructor(readonly dir = join(process.env.DSH_HOME ?? '/data', 'portal-settings')) {}

  private get file(): string { return join(this.dir, 'confluence-pinned.json') }

  read(): PinnedFile {
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8')) as PinnedFile
      return { pages: Array.isArray(data.pages) ? data.pages.filter((p) => /^\d{1,20}$/.test(String(p?.id))) : [], ...(data.changedAt ? { changedAt: data.changedAt } : {}), ...(data.by ? { by: data.by } : {}) }
    } catch {
      return { pages: [] }
    }
  }

  write(data: PinnedFile): void {
    mkdirSync(this.dir, { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    renameSync(tmp, this.file)
  }
}

/**
 * Список сайдбара: рекомендуемые — первыми в порядке настроек, затем ТОП по смыслу без повторов.
 * Своя уже опубликованная страница (exclude) в родители не годится и здесь.
 */
export function withPinned(pinned: readonly ParentRef[], top: readonly ParentSuggestion[], exclude: readonly string[] = []): ParentSuggestion[] {
  const skip = new Set(exclude)
  const first: ParentSuggestion[] = []
  for (const p of pinned) {
    if (skip.has(p.id) || first.some((f) => f.id === p.id)) continue
    const merged = top.find((t) => t.id === p.id)
    first.push({ id: p.id, title: merged?.title ?? p.title, ...(p.space ?? merged?.space ? { space: p.space ?? merged?.space } : {}), ...(p.url ?? merged?.url ? { url: p.url ?? merged?.url } : {}), score: merged?.score ?? 0, reasons: [PINNED_REASON, ...(merged?.reasons ?? [])].slice(0, 3), pinned: true })
  }
  const ids = new Set(first.map((f) => f.id))
  return [...first, ...top.filter((t) => !ids.has(t.id))]
}

/** Ссылки из поля настроек → id страниц; короткие ссылки и названия — ошибкой с пояснением. */
export function parsePinnedLinks(links: readonly unknown[]): { refs: Array<{ id: string; url?: string }>; errors: string[] } {
  const refs: Array<{ id: string; url?: string }> = []
  const errors: string[] = []
  for (const raw of links) {
    const text = String(raw ?? '').trim()
    if (!text) continue
    const ref = parsePageRef(text)
    if (ref && 'pageId' in ref) {
      if (!refs.some((r) => r.id === ref.pageId)) refs.push({ id: ref.pageId, ...(/^https?:\/\//i.test(text) ? { url: text } : {}) })
    } else if (ref && 'tiny' in ref) errors.push(`«${text.slice(0, 80)}»: короткая ссылка «Поделиться» не содержит номера страницы — откройте страницу и скопируйте адрес из строки браузера`)
    else errors.push(`«${text.slice(0, 80)}»: это не ссылка на страницу Confluence и не её номер`)
  }
  if (refs.length > MAX_PINNED) errors.push(`Не больше ${MAX_PINNED} рекомендуемых страниц`)
  return { refs, errors }
}

export interface PinnedDeps {
  store: PinnedStore
  isAdmin(request: Request): boolean
  who?(request: Request): string | undefined
  confluence(): ConfluenceSource | undefined
  now?(): string
  /** Список сменился — сбросить кэш подсказок. */
  changed?(): void
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })

export function registerConfluencePinned(register: Register, deps: PinnedDeps): Array<() => void> {
  const now = deps.now ?? (() => new Date().toISOString())
  return [register({
    path: PINNED_ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
    fetch: async (request) => {
      if (!deps.isAdmin(request)) return json({ error: 'Только администратор портала' }, 403)
      if (request.method === 'GET') return json(deps.store.read())
      const body = (await request.json().catch(() => ({}))) as { links?: unknown }
      if (!Array.isArray(body.links)) return json({ error: 'Нужен список ссылок' }, 400)
      const { refs, errors } = parsePinnedLinks(body.links)
      if (errors.length) return json({ error: errors.join('\n') }, 400)
      // Название и пространство — через шлюз чтения; уже сохранённые страницы не перечитываем.
      const before = new Map(deps.store.read().pages.map((p) => [p.id, p]))
      const source = deps.confluence()
      const pages: ParentRef[] = []
      const missing: string[] = []
      for (const r of refs) {
        const known = before.get(r.id)
        if (known && !known.title.startsWith('Страница ')) { pages.push({ ...known, ...(r.url ? { url: r.url } : {}) }); continue }
        const page = source ? await source.readConfluencePage(r.id).catch(() => undefined) : undefined
        if (page) pages.push({ id: r.id, title: page.title, ...(page.space ? { space: page.space } : {}), ...(r.url ?? page.url ? { url: r.url ?? page.url } : {}) })
        else if (source && await source.available().catch(() => false)) missing.push(r.url ?? r.id)
        else pages.push({ id: r.id, title: `Страница ${r.id}`, ...(r.url ? { url: r.url } : {}) })
      }
      if (missing.length) return json({ error: `Страница не найдена или к ней нет доступа: ${missing.join(', ')}` }, 400)
      const by = deps.who?.(request)
      deps.store.write({ pages, changedAt: now(), ...(by ? { by } : {}) })
      deps.changed?.()
      console.error(`[customer-form] Confluence: рекомендуемых страниц — ${pages.length}`)
      return json(deps.store.read())
    },
  })]
}
