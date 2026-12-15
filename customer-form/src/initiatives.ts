/**
 * Источники инициатив и воронка разбора (ADR-0033).
 *
 * Было: инициативы для БФТ PO заносил руками. Стало:
 *   1. «Настройки → Источники инициатив»: источники (Google Таблица по ссылке «всем, у кого
 *      есть ссылка») и к каждому — короткий промт, как читать источник; общий промт «моя зона».
 *   2. Синхронизация (по кнопкам «Загрузить» / «Разобрать сейчас» и раз в час): строки источника → инициативы воронки.
 *      Ключ — номер инициативы из первой колонки («INI-019 · …»), без номера — хэш названия.
 *   3. Классификация моделью портала: «относится ли потенциально к моей зоне» —
 *      mine / not_mine / unsure, уверенность и короткое обоснование.
 *   4. Решает PO в разделе «Классификация» («Управление БФТ»): «Inbox» → «В мою команду»
 *      (заявка трекера, дальше — проработка БФТ на старте её воронки; заметка уходит в историю заявки)
 *      или «Не моя зона». Вывод модели — подсказка на карточке, сам он ничего не переносит.
 *   5. Заявка, заведённая вручную (чат портала), тоже встаёт в «Inbox» (registerManual).
 *
 * Хранилище — том данных: настройки `<DSH_HOME>/portal-settings/initiative-sources.json`,
 * воронка `<DSH_HOME>/initiatives/initiatives.json`. Ссылки на таблицы и содержимое
 * инициатив живут только на сервере, не в репозитории.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { TextModel } from './bft-revise.js'
import { allowedHost } from './google.js'

type Register = (route: { path: string; methods: string[]; requestBody: 'buffered'; fetch(request: Request): Promise<Response> }) => () => void

export const SOURCES_ROUTE = '/api/customer-form.initiativeSources'
export const INITIATIVES_ROUTE = '/api/customer-form.initiatives'
export const INITIATIVES_SYNC_ROUTE = '/api/customer-form.initiativesSync'
export const INITIATIVE_DECIDE_ROUTE = '/api/customer-form.initiativeDecide'

const MAX_SOURCES = 10
const MAX_ROWS = 500
/** Сколько инициатив классифицировать за один прогон — расход модели предсказуем. */
export const CLASSIFY_PER_RUN = 40
/** Сессия заявки из воронки: чата у неё нет, как у заявок MCP. */
export const SOURCE_SESSION_PREFIX = 'src-'

export const DEFAULT_SOURCE_PROMPT = [
  'Одна строка — одна инициатива. Первая колонка — «номер · название».',
  'Суть — в колонках «Детали» (проблема, решение) и «Комментарии»; «Team» — команда-владелец,',
  '«БТ» — ссылка на бизнес-требования, «Статус» — где инициатива сейчас.',
].join(' ')

export const DEFAULT_ZONE_PROMPT = 'Опишите зону ответственности: продукт, команды, системы и типы задач, которые вы ведёте; что точно не ваше.'

export interface InitiativeSource {
  id: string
  kind: 'google-sheet'
  /** Ссылка на таблицу, как её копируют из браузера. */
  url: string
  title?: string
  /** Как читать источник: что в колонках, что важно. */
  prompt: string
  enabled: boolean
}

export interface SourcesFile {
  sources: InitiativeSource[]
  /** «Моя зона»: по нему модель решает, относится ли инициатива. */
  zone: string
  changedAt?: string
  by?: string
}

export type Verdict = 'mine' | 'not_mine' | 'unsure'
export type InitiativeStatus = 'new' | 'classified' | 'queued' | 'rejected' | 'failed'

export interface Classification { verdict: Verdict; confidence: number; reason: string; signals: string[]; model: string; at: string }

