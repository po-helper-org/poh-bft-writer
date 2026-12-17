/**
 * ИИ-агент правок полного БФТ (ADR-0021): замечания PO со страницы документа →
 * точечные правки «найти → заменить» → те же проверки, что у сборки
 * (bft-lint.py и проверки портала) → страница ревью. Документ не пересобирается
 * целиком: модель меняет только то, о чём замечание, остальное — слово в слово.
 *
 * Проверка — относительно исходного документа: правка не должна добавить
 * ошибку, которой не было; старые замечания проверок правку не валят.
 * Перед записью — копия прежней версии (откат одной кнопкой). Журнал правок —
 * revisions.json в папке заявки; он же уходит в контекст следующей полной
 * сборки, чтобы правки PO не потерялись при пересборке по ответам формы.
 */
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { anchorOf, deepFiles, generate, goldenCanon, lintDoc, python, readDeepState, readIntake, RULES, saveDeepState, type DeepRoute, type LlmLike, type QualityFinding } from './bft-deep.js'
import type { FastFiles } from './bft-fast.js'
import { check, checkContext, formatFinding, scrubIds } from './canon-check.js'
import { CANON_ID, ID_RE, parseCanon, renderRow, splitRow } from './canon-table.js'
import { canonOf } from './forms.js'
import { changedBlocks } from './doc-sections.js'
import { collectQuestions } from './questions.js'
import type { RemarkOrigin } from './form-remarks.js'
import { balanceMessage, isBalanceError, type ProviderHealth } from './provider-health.js'

/** ref — метка замечания на странице (ts комментария): по ней страница закрывает внесённое. */
export interface Remark { section: string; quote?: string; text: string; ref?: string }
export type RemarkStatus = 'applied' | 'already' | 'question' | 'skipped'
export interface RemarkResult { n: number; status: RemarkStatus; note: string }
export type RevisionStage = 'queued' | 'writing' | 'checking' | 'ready' | 'failed'
/** revise — локальная правка по одному замечанию; review — полное ревью согласованности; undo — откат. */
export type RevisionKind = 'revise' | 'undo' | 'review'

export type RevisionMode = 'fast' | 'deep'

export interface Revision {
  mode?: RevisionMode
  id: string
  kind: RevisionKind
  at: string
  author?: string
  remarks: Remark[]
  stage: RevisionStage
  /** Ход работы для живой ленты: сколько знаков написала модель, какой круг правок. */
  progress?: { chars: number; round: number; note?: string }
  results?: RemarkResult[]
  /** Сколько правок «найти → заменить» внесено. */
  edits?: number
  error?: string
  finishedAt?: string
  /** Копия документа до правки — revisions/<id>.md (откат). */
  backup?: string
  /** Откат: какую правку отменили. */
  undoOf?: string
  /** Внесённые замены (найдено → стало): откат правки, поверх которой легли другие. */
  changes?: Edit[]
  /** Изменённые разделы страницы (id h2) — для точечной перерисовки; нет — перезагрузить страницу. */
  sections?: string[]
  /** Какая модель правила (подпись в колонке). */
  model?: string
  /** Что видела модель: раздел(ы) или весь документ. */
  scope?: string
  /** Пометка для колонки: например, у основной модели закончился баланс и правила запасная. */
  notice?: string
  /** Замечание пришло ответом формы вопросов (ADR-0027): подпись и ссылка на вопрос в колонке. */
  origin?: RemarkOrigin
}

export const REVISE_LIMITS = { remarks: 30, text: 2000, quote: 500, section: 200, author: 120, ref: 64, history: 200 }

/** Замечания из запроса: обрезка, лимиты; ошибка — строкой. */
export function normalizeRemarks(raw: unknown): Remark[] | string {
  if (!Array.isArray(raw) || !raw.length) return 'нет замечаний'
  if (raw.length > REVISE_LIMITS.remarks) return `не больше ${REVISE_LIMITS.remarks} замечаний за раз`
  const out: Remark[] = []
  for (const item of raw) {
    const r = item as { section?: unknown; quote?: unknown; text?: unknown }
    const text = typeof r?.text === 'string' ? r.text.trim() : ''
    if (!text) continue
    if (text.length > REVISE_LIMITS.text) return `замечание длиннее ${REVISE_LIMITS.text} знаков`
    const section = typeof r.section === 'string' ? r.section.trim().slice(0, REVISE_LIMITS.section) : ''
    const quote = typeof r.quote === 'string' ? r.quote.trim().slice(0, REVISE_LIMITS.quote) : ''
    const ref = typeof (r as { ref?: unknown }).ref === 'string' || typeof (r as { ref?: unknown }).ref === 'number'
      ? String((r as { ref: string | number }).ref).slice(0, REVISE_LIMITS.ref) : ''
    out.push({ section: section || 'Документ', ...(quote ? { quote } : {}), text, ...(ref ? { ref } : {}) })
  }
  return out.length ? out : 'нет замечаний'
}

const REVISE_SYSTEM = `Ты — аналитик, который правит готовый полный БФТ по замечаниям PO. Документ уже прошёл проверку шаблона — сохрани его форму.

Как отвечать — ТОЛЬКО блоками правок и отчётом, без пересказа документа:

@@@ ПРАВКА
<<<
точный фрагмент документа, который меняешь (дословно, с теми же символами | и пробелами; целые строки)
===
новый текст этого фрагмента
>>>

…столько блоков, сколько нужно. Фрагмент должен встречаться в документе ровно один раз — бери строку таблицы или абзац целиком. Вставка новой строки — правкой соседней строки (старая строка + новая). Удаление — пустой новый текст.

@@@ ОТЧЁТ
[{"n": 1, "status": "applied", "note": "что сделано, коротко"}, …]

status: applied — внесено; already — в документе уже так; question — оформлено открытым вопросом; skipped — не внесено (объясни в note).

Правила правки:
- Меняй только то, о чём замечание. Остальной текст, таблицы, ID, заголовки и ссылки — не трогай.
- Замечание PO — источник факта наравне со словами заказчика: «подтверждаю» к [УТОЧНИТЬ] — убери маркер и оставь утверждение; ответ на вопрос — впиши его вместо маркера.
- «Открытый вопрос» в замечании — маркер [УТОЧНИТЬ у {адресат}: {вопрос}?] в той ячейке или строке, к которой он относится; адресат — из замечания, иначе тот, кто может ответить (заказчик, команда, PO).
- «Убрать» — удали фрагмент; если это ячейка таблицы, оставь ячейку с короткой формулировкой или «—», число колонок не меняй.
- Убрать требование (строку с ID: ФТ-5, ПТ-2…) — удали его строку целиком. Номера остальных требований НЕ меняй (ФТ-6 остаётся ФТ-6, без перенумерации). Ссылки на удалённый ID в других разделах («Связанные», «(см. …)», «Якоря истины») агент уберёт сам — их не трогай. Другие требования не удаляй, если замечание о них не говорит.
- Риски — строками таблицы «Риски» (риск | вероятность | влияние | митигация). Риск, названный PO, — законная строка: название риска — словами замечания PO (основа для проверки «слова PO»), без ссылки на находку. Вероятность и влияние — только с источником («подтверждено {кем} {дата}») или [УТОЧНИТЬ у PO: …?]; сам не оценивай. Не переноси риск PO в «Зависимости» и не сворачивай раздел.
- Не выдумывай фактов сверх замечания. В ячейках — одна короткая формулировка, без HTML и эмодзи.

Правила канона, по которым собран документ (для справки — форма разделов и маркеров):
${RULES}`