export interface Initiative {
  key: string
  sourceId: string
  /** Номер из источника: INI-019. */
  ref?: string
  title: string
  /** Строка источника «Колонка: значение» — то, что видит модель. */
  text: string
  /** Ссылка на бизнес-требования или документ, если есть в строке. */
  link?: string
  /** Значимые поля источника для карточки: статус, команда. */
  fields: Record<string, string>
  hash: string
  row: number
  firstSeen: string
  updatedAt: string
  /** Строка пропала из источника. */
  gone?: boolean
  /** Строка изменилась после классификации — классифицируется заново. */
  changed?: boolean
  status: InitiativeStatus
  classification?: Classification
  error?: string
  queued?: { taskId: number; url: string; at: string; by?: string; auto: boolean }
  decided?: { action: 'queue' | 'reject'; by?: string; at: string; note?: string }
  /** Заявка заведена вручную (чат портала): задача трекера уже есть, «В мою команду» её не создаёт. */
  manual?: { taskId: number; url: string; sessionId: string }
}

export interface FunnelFile { items: Initiative[]; deletedKeys?: string[]; lastRun?: RunReport }

export interface RunReport { at: string; finishedAt?: string; by?: string; fetched: number; added: number; changed: number; classified: number; errors: string[] }

/** Что делает прогон: `all` — загрузка и подсказки модели, `load` — только загрузка источников (без модели). */
export type RunMode = 'all' | 'load'

// ————— разбор источника —————

/** Ссылка Google Таблицы → id и лист (gid). */
export function parseSheetUrl(url: string): { id: string; gid: string } | undefined {
  const m = /docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{10,})/.exec(url.trim())
  if (!m) return undefined
  const gid = /[#?&]gid=(\d+)/.exec(url)?.[1] ?? '0'
  return { id: m[1], gid }
}

export const sheetCsvUrl = (ref: { id: string; gid: string }) => `https://docs.google.com/spreadsheets/d/${ref.id}/export?format=csv&gid=${ref.gid}`

/** CSV по RFC 4180: кавычки, "" внутри, переводы строк внутри ячейки. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

const hashOf = (text: string) => createHash('sha1').update(text).digest('hex').slice(0, 12)
const URL_RE = /https?:\/\/[^\s"<>]+/
/** Поля карточки, если такие колонки есть в источнике. */
const CARD_FIELDS = /^(статус|status|team|команда|приоритет|priority|вес|pbv)$/i

/** Строки таблицы → инициативы. Пустые строки и строки без названия пропускаются. */
export function rowsToInitiatives(rows: string[][], sourceId: string, now: string): Initiative[] {
  const [head, ...body] = rows
  if (!head) return []
  const header = head.map((h, i) => h.trim() || `Колонка ${i + 1}`)
  const out: Initiative[] = []
  const seen = new Set<string>()
  body.slice(0, MAX_ROWS).forEach((cells, index) => {
    const first = (cells[0] ?? '').trim()
    if (!first) return
    const ref = /^([A-ZА-Я][A-ZА-Я0-9]*-\d+)\b/.exec(first)?.[1]
    const title = (ref ? first.slice(ref.length).replace(/^\s*[·•:—–-]\s*/, '') : first).split('\n')[0].trim() || first.split('\n')[0]
    const lines: string[] = []
    const fields: Record<string, string> = {}
    let link: string | undefined
    header.forEach((name, i) => {
      const value = (cells[i] ?? '').trim()
      if (!value || (i > 0 && /^false$/i.test(value) && !CARD_FIELDS.test(name))) return
      lines.push(`${name}: ${value}`)
      if (i > 0 && CARD_FIELDS.test(name)) fields[name] = value.slice(0, 80)
      if (!link && i > 0) link = URL_RE.exec(value)?.[0]
    })
    const text = lines.join('\n')
    let key = `${sourceId}:${ref ?? hashOf(title.toLowerCase())}`
    if (seen.has(key)) key = `${key}:${index + 2}`
    seen.add(key)
    out.push({ key, sourceId, ...(ref ? { ref } : {}), title: title.slice(0, 200), text: text.slice(0, 6000), ...(link ? { link } : {}), fields, hash: hashOf(text), row: index + 2, firstSeen: now, updatedAt: now, status: 'new' })
  })
  return out
}

/**
 * Свежие строки источника + воронка. Новые — «new»; изменившиеся, ещё не в очереди и не
 * отклонённые руками, — классифицировать заново; пропавшие из источника — «gone», не удаляем:
 * решения PO и ссылки на заявки остаются.
 */
export function mergeInitiatives(existing: readonly Initiative[], fresh: readonly Initiative[], sourceId: string, now: string): { items: Initiative[]; added: number; changed: number } {
  const byKey = new Map(fresh.map((f) => [f.key, f]))
  let added = 0
  let changed = 0
  const items: Initiative[] = []
  for (const old of existing) {
    if (old.sourceId !== sourceId) { items.push(old); continue }
    const next = byKey.get(old.key)
    if (!next) { items.push(old.gone ? old : { ...old, gone: true, updatedAt: now }); continue }
    byKey.delete(old.key)
    const base = { ...old, title: next.title, text: next.text, fields: next.fields, row: next.row, ...(next.link ? { link: next.link } : {}) }
    delete (base as Partial<Initiative>).gone
    if (old.hash === next.hash) { items.push(old.gone ? { ...base, updatedAt: now } : base); continue }
    changed++
    const settled = old.status === 'queued' || old.decided
    items.push({ ...base, hash: next.hash, updatedAt: now, ...(settled ? { changed: true } : { status: 'new' as const, changed: true }) })
  }
  for (const f of byKey.values()) { added++; items.push(f) }
  return { items, added, changed }
}

// ————— классификация —————

export function classifyPrompt(zone: string, sourcePrompt: string, item: Pick<Initiative, 'ref' | 'title' | 'text'>): { system: string; user: string } {
  return {
    system: [
      'Ты — классификатор входящих инициатив для продуктовой команды, которая пишет бизнес-функциональные требования (БФТ).',
      'Задача: решить, относится ли инициатива ПОТЕНЦИАЛЬНО к зоне ответственности команды. Это первичный фильтр, а не оценка ценности.',
      'mine — по описанию это задача зоны (её продукт, системы, пользователи), даже если деталей мало;',
      'not_mine — явно чужая зона (другая команда, другой продукт, чисто инфраструктура вне зоны);',
      'unsure — признаков мало или они противоречат друг другу.',
      'Опирайся только на текст инициативы и описание зоны, факты не выдумывай.',
      'Ответ — только JSON без пояснений вокруг: {"verdict":"mine|not_mine|unsure","confidence":0.0-1.0,"reason":"1–2 предложения по-русски: почему","signals":["короткие признаки из текста"]}',
    ].join('\n'),
    user: [
      '## Зона ответственности команды', zone.trim() || '(не описана — отвечай unsure)', '',
      '## Как читать источник', sourcePrompt.trim() || DEFAULT_SOURCE_PROMPT, '',
      `## Инициатива${item.ref ? ` ${item.ref}` : ''}: ${item.title}`, item.text,
    ].join('\n'),
  }
}

/** Ответ модели → классификация; без JSON или с чужим вердиктом — ошибка. */
export function parseClassification(reply: string, model: string, at: string): Classification {
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('модель ответила не JSON')
  const raw = JSON.parse(reply.slice(start, end + 1)) as { verdict?: unknown; confidence?: unknown; reason?: unknown; signals?: unknown }
  const verdict = raw.verdict === 'mine' || raw.verdict === 'not_mine' || raw.verdict === 'unsure' ? raw.verdict : undefined
  if (!verdict) throw new Error(`непонятный вердикт: ${String(raw.verdict).slice(0, 40)}`)
  const c = Number(raw.confidence)
  const confidence = Number.isFinite(c) ? Math.max(0, Math.min(1, c > 1 ? c / 100 : c)) : 0.5
  const signals = Array.isArray(raw.signals) ? raw.signals.map((s) => String(s).slice(0, 80)).filter(Boolean).slice(0, 5) : []
  return { verdict, confidence, reason: String(raw.reason ?? '').trim().slice(0, 400), signals, model, at }
}