/** Документ без frontmatter — то, что видит модель. */
export function bodyOf(doc: string): string {
  const fm = /^---\n[\s\S]*?\n---\n/.exec(doc)
  return fm ? doc.slice(fm[0].length) : doc
}

export function revisePrompt(doc: string, remarks: readonly Remark[], retry?: RetryFeedback): { system: string; user: string } {
  const list = remarks.map((r, i) => `${i + 1}. [${r.section}]${r.quote ? ` (по фрагменту: «${r.quote}»)` : ''} ${r.text}`).join('\n')
  const parts = [`Замечания PO (номер — для отчёта):\n${list}`, `Документ (текущая версия):\n\n${bodyOf(doc)}`]
  if (retry) parts.push(retryText(retry))
  return { system: REVISE_SYSTEM, user: parts.join('\n\n') }
}

export interface Edit { find: string; replace: string }

/** Раздел `##` документа: заголовок и границы в тексте (с frontmatter); шапка — title ''. */
export interface MdSection { title: string; start: number; end: number }

/** Разделы `##` по порядку (заголовки внутри ``` не считаются). */
export function mdSections(doc: string): MdSection[] {
  const fm = /^---\n[\s\S]*?\n---\n/.exec(doc)
  const from = fm ? fm[0].length : 0
  const out: MdSection[] = [{ title: '', start: from, end: doc.length }]
  let fence = false
  let at = from
  for (const line of doc.slice(from).split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const m = !fence && /^## (.+?)\s*$/.exec(line)
    if (m) {
      out[out.length - 1]!.end = at
      out.push({ title: m[1]!, start: at, end: doc.length })
    }
    at += line.length + 1
  }
  out[out.length - 1]!.end = doc.length
  return out
}

const plain = (s: string) => s.toLowerCase().replace(/[*_`#\[\]]/g, '').replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * Где править замечание: раздел из `[Раздел · ФТ-2]` со страницы; нет раздела
 * («Документ») или не нашёлся — разделы, где встречается цитата или ID строки;
 * не нашлось ничего — весь документ (пустой список).
 */
export function scopeFor(doc: string, remark: Remark): MdSection[] {
  const sections = mdSections(doc).filter((s) => s.title)
  const [head = '', row = ''] = remark.section.split(' · ').map((x) => x.trim())
  const want = plain(head)
  if (want && want !== 'документ') {
    const exact = sections.filter((s) => plain(s.title) === want)
    if (exact.length === 1) return exact
    const loose = sections.filter((s) => { const t = plain(s.title); return t && (t.includes(want) || want.includes(t)) })
    if (loose.length === 1) return loose
  }
  // Своё указание текстом («В разделе «Риски» добавь…») — раздел, названный в тексте.
  const said = ` ${plain(remark.text)} `
  const named = sections.filter((s) => { const t = plain(s.title); return t.length >= 4 && said.includes(` ${t} `) })
  if (named.length === 1) return named
  const needles = [remark.quote ? squash(remark.quote.replace(/…$/, '')).slice(0, 120) : '', row].filter((x) => x.length >= 3)
  for (const needle of needles) {
    const hits = sections.filter((s) => squash(doc.slice(s.start, s.end)).includes(needle))
    if (hits.length && hits.length <= 2) return hits
  }
  return []
}

/** Однозначная цитата из таблицы привязывает правку к строке, в том числе к строке SMART без ID. */
function quotedTableRow(doc: string, remark: Remark, sections: readonly MdSection[]): MdSection | undefined {
  if (!remark.ref || !remark.quote) return undefined
  const quote = squash(remark.quote.replace(/…$/, ''))
  if (!quote) return undefined
  const matches: MdSection[] = []
  for (const section of sections) {
    for (const match of doc.slice(section.start, section.end).matchAll(/^\|[^\n]*(?:\n|$)/gm)) {
      if (!squash(match[0]).includes(quote)) continue
      const start = section.start + match.index
      matches.push({ title: section.title, start, end: start + match[0].length })
    }
  }
  return matches.length === 1 ? matches[0] : undefined
}

const LOCAL_HINT = 'Тебе дан не весь документ, а только раздел(ы), к которым относится замечание. Правь только их: фрагмент «найти» бери из показанного текста, он должен встречаться в нём ровно один раз. Нужна правка в другом разделе — не делай её, а напиши об этом в note. Исключение — ссылки на удалённое требование: их в других разделах агент убирает сам, об этом в note не пиши.'

/** Локальная правка: одно замечание, на входе — только его раздел(ы) и оглавление. */
export function localPrompt(doc: string, remark: Remark, scope: readonly MdSection[], retry?: RetryFeedback): { system: string; user: string } {
  if (!scope.length) return revisePrompt(doc, [remark], retry)
  const title = /^# (.+)$/m.exec(bodyOf(doc))?.[1] ?? ''
  const toc = mdSections(doc).filter((s) => s.title).map((s) => `- ${s.title}`).join('\n')
  const parts = [
    `Замечание PO (номер — для отчёта):\n1. [${remark.section}]${remark.quote ? ` (по фрагменту: «${remark.quote}»)` : ''} ${remark.text}`,
    `Документ: ${title}\nРазделы документа:\n${toc}`,
    ...scope.map((s) => `Раздел (текущая версия):\n\n${doc.slice(s.start, s.end).trimEnd()}`),
  ]
  if (retry) parts.push(retryText(retry))
  return { system: `${REVISE_SYSTEM}\n\n${LOCAL_HINT}`, user: parts.join('\n\n') }
}

/** Обратная связь круга для следующего промта: неудачи, новые ошибки, ответ без отчёта или не в формате. */
interface RetryFeedback { failed: string[]; errors: string[]; bare?: boolean; noReport?: boolean }

function retryText(retry: RetryFeedback): string {
  return [
    'Прошлые правки уже применены там, где фрагмент нашёлся; текст выше — с ними. Дай ДОПОЛНИТЕЛЬНЫЕ правки к нему и полный отчёт по всем замечаниям.',
    retry.bare ? 'Прошлый ответ не содержал ни одного блока «@@@ ПРАВКА» и отчёта «@@@ ОТЧЁТ». Ответь строго форматом из системного сообщения: блоки правок «найти → заменить» и отчёт по каждому замечанию (status applied/already/question/skipped).' : '',
    retry.noReport && !retry.bare ? 'В прошлом ответе не было блока «@@@ ОТЧЁТ» — закончи ответ отчётом по каждому замечанию: [{"n": 1, "status": "applied", "note": "что сделано, коротко"}] (status applied/already/question/skipped).' : '',
    retry.failed.length ? `Не применились (фрагмент не найден или встречается не один раз — возьми другой, точный и уникальный):\n${retry.failed.join('\n')}` : '',
    retry.errors.length ? `Проверка шаблона нашла новые ошибки — исправь их правками:\n${retry.errors.join('\n')}` : '',
  ].filter(Boolean).join('\n\n')
}

const REVIEW_SYSTEM = `${REVISE_SYSTEM}

Сейчас задача другая — полное ревью согласованности. Замечаний PO нет: после прошлого ревью в документ точечно вносились правки (список ниже), и каждая видела только свой раздел. Проверь весь документ сквозь разделы и согласуй то, что разошлось:
- ID и связи: бизнес-требования ↔ продуктовые ↔ функциональные — у каждой ссылки есть адресат, удалённое не упоминается, новое связано;
- план демонстрации ↔ требования: каждый шаг проверяет существующее требование, у важного требования есть шаг;
- риски ↔ зависимости ↔ открытые вопросы: одно и то же не записано по-разному, снятый вопрос не висит маркером;
- «Якоря истины» и цифры — одинаковы во всех разделах;
- маркеры [УТОЧНИТЬ] — там, где факта нет, и не там, где PO его подтвердил.
Правки — тем же форматом «найти → заменить». Не переписывай то, что согласовано; не выдумывай фактов. Решения PO из списка правок — источник, их не отменяй.

Отчёт — по каждой найденной и исправленной несогласованности: [{"n": 1, "status": "applied", "note": "что согласовал, где"}, …]; несогласованность без источника для исправления — status "question" с маркером [УТОЧНИТЬ] в документе; всё согласовано — [{"n": 1, "status": "already", "note": "документ согласован"}].`

/** Полное ревью: весь документ + локальные правки с прошлого ревью. */
export function reviewPrompt(doc: string, since: readonly Revision[], retry?: RetryFeedback): { system: string; user: string } {
  const lines = since.flatMap((r) => r.remarks.map((m) => {
    const res = r.results?.[0]
    return `- [${m.section}] ${m.text}${res ? ` → ${res.note || res.status}` : ''}`
  }))
  const parts = [
    `Локальные правки с прошлого ревью:\n${lines.length ? lines.join('\n') : '- (нет — проверь документ целиком)'}`,
    `Документ (текущая версия):\n\n${bodyOf(doc)}`,
  ]
  if (retry) parts.push(retryText(retry))
  return { system: REVIEW_SYSTEM, user: parts.join('\n\n') }
}

const STATUSES: ReadonlySet<string> = new Set(['applied', 'already', 'question', 'skipped'])

/** Ответ модели → правки и отчёт; отчёт с кривым JSON — объекты вытаскиваются по одному (правки идут всё равно). */
export function parseEdits(text: string): { edits: Edit[]; results: RemarkResult[] } {
  const edits: Edit[] = []
  const re = /@@@ ПРАВКА\s*\n<<<\n([\s\S]*?)\n===\n([\s\S]*?)\n?>>>/g
  for (let m = re.exec(text); m; m = re.exec(text)) edits.push({ find: m[1]!, replace: m[2]! })
  let results: RemarkResult[] = []
  // Маркер отчёта — с Ё и без, в любом регистре; действует последний.
  const mark = /@@@ ОТЧ[ЕЁ]Т/giu
  let report: RegExpExecArray | undefined
  for (let m = mark.exec(text); m; m = mark.exec(text)) report = m
  if (report) {
    const raw = text.slice(report.index + report[0].length).replace(/```(?:json)?/g, '')
    const start = raw.indexOf('[')
    const end = raw.lastIndexOf(']')
    const body = raw.slice(start, end + 1)
    const ofRow = (r: { n?: unknown; status?: unknown; note?: unknown }) => typeof r?.n === 'number' && typeof r.status === 'string' && STATUSES.has(r.status)
      ? [{ n: r.n, status: r.status as RemarkStatus, note: typeof r.note === 'string' ? r.note.slice(0, 400) : '' }] : []
    try {
      results = (JSON.parse(body) as Array<{ n?: unknown; status?: unknown; note?: unknown }>).flatMap(ofRow)
    } catch {
      // JSON не собрался — перевод строки или незэкейпленная кавычка в note валяет
      // весь отчёт: вытаскиваем объекты по одному, note — до первой незэкейпленной кавычки.
      for (const m of body.matchAll(/"n"\s*:\s*(\d+)[^{}]*?"status"\s*:\s*"(applied|already|question|skipped)"[^{}]*?"note"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
        results.push({ n: Number(m[1]), status: m[2] as RemarkStatus, note: m[3]!.replace(/\\n/g, '\n').replace(/\\"/g, '"').slice(0, 400) })
      }
    }
  }
  return { edits, results }
}

/** Применить правки по порядку; фрагмент должен встретиться ровно один раз. */
export function applyEdits(doc: string, edits: readonly Edit[]): { doc: string; applied: number; failed: string[] } {
  let out = doc
  let applied = 0
  const failed: string[] = []
  for (const edit of edits) {
    if (!edit.find.trim()) { failed.push('пустой фрагмент'); continue }
    const at = out.indexOf(edit.find)
    const short = edit.find.replace(/\s+/g, ' ').slice(0, 120)
    if (at < 0) { failed.push(`не найден: «${short}»`); continue }
    if (out.indexOf(edit.find, at + 1) >= 0) { failed.push(`встречается не один раз: «${short}»`); continue }
    out = out.slice(0, at) + edit.replace + out.slice(at + edit.find.length)
    applied++
  }
  return { doc: out, applied, failed }
}

/**
 * Правки в пределах разделов: фрагмент ищется и должен быть уникален только в
 * них (модель видела только их). Пустой scope — весь документ без frontmatter.
 * changes — что фактически заменено (для отката).
 */
export function applyScoped(doc: string, scope: readonly MdSection[], edits: readonly Edit[]): { doc: string; applied: number; failed: string[]; changes: Edit[] } {
  const fm = /^---\n[\s\S]*?\n---\n/.exec(doc)
  const spans = (scope.length ? [...scope].sort((a, b) => a.start - b.start) : [{ title: '', start: fm ? fm[0].length : 0, end: doc.length }])
    .map((s) => ({ start: s.start, end: s.end, text: doc.slice(s.start, s.end) }))
  let applied = 0
  const failed: string[] = []
  const changes: Edit[] = []
  for (const edit of edits) {
    const short = edit.find.replace(/\s+/g, ' ').slice(0, 120)
    if (!edit.find.trim()) { failed.push('пустой фрагмент'); continue }
    const hits = spans.flatMap((span, i) => {
      const at = span.text.indexOf(edit.find)
      if (at < 0) return []
      return span.text.indexOf(edit.find, at + 1) >= 0 ? [{ i, at }, { i, at: -1 }] : [{ i, at }]
    })
    if (!hits.length) { failed.push(`не найден: «${short}»`); continue }
    if (hits.length > 1) { failed.push(`встречается не один раз: «${short}»`); continue }
    const span = spans[hits[0]!.i]!
    const at = hits[0]!.at
    // Удаление целых строк — вместе с переводом строки: пустая строка посреди таблицы
    // отрезает следующие строки (ФТ-6, ФТ-7 перестают быть требованиями — TR001, CV005).
    const whole = !edit.replace && (at === 0 || span.text[at - 1] === '\n') && span.text[at + edit.find.length] === '\n'
    const find = whole ? `${edit.find}\n` : edit.find
    span.text = span.text.slice(0, at) + edit.replace + span.text.slice(at + find.length)
    changes.push({ find, replace: edit.replace })
    applied++
  }
  let out = doc
  for (const span of [...spans].reverse()) out = out.slice(0, span.start) + span.text + out.slice(span.end)
  return { doc: out, applied, failed, changes }
}

/** Отчёт по замечаниям: последнее слово — за последним кругом, без отчёта — «не отчитался». */
export function mergeResults(count: number, rounds: RemarkResult[][]): RemarkResult[] {
  return Array.from({ length: count }, (_, i) => {
    for (let r = rounds.length - 1; r >= 0; r--) {
      const found = rounds[r]!.find((x) => x.n === i + 1)
      if (found) return found
    }
    return { n: i + 1, status: 'skipped' as const, note: 'агент не отчитался по этому замечанию' }
  })
}

/** «1 правка», «2 правки», «5 правок» — пометка итога, когда модель не дала отчёта. */
const editWord = (n: number) => n % 10 === 1 && n % 100 !== 11 ? 'правка'
  : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? 'правки' : 'правок'

const idsOf = (text: string): string[] => text.match(new RegExp(ID_RE.source, 'g')) ?? []

/** ID требований, определённых в документе: первая ячейка строки таблицы (как у bft-lint.py). */
export function definedIds(doc: string): Set<string> {
  const out = new Set<string>()
  for (const s of parseCanon(doc).sections) for (const t of s.tables) for (const r of t.rows) {
    const id = (r.cells[0] ?? '').trim()
    if (CANON_ID.test(id)) out.add(id)
  }
  return out
}

/**
 * Перенумерация моделью: строка требования с тем же названием получила другой
 * ID (удалили ФТ-5 — ФТ-6 стал ФТ-5). Ссылки в остальных разделах о ней не
 * знают — TR001 на каждом круге. Отображение «новый ID → прежний».
 */
export function renumbering(before: string, after: string): Map<string, string> {
  const byName = (doc: string) => {
    const out = new Map<string, string[]>()
    for (const s of parseCanon(doc).sections) for (const t of s.tables) for (const r of t.rows) {
      const id = (r.cells[0] ?? '').trim()
      const name = plain(r.cells[1] ?? '')
      if (!CANON_ID.test(id) || !name) continue
      const key = `${id.split('-')[0]}|${name}`
      out.set(key, [...(out.get(key) ?? []), id])
    }
    return out
  }
  const was = byName(before)
  const map = new Map<string, string>()
  for (const [key, ids] of byName(after)) {
    const old = was.get(key)
    if (ids.length === 1 && old?.length === 1 && ids[0] !== old[0]) map.set(ids[0]!, old[0]!)
  }
  return map
}

/** ID в тексте — по отображению, одновременно (ФТ-5→ФТ-6 и ФТ-6→ФТ-7 не сливаются). */
export function remapIds(text: string, map: ReadonlyMap<string, string>): string {
  return map.size ? text.replace(new RegExp(ID_RE.source, 'g'), (id) => map.get(id) ?? id) : text
}

/**
 * Удалённое требование — каскадом по всему документу, не только в разделе
 * замечания: строка о нём («Якоря истины»: «Название (ФТ-5)») — целиком,
 * в остальных ячейках и прозе — ссылка («Связанные», «(см. ФТ-5)»).
 * Детерминированно, без модели: модель видит только свой раздел.
 */
export function cascadeRemoval(doc: string, ids: ReadonlySet<string>): { doc: string; changes: Edit[] } {
  if (!ids.size) return { doc, changes: [] }
  const head = /^---\n[\s\S]*?\n---\n/.exec(doc)?.[0] ?? ''
  const out: string[] = []
  const changes: Edit[] = []
  for (const line of doc.slice(head.length).split('\n')) {
    if (!idsOf(line).some((id) => ids.has(id))) { out.push(line); continue }
    let next: string
    if (line.trim().startsWith('|')) {
      const cells = splitRow(line)
      const first = cells[0] ?? ''
      const own = idsOf(first)
      if (CANON_ID.test(first) ? ids.has(first) : own.length > 0 && own.every((id) => ids.has(id))) {
        changes.push({ find: `${line}\n`, replace: '' })
        continue
      }
      next = renderRow(cells.map((c) => { const x = scrubIds(c, ids); return c && !x ? '—' : x }))
    } else {
      next = scrubIds(line, ids)
    }
    if (next !== line) changes.push({ find: line, replace: next })
    out.push(next)
  }
  return { doc: head + out.join('\n'), changes }
}

/** ID, о которых замечание: строка раздела («Функциональные требования · ФТ-5») и ID в тексте. */
export function remarkIds(remark: Remark): Set<string> {
  return new Set(idsOf(`${remark.section} ${remark.text}`))
}

const ID_LIST = '(?:БТ|ПТ|ИТ|ФТ|НФТ)-\\d+(?:\\s*(?:,|и)\\s*(?:БТ|ПТ|ИТ|ФТ|НФТ)-\\d+)*'
const REMOVE_IDS = new RegExp(`(?<!\\p{L})(?:убер|убра|удал|исключ|вычеркн)\\p{L}*\\s+(?:требовани\\p{L}*\\s+)?(${ID_LIST})`, 'giu')
const REMOVE_THIS = /(?<!\p{L})(?:убер|убра|удал|исключ|вычеркн)\p{L}*\s+(?:это|его|эту|данн\p{L}*)?\s*(?:требовани|строк|ФТ|ПТ|БТ|ИТ|НФТ)?(?![-\p{L}])/iu

/** Замечание просит убрать требования — какие: ID сразу после глагола, иначе — строка раздела замечания. */
export function removalRequest(remark: Remark): string[] {
  const named = [...remark.text.matchAll(REMOVE_IDS)].flatMap((m) => idsOf(m[1]!))
  if (named.length) return [...new Set(named)]
  if (!idsOf(remark.text).length && REMOVE_THIS.test(remark.text)) {
    const row = remark.section.split(' · ')[1]?.trim() ?? ''
    if (CANON_ID.test(row)) return [row]
  }
  return []
}

/**
 * Итог по замечанию — по документу, а не по слову модели: «внесено» без
 * изменений документа и «убери ФТ-5», когда ФТ-5 на месте, — «не внесено»
 * с причиной; ветка сценария, которую закрывало удалённое требование, — открытый вопрос.
 */
export function settleResult(result: RemarkResult, facts: { changed: boolean; failed: readonly string[]; stillThere: readonly string[]; cascaded: readonly string[]; opened: readonly string[]; skeleton?: readonly string[] }): RemarkResult {
  const why = facts.failed.length ? ` (${facts.failed[0]})` : ''
  if (facts.stillThere.length) return { ...result, status: 'skipped', note: `${facts.stillThere.join(', ')} остал${facts.stillThere.length > 1 ? 'ись' : 'ся'} в документе — правка не внесена${why}` }
  if (!facts.changed && result.status === 'applied') return { ...result, status: 'skipped', note: `агент отчитался «внесено», но документ не изменился${why}` }
  const extra = [
    facts.cascaded.length ? `ссылки на ${facts.cascaded.join(', ')} в других разделах убраны` : '',
    facts.skeleton?.length ? `${facts.skeleton.join(', ')} — скелет «Критичных требований», удалён${facts.skeleton.length > 1 ? 'ы' : ''} по распоряжению PO` : '',
    facts.opened.length ? `открыто: ${facts.opened.map((b) => `ветка «${b}»`).join(', ')} сценария приёмки осталась без ФТ — уберите её из сценария или опишите поведение` : '',
  ].filter(Boolean)
  if (!extra.length) return result
  return { ...result, ...(facts.opened.length && result.status === 'applied' ? { status: 'question' as const } : {}), note: [result.note, ...extra].filter(Boolean).join('; ').slice(0, 600) }
}

/** Новые ошибки — те, которых не было в исходном документе (код + текст). */
export function newErrors(before: readonly QualityFinding[], after: readonly QualityFinding[]): QualityFinding[] {
  const key = (f: QualityFinding) => `${f.code}|${f.message}`
  const seen = new Set(before.filter((f) => f.level === 'ERROR').map(key))
  return after.filter((f) => f.level === 'ERROR' && !seen.has(key(f)))
}

/** Правки PO для полной пересборки: она не должна их потерять (ADR-0021). */
export function revisionsContext(list: readonly Revision[]): string {
  const done = list.filter((r) => r.kind === 'revise' && r.stage === 'ready')
  if (!done.length) return ''
  const lines = done.flatMap((r) => r.remarks.map((m, i) => {
    const res = r.results?.find((x) => x.n === i + 1)
    return `- [${m.section}]${m.quote ? ` (по фрагменту: «${m.quote.slice(0, 160)}»)` : ''} ${m.text}${res ? ` → ${res.note || res.status}` : ''}${r.author ? ` (${r.author})` : ''}`
  }))
  return `Правки PO к прошлой версии документа (ИИ-агент; источник наравне со словами заказчика — учти их в новой сборке):\n${lines.join('\n')}`
}

const revisionsPath = (fast: FastFiles) => join(fast.dir, 'revisions.json')
export const backupDir = (fast: FastFiles) => join(fast.dir, 'revisions')

export async function readRevisions(fast: FastFiles): Promise<Revision[]> {
  return readFile(revisionsPath(fast), 'utf8').then((t) => JSON.parse(t) as Revision[], () => [])
}

export async function saveRevisions(fast: FastFiles, list: readonly Revision[]): Promise<void> {
  const path = revisionsPath(fast)
  await writeFile(`${path}.tmp`, JSON.stringify(list.slice(-REVISE_LIMITS.history)), 'utf8')
  await rename(`${path}.tmp`, path)
}

export function newRevision(remarks: Remark[], author?: string, kind: RevisionKind = 'revise'): Revision {
  return { id: randomUUID(), kind, at: new Date().toISOString(), ...(author ? { author: author.slice(0, REVISE_LIMITS.author) } : {}), remarks, stage: 'queued' }
}

/** Задачи очереди: одно замечание — одна локальная правка, по порядку. */
export function queueRemarks(remarks: readonly Remark[], author?: string, mode: RevisionMode = 'fast'): Revision[] {
  return remarks.map((r) => ({ ...newRevision([r], author), mode }))
}

/** Одно и то же замечание: раздел, текст и цитата без регистра, пробелов и разметки. */
export const remarkKey = (r: Remark): string => `${plain(r.section)}|${plain(r.text)}|${plain(r.quote ?? '')}`

/** Столько раз подряд не вышло на одной версии документа — дальше не ставим: повтор упадёт так же. */
export const REPEAT_FAILS = 2

const isActive = (r: Revision) => r.stage === 'queued' || r.stage === 'writing' || r.stage === 'checking'

/**
 * Постановка замечаний в очередь (ADR-0024). То же замечание уже ждёт или в
 * работе — второй задачи нет, ответ — её id. То же замечание не вышло
 * REPEAT_FAILS раз после последнего изменения документа (и после старта
 * портала, `bootAt`: новая сборка может уже уметь) — не ставится, причина — в refused.
 */
export function planQueue(list: readonly Revision[], tasks: readonly Revision[], bootAt = ''): { add: Revision[]; ids: string[]; refused: string[] } {
  const changedAt = lastChange(list)?.finishedAt ?? ''
  const since = changedAt > bootAt ? changedAt : bootAt
  const waiting = new Map<string, string>()
  const queueKey = (r: Remark, mode: RevisionMode = 'fast') => JSON.stringify([r.ref ?? '', r.ref ? '' : mode, remarkKey(r)])
  for (const r of list) {
    const remark = r.remarks[0]
    if (r.kind !== 'revise' || !remark) continue
    const settled = remark.ref && r.stage === 'ready' && r.results?.[0]?.status !== 'skipped'
    if (isActive(r) || settled) waiting.set(queueKey(remark, r.mode), r.id)
  }
  const add: Revision[] = []
  const ids: string[] = []
  const refused: string[] = []
  for (const task of tasks) {
    const remark = task.remarks[0]
    const key = remark ? remarkKey(remark) : ''
    const queued = remark && waiting.get(queueKey(remark, task.mode))
    if (queued) { ids.push(queued); continue }
    const failed = list.filter((r) => r.kind === 'revise' && r.stage === 'failed' && (r.mode ?? 'fast') === (task.mode ?? 'fast') && (r.finishedAt ?? '') > since && r.remarks[0] && remarkKey(r.remarks[0]) === key)
    if (remark && failed.length >= REPEAT_FAILS) {
      const why = (failed[failed.length - 1]!.error ?? '').split('\n').slice(0, 3).join('; ')
      refused.push(`«${remark.text.slice(0, 80)}» уже ${failed.length} раза не прошло на этой версии документа${why ? `: ${why}` : ''} — переформулируйте замечание или поправьте вручную`)
      continue
    }
    if (remark) waiting.set(queueKey(remark, task.mode), task.id)
    add.push(task)
    ids.push(task.id)
  }
  return { add, ids, refused }
}

/** Правки, меняющие документ: внесённые и не откаченные (по порядку). */
function effective(list: readonly Revision[]): Revision[] {
  const undone = new Set(list.filter((r) => r.kind === 'undo').map((r) => r.undoOf))
  return list.filter((r) => r.kind !== 'undo' && r.stage === 'ready' && (r.edits ?? 0) > 0 && !undone.has(r.id))
}

/** Последнее событие, поменявшее документ (правка, ревью или откат). */
function lastChange(list: readonly Revision[]): Revision | undefined {
  return [...list].reverse().find((r) => r.stage === 'ready' && (r.kind === 'undo' || (r.edits ?? 0) > 0))
}

/**
 * Можно ли откатить правку: последняя изменившая документ — по копии; поверх
 * легли другие — обратной заменой (каждая новая вставка должна быть непустой).
 */
export function canUndo(list: readonly Revision[], id: string): boolean {
  const target = effective(list).find((r) => r.id === id)
  if (!target) return false
  if (lastChange(list)?.id === id && target.backup) return true
  return !!target.changes?.length && target.changes.every((c) => c.replace.trim().length > 0)
}

/** Последнее успешное ревью текущей сборки, после которого документ не менялся. */
export function reviewedAt(list: readonly Revision[], builtAt?: string): string | undefined {
  for (const revision of [...list].reverse()) {
    if (revision.stage !== 'ready') continue
    if (revision.kind === 'review') {
      const at = revision.finishedAt ?? revision.at
      return !builtAt || Date.parse(at) >= Date.parse(builtAt) ? at : undefined
    }
    if (revision.kind === 'undo' || revision.edits) return undefined
  }
  return undefined
}

/** Точка у «Комментариев»: после последнего ревью были локальные правки. */
export function reviewDue(list: readonly Revision[]): boolean {
  const lastReview = [...list].reverse().findIndex((r) => r.kind === 'review' && r.stage === 'ready')
  const after = lastReview < 0 ? list : list.slice(list.length - lastReview)
  return effective(after).some((r) => r.kind === 'revise')
}

/** Среди правок с прошлого ревью есть ответы формы: точка ревью подсказывает, почему она горит. */
export function reviewAfterForm(list: readonly Revision[]): boolean {
  return reviewDue(list) && sinceReview(list).some((r) => r.origin?.kind === 'form')
}

/** Локальные правки с прошлого ревью — вход полного ревью. */
export function sinceReview(list: readonly Revision[]): Revision[] {
  const lastReview = [...list].reverse().findIndex((r) => r.kind === 'review' && r.stage === 'ready')
  const after = lastReview < 0 ? list : list.slice(list.length - lastReview)
  return effective(after).filter((r) => r.kind === 'revise')
}

/** Замечания PO как источник для проверок (риски, статусы): прошлые внесённые и текущие. */
export function poWords(list: readonly Revision[], current: readonly Remark[] = []): string[] {
  return [...list.filter((r) => r.kind === 'revise' && r.stage === 'ready').flatMap((r) => r.remarks), ...current].map((r) => r.text)
}

/** Модель для правки: dsh (провайдер портала) или внешний агент полного ревью. */
export interface TextModel {
  label: string
  /** Провайдер — для отметки «закончился баланс» (ProviderHealth). */
  provider?: string
  complete(prompt: { system: string; user: string }, signal: AbortSignal, onChars: (n: number) => void): Promise<string>
}

/** Модель dsh со счётчиком знаков — лента «пишет правки…». */
export function dshModel(llm: LlmLike, route: DeepRoute, maxTokens = 16_000, reasoningEffort?: string): TextModel {
  return {
    label: `${route.provider} · ${route.model}`,
    provider: route.provider,
    complete: (prompt, signal, onChars) => {
      const counting: LlmLike = {
        prepareCall: async (config, s) => {
          const call = await llm.prepareCall(reasoningEffort ? { ...config, reasoningEffort } : config, s)
          return {
            config: call.config,
            stream: (options: Record<string, unknown>) => (async function* () {
              let n = 0
              for await (const chunk of call.stream(options)) {
                if (chunk.type === 'text-delta' && chunk.text) { n += chunk.text.length; onChars(n) }
                yield chunk
              }
            })(),
          }
        },
      }
      return generate(counting, route, prompt, signal, maxTokens)
    },
  }
}

export interface ReviseInput {
  /** Модель правки; fallback — если она не ответила (нет ключа, провайдер лёг). */
  model: TextModel
  fallback?: TextModel
  /** Отметки «закончился баланс»: помеченного провайдера пропускаем сразу на запасную. */
  health?: ProviderHealth
  skillsPath: string
  fast: FastFiles
  slug: string
  revision: Revision
  /** review — полное ревью согласованности (весь документ + правки с прошлого ревью). */
  since?: readonly Revision[]
  /** Ход работы — в журнал (живая лента на странице). */
  onProgress(update: Partial<Revision>): Promise<void>
  rounds?: number
  timeoutMs?: number
}

/** Страница ревью заново + какие разделы на ней поменялись (null — перезагрузить целиком). */
async function exportPage(skillsPath: string, mdPath: string, htmlPath: string): Promise<string[] | undefined> {
  const before = await readFile(htmlPath, 'utf8').catch(() => '')
  const html = await python(join(skillsPath, 'bft-writer/scripts/bft-html-export.py'), [mdPath])
  if (html.code !== 0) throw new Error(`страница ревью не собрана: ${html.out.slice(0, 500)}`)
  const after = await readFile(htmlPath, 'utf8').catch(() => '')
  return (before && after ? changedBlocks(before, after) : null) ?? undefined
}

/**
 * Правка документа: локальная (одно замечание, на входе — его раздел) или полное
 * ревью (весь документ). До `rounds` кругов: второй добирает ненайденные
 * фрагменты и новые ошибки проверок. Успех — документ, страница и deep.json
 * обновлены, копия прежней версии — в revisions/. Неудача — документ не тронут.
 */
export async function reviseDeep(input: ReviseInput): Promise<Revision> {
  const { fast, slug, revision } = input
  const review = revision.kind === 'review'
  const files = deepFiles(fast, slug)
  const signal = AbortSignal.timeout(input.timeoutMs ?? (review || revision.mode === 'deep' ? 10 : 4) * 60_000)
  const lintScript = join(input.skillsPath, 'bft-writer/scripts/bft-lint.py')
  const work = join(backupDir(fast), 'work')
  await mkdir(work, { recursive: true })
  const candidate = join(work, basename(files.md))
  const original = await readFile(files.md, 'utf8')
  const fastMd = await readFile(fast.md, 'utf8')
  const golden = await readFile(join(input.skillsPath, 'bft-deep-swarm/examples/golden_deep_document.md'), 'utf8').then(goldenCanon, () => undefined)
  const sourcesMd = await readFile(join(fast.dir, 'sources.md'), 'utf8').catch(() => '')
  const intake = await readIntake(fast)
  const primary = await readFile(fast.primary, 'utf8').then((t) => JSON.parse(t) as unknown, () => undefined)
  const po = poWords(await readRevisions(fast), revision.remarks)
  const ctx = checkContext({ fastMd, sourcesMd, po, anchor: await anchorOf(fast, slug), ...(golden ? { golden } : {}), ...(intake ? { intake } : {}), ...(primary ? { primary } : {}) })
  const verify = async (doc: string): Promise<QualityFinding[]> => {
    await writeFile(candidate, doc, 'utf8')
    const lint = await lintDoc(lintScript, candidate)
    const checked = check(doc, ctx)
    return [...lint.findings, ...checked.errors.map((f) => ({ code: f.code, level: f.level, message: f.message }))]
  }
  const baseline = await verify(original)
  const remark = revision.remarks[0]
  const rounds: RemarkResult[][] = []
  const changes: Edit[] = []
  let doc = original
  let edits = 0
  const health = input.health
  let model = input.model
  let notice: string | undefined
  const switchToFallback = (why: string): boolean => {
    const fb = input.fallback
    if (!fb || model === fb || health?.isExhausted(fb.provider)) return false
    notice = `${why} — правила запасная модель ${fb.label}`
    model = fb
    return true
  }
  if (health?.isExhausted(model.provider)) switchToFallback(`У ${model.provider} закончился баланс`)
  if (health?.isExhausted(model.provider)) throw new Error(balanceMessage(model.provider!))
  let scopeLabel = 'весь документ'
  const about = remark && !review ? remarkIds(remark) : new Set<string>()
  // ID, которые замечание прямо велит удалить («удали ПТ-2», «убери ФТ-5 и ФТ-7»).
  const removal = remark && !review ? removalRequest(remark) : []
  let lastFailed: string[] = []
  const cascaded: string[] = []
  /** Скелетные ID, удалённые по распоряжению PO, — подпись в итоговом note. */
  const skelGone: string[] = []
  let opened: string[] = []
  let retry: RetryFeedback | undefined
  const max = input.rounds ?? 2
  let row = !review && remark ? quotedTableRow(original, remark, scopeFor(original, remark)) : undefined
  let rowText = row && original.slice(row.start, row.end)
  /** Скоуп после снятия цитаты-якоря: весь раздел, в котором лежала строка. */
  let wide: MdSection | undefined
  for (let round = 1; round <= max; round++) {
    if (row && doc.slice(row.start, row.end) !== rowText) throw new Error('Строка с цитатой изменилась. Выделите её ещё раз.')
    const wholeDocument = review || !remark || (revision.mode === 'deep' && !remark.ref && remark.section === 'Документ')
    const scope = row ? [row] : wide ? [wide] : wholeDocument ? [] : scopeFor(doc, remark)
    if (round === 1) scopeLabel = scope.length ? scope.map((s) => s.title).join(', ') : 'весь документ'
    const prompt = review ? reviewPrompt(doc, input.since ?? [], retry) : remark ? localPrompt(doc, remark, scope, retry) : revisePrompt(doc, revision.remarks, retry)
    await input.onProgress({ stage: 'writing', model: model.label, scope: scopeLabel, progress: { chars: 0, round } })
    let last = 0
    const onChars = (n: number) => {
      if (n - last < 300) return
      last = n
      void input.onProgress({ progress: { chars: n, round } })
    }
    const ask = async (m: TextModel): Promise<string> => {
      try {
        const out = await m.complete(prompt, signal, onChars)
        if (m.provider) health?.clear(m.provider)
        return out
      } catch (e) {
        if (signal.aborted || !isBalanceError(e) || !m.provider) throw e
        health?.exhausted(m.provider)
        throw Object.assign(new Error(balanceMessage(m.provider)), { balance: m.provider, cause: e })
      }
    }
    let text: string
    try {
      text = await ask(model)
    } catch (e) {
      if (signal.aborted) throw e
      const failed = model
      const balance = (e as { balance?: string }).balance
      if (!switchToFallback(balance ? `У ${balance} закончился баланс` : `${failed.label} не ответила`)) throw e
      console.error(`[customer-form] ИИ-агент правок: ${failed.label} не ответила, беру ${model.label}:`, (e as Error).message)
      await input.onProgress({ model: model.label, notice: notice! })
      text = await ask(model)
    }
    const parsed = parseEdits(text)
    // Отчёта нет — круг с требованием отчёта: слово модели нужно, даже когда правки
    // уже легли (правка внесена, отчёта не было — колонка говорила «не отчитался»).
    // Проза без блоков и отчёта — то же плюс требование формата целиком.
    const noReport = !parsed.results.length
    const bare = !parsed.edits.length && noReport
    rounds.push(parsed.results)
    const pre = doc
    let applied = applyScoped(pre, scope, parsed.edits)
    // Перенумерацию модели — назад: номера остальных требований не сдвигаются.
    const renum = renumbering(pre, applied.doc)
    if (renum.size) applied = applyScoped(pre, scope, parsed.edits.map((e) => ({ find: e.find, replace: remapIds(e.replace, renum) })))
    doc = applied.doc
    if (row) {
      row.end += doc.length - pre.length
      rowText = doc.slice(row.start, row.end)
    }
    edits += applied.applied
    changes.push(...applied.changes)
    lastFailed = applied.failed
    // Удалённые требования: о которых замечание — ссылки на них убираются по всему документу;
    // удалённые сверх замечания — ошибка круга (модель вернёт строки, ссылки на них целы).
    const now = definedIds(doc)
    const removed = [...definedIds(original)].filter((id) => !now.has(id))
    const stray = review || !about.size ? [] : removed.filter((id) => !about.has(id))
    const cascade = cascadeRemoval(doc, new Set(removed.filter((id) => !stray.includes(id))))
    if (cascade.changes.length) {
      doc = cascade.doc
      edits += cascade.changes.length
      changes.push(...cascade.changes)
      for (const id of removed) if (!stray.includes(id) && !cascaded.includes(id)) cascaded.push(id)
    }
    await input.onProgress({ stage: 'checking', progress: { chars: last, round, note: `правок внесено: ${edits}` } })
    let fresh = newErrors(baseline, await verify(doc))
    // Ветку сценария закрывало требование, которое PO велел убрать, — не ошибка правки, а открытый вопрос PO.
    const branches = !review && removed.length && !stray.length ? fresh.filter((f) => f.code === 'CV005') : []
    opened = branches.map((f) => /ветка «([^»]+)»/.exec(f.message)?.[1] ?? f.message.slice(0, 80))
    fresh = fresh.filter((f) => !branches.includes(f))
    // Скелет «Критичных требований» — охрана ID от дрейфа модели, а не от PO:
    // SK001 для ID, который замечание велит удалить, круг не валяет — удаление устоит.
    const skeleton = removal.length ? fresh.filter((f) => f.code === 'SK001' && idsOf(f.message).some((id) => removal.includes(id))) : []
    fresh = fresh.filter((f) => !skeleton.includes(f))
    for (const f of skeleton) for (const id of idsOf(f.message)) if (removal.includes(id) && !skelGone.includes(id)) skelGone.push(id)
    const strayErrors = stray.length ? [`ERROR удалены ${stray.join(', ')} — замечание о них не говорит: верни их строки как были`] : []
    // Цитата-якорь заперла правку в одну строку таблицы, а внесённого нет —
    // замечание может быть о другом месте раздела (например, о plantuml, а
    // цитата — строка «Акторов»): следующий круг — весь раздел со строкой.
    // Якорь снимается: правка до/после строки сдвинет её границы, и страж
    // «строка изменилась» уронил бы круг.
    const widen = round < max && !!row && !applied.applied
    if (widen && row) {
      const at = row.start
      wide = scopeFor(doc, remark).find((s) => s.start <= at && at < s.end)
      row = undefined
    }
    if (!widen && !bare && !noReport && !fresh.length && !strayErrors.length && !applied.failed.length) break
    if (round === max) {
      if (bare) throw new Error('модель ответила не в формате правок (нет блоков «@@@ ПРАВКА» и «@@@ ОТЧЁТ») — отправьте замечание ещё раз')
      if (fresh.length || strayErrors.length) throw new Error(`правки не прошли проверку шаблона:\n${[...strayErrors, ...fresh.slice(0, 8).map(formatFinding)].join('\n')}`)
      break // ненайденные фрагменты — отчёт скажет, что не внесено; без отчёта — итог по фактам документа (ниже)
    }
    // Ретрай-текст — только когда есть что сказать: чистое расширение скоупа — свежий промт.
    retry = noReport || applied.failed.length || fresh.length || strayErrors.length
      ? { failed: applied.failed, errors: [...strayErrors, ...fresh.map(formatFinding)], ...(noReport ? { noReport: true } : {}), ...(bare ? { bare: true } : {}) }
      : undefined
  }
  let results = review ? ([...rounds].reverse().find((r) => r.length) ?? []) : mergeResults(revision.remarks.length, rounds)
  if (!review && remark) {
    const left = definedIds(doc)
    const facts = { changed: doc !== original, failed: lastFailed, stillThere: removal.filter((id) => left.has(id)), cascaded, opened, skeleton: skelGone }
    // Ни один круг не дал отчёта, а правки легли и прошли проверки, — итог по
    // документу, а не placeholder «не отчитался» на уже изменённом документе.
    // Ничего не изменилось — «не отчитался» честно и остаётся (mergeResults).
    if (facts.changed && revision.remarks.length === 1 && !rounds.some((r) => r.length)) {
      results = [{ n: 1, status: 'applied', note: `внесено ${edits} ${editWord(edits)} по замечанию; модель не дала отчёта — проверьте результат` }]
    }
    results = results.map((r) => (r.n === 1 ? settleResult(r, facts) : r))
  }
  const done = { ...revision, model: model.label, scope: scopeLabel, results, ...(notice ? { notice } : {}) }
  if (doc === original) return { ...done, stage: 'ready', edits: 0, finishedAt: new Date().toISOString() }
  // Прежняя версия — в копию (откат), новая — на место, страница ревью — заново.
  const backup = join(backupDir(fast), `${revision.id}.md`)
  await copyFile(files.md, backup)
  const dated = doc.replace(/^synced: .*$/m, `synced: ${new Date().toISOString().slice(0, 10)}`)
  await writeFile(files.md, dated, 'utf8')
  let sections: string[] | undefined
  try {
    sections = await exportPage(input.skillsPath, files.md, files.html)
  } catch (e) {
    await copyFile(backup, files.md)
    await python(join(input.skillsPath, 'bft-writer/scripts/bft-html-export.py'), [files.md]).catch(() => undefined)
    throw e
  }
  await touchDeep(fast, slug, dated)
  return { ...done, stage: 'ready', edits, changes, backup: basename(backup), ...(sections ? { sections } : {}), finishedAt: new Date().toISOString() }
}

/** deep.json после правки: новые вопросы согласования и отметка времени (форма вопросов подтянет новую версию). */
async function touchDeep(fast: FastFiles, slug: string, doc: string): Promise<void> {
  const files = deepFiles(fast, slug)
  const state = await readDeepState(files)
  if (!state) return
  await saveDeepState(files, { ...state, finishedAt: new Date().toISOString(), questions: collectQuestions({ canon: canonOf(doc) }) })
}

/**
 * Откат правки. Последняя изменившая документ — копия прежней версии на место.
 * Поверх легли другие — обратная замена её вставок, если они с тех пор не
 * менялись; иначе ошибка «поверх легла правка». Возвращает изменённые разделы.
 */
export async function undoRevision(skillsPath: string, fast: FastFiles, slug: string, list: readonly Revision[], id: string): Promise<{ sections?: string[] }> {
  if (!canUndo(list, id)) throw new Error('эту правку откатить нельзя')
  const target = list.find((r) => r.id === id)!
  const files = deepFiles(fast, slug)
  const current = await readFile(files.md, 'utf8')
  let doc: string
  if (lastChange(list)?.id === id && target.backup) {
    doc = await readFile(join(backupDir(fast), target.backup), 'utf8')
  } else {
    doc = current
    for (const change of [...(target.changes ?? [])].reverse()) {
      const at = doc.indexOf(change.replace)
      if (at < 0 || doc.indexOf(change.replace, at + 1) >= 0) throw new Error('поверх этой правки легли другие — откатить её отдельно нельзя')
      doc = doc.slice(0, at) + change.find + doc.slice(at + change.replace.length)
    }
  }
  const backup = join(backupDir(fast), `undo-${id}.md`)
  await writeFile(backup, current, 'utf8')
  await writeFile(files.md, doc, 'utf8')
  let sections: string[] | undefined
  try {
    sections = await exportPage(skillsPath, files.md, files.html)
  } catch (e) {
    await writeFile(files.md, current, 'utf8')
    throw e
  }
  await touchDeep(fast, slug, doc)
  return sections ? { sections } : {}
}