/** Текст заявки трекера: первая строка — название, дальше — строка источника и вывод классификации. */
export function enqueueText(item: Initiative, source: InitiativeSource | undefined): string {
  const c = item.classification
  return [
    `${item.ref ? `${item.ref} · ` : ''}${item.title}`,
    '',
    `Источник: ${source?.title || 'таблица инициатив'}, строка ${item.row}${source?.url ? ` — ${source.url}` : ''}`,
    ...(c ? [`Классификация: ${c.verdict === 'mine' ? 'моя зона' : c.verdict === 'unsure' ? 'не уверен' : 'не моя зона'} (${Math.round(c.confidence * 100)}%) — ${c.reason}`] : []),
    '',
    item.text,
  ].join('\n')
}

export const sessionOfInitiative = (key: string) => `${SOURCE_SESSION_PREFIX}${hashOf(key)}`

/** Запись в историю заявки: куда перенесли, кто и заметка PO. */
export function noteText(lane: string, note: string | undefined, by: string | undefined): string {
  const text = (note ?? '').trim().slice(0, 1000)
  return `Классификация: «${lane}»${by ? ` (${by})` : ''}${text ? ` — ${text}` : ''}`
}

/** Заявка, заведённая вручную (чат портала): встаёт в «Inbox» классификации; повтор — без дубля. */
export function registerManual(store: FunnelStore, req: { taskId: number; url: string; sessionId: string; text: string; at: string }): boolean {
  if (req.sessionId.startsWith(SOURCE_SESSION_PREFIX)) return false
  const data = store.read()
  const key = `manual:${req.taskId}`
  if (data.deletedKeys?.includes(key) || data.items.some((i) => i.key === key)) return false
  const lines = req.text.trim().split('\n')
  const title = (lines[0] ?? '').trim().slice(0, 200) || `Заявка #${req.taskId}`
  const text = req.text.trim().slice(0, 6000) || title
  data.items.push({
    key, sourceId: 'manual', title, text, fields: {}, hash: hashOf(text), row: 0, firstSeen: req.at, updatedAt: req.at,
    status: 'new', manual: { taskId: req.taskId, url: req.url, sessionId: req.sessionId },
  })
  store.write(data)
  return true
}

// ————— хранилище —————

function readJson<T>(file: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T } catch { return fallback }
}
function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8')
  renameSync(tmp, file)
}

export class SourcesStore {
  constructor(readonly file = join(process.env.DSH_HOME ?? '/data', 'portal-settings', 'initiative-sources.json')) {}
  read(): SourcesFile {
    const d = readJson<Partial<SourcesFile>>(this.file, {})
    return {
      sources: Array.isArray(d.sources) ? d.sources.filter((s) => s && typeof s.url === 'string') : [],
      zone: typeof d.zone === 'string' ? d.zone : '',
      ...(d.changedAt ? { changedAt: d.changedAt } : {}),
      ...(d.by ? { by: d.by } : {}),
    }
  }
  write(data: SourcesFile): void { writeJson(this.file, data) }
}

export class FunnelStore {
  constructor(readonly file = join(process.env.DSH_HOME ?? '/data', 'initiatives', 'initiatives.json')) {}
  read(): FunnelFile {
    const d = readJson<Partial<FunnelFile>>(this.file, {})
    return { ...(Array.isArray(d.deletedKeys) ? { deletedKeys: d.deletedKeys } : {}), items: Array.isArray(d.items) ? d.items : [], ...(d.lastRun ? { lastRun: d.lastRun } : {}) }
  }
  write(data: FunnelFile): void { writeJson(this.file, data) }
}

/** Тело POST настроек → проверенные настройки или ошибки по-русски. */
export function parseSourcesBody(body: unknown, before: SourcesFile): { value?: Omit<SourcesFile, 'changedAt' | 'by'>; errors: string[] } {
  const b = (body ?? {}) as { sources?: unknown; zone?: unknown }
  const errors: string[] = []
  if (!Array.isArray(b.sources)) return { errors: ['Нужен список источников'] }
  if (b.sources.length > MAX_SOURCES) errors.push(`Не больше ${MAX_SOURCES} источников`)
  const sources: InitiativeSource[] = []
  b.sources.forEach((raw, i) => {
    const s = (raw ?? {}) as Partial<InitiativeSource>
    const url = String(s.url ?? '').trim()
    if (!url) return
    if (!parseSheetUrl(url)) { errors.push(`Источник ${i + 1}: это не ссылка на Google Таблицу (docs.google.com/spreadsheets/d/…)`); return }
    const known = before.sources.find((x) => x.id === s.id) ?? before.sources.find((x) => x.url === url)
    sources.push({
      id: known?.id ?? `s${hashOf(`${url}:${Date.now()}:${i}`).slice(0, 8)}`,
      kind: 'google-sheet', url,
      ...(String(s.title ?? '').trim() ? { title: String(s.title).trim().slice(0, 80) } : {}),
      prompt: String(s.prompt ?? '').trim().slice(0, 2000),
      enabled: s.enabled !== false,
    })
  })
  return {
    errors,
    value: {
      sources,
      zone: String(b.zone ?? '').trim().slice(0, 4000),
    },
  }
}

// ————— воронка —————

export type FetchLike = (url: string, init: { redirect: 'manual'; signal?: AbortSignal }) => Promise<Response>

/** Открытый CSV-экспорт Google: редиректы — вручную и только на хосты Google (как google.ts). */
export async function fetchSheetCsv(url: string, fetchImpl: FetchLike, signal?: AbortSignal): Promise<string> {
  const ref = parseSheetUrl(url)
  if (!ref) throw new Error('не ссылка на Google Таблицу')
  let next = sheetCsvUrl(ref)
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetchImpl(next, { redirect: 'manual', ...(signal ? { signal } : {}) })
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) throw new Error(`Google: редирект без адреса (${res.status})`)
      const target = new URL(loc, next)
      if (target.hostname === 'accounts.google.com') throw new Error('таблица закрыта: откройте доступ «всем, у кого есть ссылка» (просмотр)')
      if (!allowedHost(target.hostname)) throw new Error(`Google увёл на чужой адрес: ${target.hostname}`)
      next = target.toString()
      continue
    }
    if (res.status === 401 || res.status === 403) throw new Error('таблица закрыта: откройте доступ «всем, у кого есть ссылка» (просмотр)')
    if (!res.ok) throw new Error(`Google ответил ${res.status}`)
    const text = await res.text()
    if (/^\s*<(!doctype|html)/i.test(text)) throw new Error('Google вернул страницу вместо таблицы: проверьте доступ по ссылке')
    return text
  }
  throw new Error('Google: слишком много редиректов')
}

export interface FunnelDeps {
  sources: SourcesStore
  funnel: FunnelStore
  fetch: FetchLike
  /** Модель классификации (быстрая модель портала) и запасная. */
  model(): { main: TextModel; fallback?: TextModel } | undefined
  /** Заявка в очередь «Входящие запросы»: существующая для сессии или новая. */
  enqueue(sessionId: string, text: string): Promise<{ taskId: number; url: string }>
  /** Заметка в историю заявки (хроника портала). Нет заявки с хроникой — не обязательна. */
  history?(sessionId: string, taskId: number, text: string, eventId: string): Promise<void>
  now?(): string
  log?(line: string): void
}

export class InitiativeFunnel {
  running = false
  phase = ''
  private readonly now: () => string
  constructor(readonly deps: FunnelDeps) { this.now = deps.now ?? (() => new Date().toISOString()) }

  status() { return { running: this.running, phase: this.phase } }

  /**
   * Прогон: синхронизация включённых источников → подсказки модели для новых.
   * `load` («Загрузить») — только первая половина: все инициативы источника попадают в воронку
   * (новые — в «Inbox», изменившиеся — на повторный разбор, пропавшие — «gone»), модель не вызывается.
   */
  async run(by?: string, mode: RunMode | { key: string } = 'all'): Promise<RunReport> {
    if (this.running) throw new Error('разбор уже идёт')
    this.running = true
    const report: RunReport = { at: this.now(), ...(by ? { by } : {}), fetched: 0, added: 0, changed: 0, classified: 0, errors: [] }
    try {
      const cfg = this.deps.sources.read()
      const sources = typeof mode === 'object' ? [] : cfg.sources.filter(s => s.enabled)
      for (const source of sources) {
        this.phase = `читаю ${source.title || 'таблицу'}`
        try {
          const rows = parseCsv(await fetchSheetCsv(source.url, this.deps.fetch, AbortSignal.timeout(60_000)))
          const fresh = rowsToInitiatives(rows, source.id, this.now())
          report.fetched += fresh.length
          const data = this.deps.funnel.read()
          const merged = mergeInitiatives(data.items, fresh.filter(item => !data.deletedKeys?.includes(item.key)), source.id, this.now())
          report.added += merged.added
          report.changed += merged.changed
          this.deps.funnel.write({ ...data, items: merged.items })
        } catch (e) {
          report.errors.push(`${source.title || source.url}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (mode !== 'load') report.classified = await this.classifyPending(cfg, report, typeof mode === 'object' ? mode.key : undefined)
    } finally {
      report.finishedAt = this.now()
      const data = this.deps.funnel.read()
      this.deps.funnel.write({ ...data, lastRun: report })
      this.running = false
      this.phase = ''
      this.deps.log?.(`инициативы${mode === 'load' ? ' (загрузка)' : ''}: прочитано ${report.fetched}, новых ${report.added}, изменилось ${report.changed}, классифицировано ${report.classified}${report.errors.length ? `, ошибок ${report.errors.length}` : ''}`)
    }
    return report
  }

  private async classifyPending(cfg: SourcesFile, report: RunReport, key?: string): Promise<number> {
    const models = this.deps.model()
    const eligible = this.deps.funnel.read().items.filter(i => !i.gone && !i.decided && !i.queued)
    const pending = key ? eligible.filter(i => i.key === key) : eligible.filter(i => i.status === 'new' || i.status === 'failed').slice(0, CLASSIFY_PER_RUN)
    if (key && !pending.length) report.errors.push('Инициатива отсутствует или по ней уже принято решение')
    if (!pending.length) return 0
    if (!models) { report.errors.push('модель портала не готова — классификация в следующий раз'); return 0 }
    let done = 0
    for (const item of pending) {
      this.phase = `классифицирую ${done + 1} из ${pending.length}`
      const source = cfg.sources.find((s) => s.id === item.sourceId)
      const prompt = classifyPrompt(cfg.zone, source?.prompt ?? '', item)
      let result: Classification | undefined
      let error = ''
      for (const m of [models.main, models.fallback].filter((x): x is TextModel => !!x)) {
        try {
          result = parseClassification(await m.complete(prompt, AbortSignal.timeout(120_000), () => undefined), m.label, this.now())
          break
        } catch (e) { error = e instanceof Error ? e.message : String(e) }
      }
      const current = this.deps.funnel.read().items.find(i => i.key === item.key)
      if (!current || current.gone || current.decided || current.queued || current.hash !== item.hash) continue
      this.update(item.key, (cur) => result
        ? { ...cur, status: 'classified', classification: result, changed: false, error: undefined }
        : { ...cur, status: 'failed', error: error.slice(0, 300) })
      if (result) done++
      else report.errors.push(`${item.ref ?? item.title}: ${error.slice(0, 160)}`)
    }
    return done
  }

  /**
   * «В мою команду»: заявка трекера (заведённая вручную — уже есть, из источника — новая во «Входящих»),
   * заметка PO — в историю заявки. Повтор — та же заявка (сессия по ключу). Саму проработку БФТ
   * на старте её воронки заводит «Управление БФТ» (bft-manager.intake) по номеру заявки.
   */
  private readonly queuing = new Set<string>()

  remove(key: string): void {
    const data = this.deps.funnel.read()
    if (data.deletedKeys?.includes(key)) return
    if (this.queuing.has(key)) throw new Error('Инициатива переносится в команду. Дождитесь окончания переноса.')
    if (!data.items.some(item => item.key === key)) throw new Error('Инициатива не найдена')
    this.deps.funnel.write({
      ...data, items: data.items.filter(item => item.key !== key), deletedKeys: [...(data.deletedKeys ?? []), key],
    })
  }

  async queue(key: string, by?: string, note?: string): Promise<Initiative> {
    if (this.queuing.has(key)) throw new Error('Перенос инициативы уже выполняется')
    this.queuing.add(key)
    try { return await this.queueItem(key, by, note) }
    finally { this.queuing.delete(key) }
  }

  private async queueItem(key: string, by?: string, note?: string): Promise<Initiative> {
    const item = this.deps.funnel.read().items.find((i) => i.key === key)
    if (!item) throw new Error('инициатива не найдена')
    if (item.queued) return item
    const source = this.deps.sources.read().sources.find((s) => s.id === item.sourceId)
    const sessionId = item.manual?.sessionId ?? sessionOfInitiative(key)
    const ticket = item.manual ?? await this.deps.enqueue(sessionId, enqueueText(item, source))
    const text = noteText('В мою команду', note, by)
    await this.deps.history?.(sessionId, ticket.taskId, text, `team:${hashOf(`${key}:${this.now()}`)}`).catch(() => undefined)
    return this.update(key, (cur) => ({
      ...cur, status: 'queued',
      queued: { taskId: ticket.taskId, url: ticket.url, at: this.now(), ...(by ? { by } : {}), auto: false },
      decided: { action: 'queue' as const, ...(by ? { by } : {}), at: this.now(), ...(note?.trim() ? { note: note.trim().slice(0, 1000) } : {}) },
    }))
  }

  /** «Не моя зона» руками: из повторной классификации выходит. Заметка — в историю заявки, если она уже есть. */
  async reject(key: string, by?: string, note?: string): Promise<Initiative> {
    const cur = this.deps.funnel.read().items.find((i) => i.key === key)
    if (!cur) throw new Error('инициатива не найдена')
    if (cur.queued) throw new Error('уже в команде — заявку закройте на доске')
    if (cur.manual) await this.deps.history?.(cur.manual.sessionId, cur.manual.taskId, noteText('Не моя зона', note, by), `reject:${hashOf(`${key}:${this.now()}`)}`).catch(() => undefined)
    return this.update(key, (c) => ({ ...c, status: 'rejected', decided: { action: 'reject', ...(by ? { by } : {}), at: this.now(), ...(note?.trim() ? { note: note.trim().slice(0, 1000) } : {}) } }))
  }

  /** Классифицировать заново: решение PO снимается. */
  reclassify(key: string): Initiative {
    return this.update(key, (cur) => {
      if (cur.queued) throw new Error('уже в команде')
      const next: Initiative = { ...cur, status: 'new' }
      delete next.decided
      delete next.error
      return next
    })
  }

  private update(key: string, fn: (cur: Initiative) => Initiative): Initiative {
    const data = this.deps.funnel.read()
    const i = data.items.findIndex((x) => x.key === key)
    if (i < 0) throw new Error('инициатива не найдена')
    const next = fn(data.items[i])
    data.items[i] = next
    this.deps.funnel.write(data)
    return next
  }
}

// ————— маршруты —————

export interface RoutesDeps {
  funnel: InitiativeFunnel
  isAdmin(request: Request): boolean
  deleteCard?(kind: 'requests' | 'bft', id: number): Promise<void>
  who?(request: Request): string | undefined
  now?(): string
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const ADMIN_ONLY = 'Только администратор портала'

/** Источник наружу: без изменений — ссылку видит только администратор, как и всё здесь. */
export function registerInitiatives(register: Register, deps: RoutesDeps): Array<() => void> {
  const now = deps.now ?? (() => new Date().toISOString())
  const { funnel } = deps
  const store = funnel.deps.sources
  const view = () => {
    const data = funnel.deps.funnel.read()
    const cfg = store.read()
    return {
      ...funnel.status(),
      lastRun: data.lastRun ?? null,
      sources: cfg.sources.map((s) => ({ id: s.id, title: s.title ?? '', url: s.url, enabled: s.enabled })),
      configured: cfg.sources.some((s) => s.enabled),
      items: data.items,
    }
  }
  return [
    register({
      path: '/api/customer-form.deleteCard', methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request) || request.headers.get('x-bft-request') !== '1') return json({ error: ADMIN_ONLY }, 403)
        const body = await request.json().catch(() => null) as { kind?: unknown; taskId?: unknown } | null
        if (!body || (body.kind !== 'requests' && body.kind !== 'bft') || typeof body.taskId !== 'number' || !Number.isSafeInteger(body.taskId) || body.taskId < 1) {
          return json({ error: 'Нужны доска и номер карточки' }, 400)
        }
        if (!deps.deleteCard) return json({ error: 'Доска недоступна' }, 503)
        try {
          await deps.deleteCard(body.kind, body.taskId)
          return json({ deleted: body.taskId })
        } catch (error) {
          return json({ error: error instanceof Error ? error.message : 'Не удалось удалить карточку' }, 409)
        }
      },
    }),
    register({
      path: SOURCES_ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: ADMIN_ONLY }, 403)
        if (request.method === 'GET') return json({ ...store.read(), defaults: { prompt: DEFAULT_SOURCE_PROMPT, zone: DEFAULT_ZONE_PROMPT } })
        const before = store.read()
        const { value, errors } = parseSourcesBody(await request.json().catch(() => ({})), before)
        if (errors.length || !value) return json({ error: errors.join('\n') }, 400)
        const by = deps.who?.(request)
        store.write({ ...value, changedAt: now(), ...(by ? { by } : {}) })
        return json({ ...store.read(), defaults: { prompt: DEFAULT_SOURCE_PROMPT, zone: DEFAULT_ZONE_PROMPT } })
      },
    }),
    register({
      path: INITIATIVES_ROUTE, methods: ['GET'], requestBody: 'buffered',
      fetch: async (request) => (deps.isAdmin(request) ? json(view()) : json({ error: ADMIN_ONLY }, 403)),
    }),
    register({
      path: INITIATIVES_SYNC_ROUTE, methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: ADMIN_ONLY }, 403)
        if (funnel.running) return json(view())
        const body = (await request.json().catch(() => ({}))) as { mode?: unknown }
        // «Загрузить» — только источники; без тела («Разобрать сейчас», настройки) — загрузка и подсказки модели.
        const mode: RunMode = body.mode === 'load' ? 'load' : 'all'
        // Прогон долгий (модель на каждую инициативу) — отвечаем сразу, ход виден по опросу.
        void funnel.run(deps.who?.(request), mode).catch(() => undefined)
        return json(view(), 202)
      },
    }),
    register({
      path: INITIATIVE_DECIDE_ROUTE, methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        if (!deps.isAdmin(request)) return json({ error: ADMIN_ONLY }, 403)
        const body = (await request.json().catch(() => ({}))) as { key?: unknown; action?: unknown; note?: unknown }
        const key = String(body.key ?? '')
        const by = deps.who?.(request)
        try {
          const note = typeof body.note === 'string' ? body.note : undefined
          if (body.action === 'delete') {
            if (request.headers.get('x-bft-request') !== '1') return json({ error: 'Запрос должен прийти со страницы портала' }, 403)
            funnel.remove(key)
          } else if (body.action === 'queue') await funnel.queue(key, by, note)
          else if (body.action === 'reject') await funnel.reject(key, by, note)
          else if (body.action === 'reclassify') { funnel.reclassify(key); if (!funnel.running) void funnel.run(by).catch(() => undefined) }
          else return json({ error: 'Действие: queue, reject или reclassify' }, 400)
        } catch (e) {
          return json({ error: e instanceof Error ? e.message : String(e) }, 400)
        }
        return json(view())
      },
    }),
  ]
}
