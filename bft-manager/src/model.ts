/**
 * Модель «Управления БФТ» (ADR-0009): статусы двух воронок и то, что видит
 * страница PO. Общая для узла и клиента — чистые данные и функции.
 *
 * Статус = колонка (bucket) канбан-вида Vikunja. Своих таблиц нет: всё, что
 * показывает страница, читается из трекера, всё, что она меняет, — пишется в него.
 */

/** Входящие запросы — корневые задачи с лейблом «запрос» (их заводит портал заказчика). */
export const REQUEST_STATUSES = [
  'Создан',
  'Ожидает PO',
  'Проработка БФТ',
  'Оценка',
  'В работу: влёт этого квартала',
  'В работу: в следующий квартал',
  'Отменено',
] as const

/** Воронка БФТ-требований — задачи «Проработка БФТ» с лейблом «бфт». */
export const BFT_STATUSES = [
  'Backlog',
  'Взято в аналитику',
  'Первичный БФТ',
  'Ожидает согласования',
  'Утвержден заказчиком',
  'Отменен',
] as const

/** В «Ожидает PO» запрос переходит только с ответственным; переход заводит проработку БФТ. */
export const STATUS_NEEDS_ASSIGNEE = 'Ожидает PO'

/** Финальные статусы: SLA на них не считается. */
export const FINAL_STATUSES: readonly string[] = ['PUBLISHED', 'CANCELED', 'Отменено', 'Отменен', 'Утвержден заказчиком', 'В работу: влёт этого квартала', 'В работу: в следующий квартал']

export type BoardKind = 'requests' | 'bft'

export interface Person {
  id: number
  username: string
  name: string
}

/** Связанная задача другой воронки: у запроса — его БФТ, у БФТ — его запросы. */
export interface LinkRef {
  id: number
  title: string
  status?: string
}

export interface Card {
  funnelMark?: import('./funnel.js').FunnelMark
  id: number
  title: string
  status: string
  bucketId: number
  /** С какого момента задача в текущем статусе (ISO). */
  since: string
  /** false — точного момента нет (задачу двигали в UI Vikunja без отметки), since = последнее изменение. */
  sinceExact: boolean
  created: string
  /** Исполнитель задачи в трекере = роль «Аналитик БФТ» (ROLES). */
  assignee: Person | null
  /** Роли сверх исполнителя: последние отметки-комментарии задачи (ADR-0032). */
  roles: CardRoles
  /** Все отметки ролей задачи — для истории детальной страницы, старые сначала. */
  roleLog: RoleMark[]
  /** Файлы задачи в трекере (вложения Vikunja). */
  attachments: TaskAttachment[]
  links: LinkRef[]
  /** Есть .html-шаблон БФТ во вложениях. */
  hasHtml: boolean
  /** Описание задачи (HTML редактора Vikunja) — для детальной страницы. */
  description?: string
  url: string
}

export interface Column {
  bucketId: number
  title: string
  count: number
  cards: Card[]
}

export interface Board {
  kind: BoardKind
  viewId: number
  viewUrl: string
  columns: Column[]
}

export interface Overview {
  requests: Board
  bft: Board
  people: Person[]
  trackerUrl: string
  loadedAt: string
}

// ── Роли заявки (ADR-0032) ───────────────────────────────────────────────────

/**
 * Три ответственных заявки. В Vikunja у задачи один список исполнителей, поэтому
 * «Аналитик БФТ» — это исполнитель задачи (как прежний «Ответственный»: его требует
 * «Ожидает PO»), а PO и техлид — отметки-комментарии задачи: последняя по роли
 * и есть текущее значение.
 */
export type RoleKey = 'po' | 'techlead' | 'analyst'
/** Роли, которые хранятся отметками (не исполнителем трекера). */
export type MarkedRole = Exclude<RoleKey, 'analyst'>

export interface RoleSpec { key: RoleKey; label: string; short: string; hint: string }

export const ROLES: readonly RoleSpec[] = [
  { key: 'po', label: 'Product Owner', short: 'PO', hint: 'владелец эпика' },
  { key: 'techlead', label: 'Техлид исполнения', short: 'ТЛ', hint: 'кому делегировано исполнение' },
  { key: 'analyst', label: 'Аналитик БФТ', short: 'АН', hint: 'исполнитель задачи в трекере' },
]

export const roleSpec = (key: RoleKey): RoleSpec => ROLES.find((r) => r.key === key)!

/** Кто в роли; null — роль снята или не назначалась. */
export type CardRoles = Record<MarkedRole, Person | null>

/** Отметка роли: кого назначили (null — сняли) и когда. */
export interface RoleMark { role: RoleKey; person: Person | null; at: string }

export interface RoleRequest {
  kind: BoardKind
  taskId: number
  role: RoleKey
  /** null — снять роль (кроме аналитика: исполнитель нужен «Ожидает PO»). */
  personId: number | null
}

/** Отметка в комментарии задачи: её видит и PO в Vikunja, по ней же роль читается обратно. */
export function roleComment(role: RoleKey, person: Pick<Person, 'name' | 'username'> | null): string {
  const who = person ? `${escapeHtml(person.name)} (@${escapeHtml(person.username)})` : 'снят'
  return `<p>👤 ${roleSpec(role).label}: ${who}</p>`
}

const ROLE_RE = /👤 (Product Owner|Техлид исполнения|Аналитик БФТ): (?:снят|(.+?) \(@([^)\s<]+)\))\s*(?:<\/p>|$)/

/** Роль и человек из комментария-отметки (или undefined). person = null — роль сняли. */
export function roleOfComment(html: string): { role: RoleKey; person: { name: string; username: string } | null } | undefined {
  const m = ROLE_RE.exec(html)
  if (!m) return undefined
  const role = ROLES.find((r) => r.label === m[1])!.key
  return { role, person: m[3] ? { name: unescapeHtml(m[2]!), username: unescapeHtml(m[3]) } : null }
}

/**
 * Отметки ролей из комментариев задачи (в порядке времени) и текущие PO/техлид.
 * Человек ищется по логину среди людей проекта; ушёл из проекта — остаётся имя из отметки.
 */
export function rolesOfComments(comments: readonly { comment: string; created: string }[], people: readonly Person[] = []): { roles: CardRoles; log: RoleMark[] } {
  const log: RoleMark[] = []
  for (const c of [...comments].sort((a, b) => Date.parse(a.created) - Date.parse(b.created))) {
    const mark = roleOfComment(c.comment)
    if (!mark) continue
    const person = mark.person
      ? people.find((p) => p.username === mark.person!.username) ?? { id: 0, username: mark.person.username, name: mark.person.name }
      : null
    log.push({ role: mark.role, person, at: c.created })
  }
  return { roles: currentRoles(log), log }
}

export function currentRoles(log: readonly RoleMark[]): CardRoles {
  const roles: CardRoles = { po: null, techlead: null }
  for (const mark of log) if (mark.role !== 'analyst') roles[mark.role] = mark.person
  return roles
}

/** Строка истории: «PO: Анна Петрова», «Техлид: снят». */
export function roleMarkLabel(mark: Pick<RoleMark, 'role' | 'person'>): string {
  const short = mark.role === 'po' ? 'PO' : mark.role === 'techlead' ? 'Техлид' : 'Аналитик БФТ'
  return `${short}: ${mark.person ? mark.person.name : 'снят'}`
}

// ── Документ и вложения детальной страницы ─────────────────────────────────

export interface TaskAttachment { id: number; name: string; size?: number; created?: string }

/** Скачать файл задачи трекера через узел (трекер наружу может быть закрыт). От корня портала. */
export const attachmentPath = (taskId: number, attachmentId: number): string =>
  `api/bft-manager.attachment?task=${taskId}&id=${attachmentId}`

/** Документ БФТ заявки для левой колонки: полный, если собран, иначе быстрая версия. */
export interface BftDocument {
  kind: 'deep' | 'fast'
  label: string
  url: string
  note?: string
  downloads: { format: string; url: string }[]
  /** Полный БФТ ещё собирается или не собрался — показана быстрая версия. */
  pendingDeep?: string
}

export function documentOf(portal: Pick<PortalItem, 'artifacts'> | undefined): BftDocument | undefined {
  const deep = portal?.artifacts.find((a) => a.kind === 'deep')
  const fast = portal?.artifacts.find((a) => a.kind === 'fast')
  // Полный готов — у него есть выгрузка (bft-list.ts: downloads только у stage=ready).
  if (deep?.downloads?.length) return { kind: 'deep', label: deep.label, url: deep.url, ...(deep.note ? { note: deep.note } : {}), downloads: deep.downloads }
  if (fast) {
    return {
      kind: 'fast', label: fast.label, url: fast.url, ...(fast.note ? { note: fast.note } : {}), downloads: fast.downloads ?? [],
      ...(deep ? { pendingDeep: `Полный БФТ ${deep.note ?? 'ещё не готов'}` } : {}),
    }
  }
  return undefined
}

/**
 * Сведения заявки для детальной страницы — те же, что у вкладки «Информация» чата
 * (customer-form.sessionInfo): документы, Confluence, JIRA, форма запросов, материалы.
 *
 * Единственный адаптер данных портала: когда появится общий контракт «связанные документы
 * заявки» (customer-form), меняется только этот разбор и его загрузчик в client/portalApi.ts.
 * Полей может не быть (старый портал) — тогда null/пусто.
 */
export interface SessionInfoLite {
  files: { id: string; name: string; status: string; label: string }[]
  confluence: { url: string; title: string | null; publishedAt: string | null } | null
  jira: { url: string; key: string } | null
  demo?: { title: string; approved: boolean } | null
  bftFast?: { approvedAt: string | null; building: boolean } | null
  bftDeep?: { stage: 'building' | 'ready' | 'failed'; finishedAt: string | null } | null
  form?: FormLite | null
  /** Связанные документы заявки (общий контракт customer-form/src/request-docs.ts); старый портал — нет. */
  docs?: RequestDocs
}

/** Форма запросов (поле `form` sessionInfo, customer-form/src/info-form.ts) — что показывает доска. */
export interface FormLite {
  state: 'none' | 'draft' | 'sent' | 'revoked'
  link: string | null
  publishedAt: string | null
  to: string[]
  total: number
  answered: number
  unknown: number
  requiredOpen: number
  inbox: { id: string; at: string; author: string | null; addressees: string[]; saved: number; unknown: number; rebuild: { state: string; label: string } }[]
}

export function sessionInfoOf(value: unknown): SessionInfoLite {
  const v = (value ?? {}) as Record<string, unknown>
  const http = (u: unknown): u is string => typeof u === 'string' && /^https?:\/\//i.test(u)
  const str = (u: unknown): string | null => (typeof u === 'string' && u ? u : null)
  const obj = (u: unknown): Record<string, unknown> | undefined => (u && typeof u === 'object' ? u as Record<string, unknown> : undefined)
  const files = Array.isArray(v.files)
    ? (v.files as Record<string, unknown>[]).filter((f) => typeof f?.id === 'string' && typeof f.name === 'string').map((f) => ({
        id: f.id as string, name: f.name as string, status: String(f.status ?? ''), label: String(f.label ?? ''),
      }))
    : []
  const c = obj(v.confluence)
  const j = obj(v.jira)
  const out: SessionInfoLite = {
    files,
    confluence: c && http(c.url) ? { url: c.url, title: str(c.title), publishedAt: str(c.publishedAt) } : null,
    jira: j && http(j.url) && typeof j.key === 'string' ? { url: j.url, key: j.key } : null,
  }
  // Поля нового портала: нет поля — не знаем (undefined), null — портал сказал «нет».
  if ('demo' in v) { const d = obj(v.demo); out.demo = d ? { title: String(d.title ?? ''), approved: d.approved === true } : null }
  if ('bftFast' in v) { const f = obj(v.bftFast); out.bftFast = f ? { approvedAt: str(f.approvedAt), building: f.building === true } : null }
  if ('bftDeep' in v) {
    const d = obj(v.bftDeep)
    const stage = d?.stage === 'building' || d?.stage === 'ready' || d?.stage === 'failed' ? d.stage : undefined
    out.bftDeep = d && stage ? { stage, finishedAt: str(d.finishedAt) } : null
  }
  if ('form' in v) out.form = formLiteOf(v.form)
  const docs = requestDocsOf(v.docs)
  if (docs) out.docs = docs
  return out
}

function formLiteOf(value: unknown): FormLite | null {
  const f = (value && typeof value === 'object' ? value : null) as Record<string, unknown> | null
  const state = f?.state
  if (!f || (state !== 'none' && state !== 'draft' && state !== 'sent' && state !== 'revoked')) return null
  const num = (u: unknown) => (typeof u === 'number' && Number.isFinite(u) ? u : 0)
  const inbox = ((f.inbox as { items?: unknown } | undefined)?.items)
  return {
    state,
    link: typeof f.link === 'string' && /^https?:\/\//i.test(f.link) ? f.link : null,
    publishedAt: typeof f.publishedAt === 'string' ? f.publishedAt : null,
    to: Array.isArray(f.to) ? f.to.filter((t): t is string => typeof t === 'string') : [],
    total: num(f.total), answered: num(f.answered), unknown: num(f.unknown),
    requiredOpen: Array.isArray(f.requiredOpen) ? f.requiredOpen.length : 0,
    inbox: Array.isArray(inbox)
      ? (inbox as Record<string, unknown>[]).filter((i) => typeof i?.id === 'string' && typeof i.at === 'string').map((i) => {
          const r = (i.rebuild ?? {}) as Record<string, unknown>
          return {
            id: i.id as string, at: i.at as string, author: typeof i.author === 'string' ? i.author : null,
            addressees: Array.isArray(i.addressees) ? i.addressees.filter((a): a is string => typeof a === 'string') : [],
            saved: num(i.saved), unknown: num(i.unknown), rebuild: { state: String(r.state ?? 'unknown'), label: String(r.label ?? '') },
          }
        })
      : [],
  }
}

// ── Документы заявки — словами вкладки «Информация» ─────────────────────────
// Тексты и тона — те же, что в customer-form/src/client/statuses.ts (docStates): тест
// test/info-parity.test.mjs сверяет обе стороны на одних данных.

export type DocTone = 'ok' | 'wait' | 'progress' | 'error' | 'idle'
export interface DocState { tone: DocTone; label: string; note?: string }
export interface DocStates { demo: DocState; fast: DocState; deep: DocState; confluence: DocState; form: DocState }

/**
 * «Статус БФТ» без задачи проработки на доске БФТ — по факту документа и публикаций
 * (связанные документы), тем же текстом, что во «Информации» чата.
 */
export function bftDocLabel(docs: Pick<RequestDocs, 'bft'> | null | undefined): string {
  if (!docs) return 'задачи проработки на доске БФТ нет'
  return docs.bft.hasDocument ? `${docs.bft.label} (задачи на доске БФТ нет)` : `${docs.bft.label} · задачи на доске БФТ нет`
}

const FORM_STATE: Record<FormLite['state'], DocState> = {
  sent: { tone: 'ok', label: 'Отправлена' },
  draft: { tone: 'wait', label: 'Не отправлена' },
  revoked: { tone: 'error', label: 'Ссылка отозвана' },
  none: { tone: 'idle', label: 'Вопросов нет' },
}
const FAST_IDLE_NOTE = 'Соберётся в чате после подтверждения заявки.'
const DEEP_IDLE_NOTE = 'Соберётся после «Да, согласен» на первичных требованиях.'
const DEEP_FAILED_NOTE = 'Откройте документ, чтобы собрать заново.'

const confluenceState = (c: SessionInfoLite['confluence'] | RequestDocs['confluence'] | undefined, when: (iso: string) => string): DocState => c
  ? { tone: 'ok', label: 'Опубликован', note: `${c.title ? `«${c.title}»` : 'Страница БФТ'}${c.publishedAt ? ` · ${when(c.publishedAt)}` : ''}` }
  : { tone: 'idle', label: 'Не опубликован' }

/**
 * Статусы документов заявки. Есть связанные документы (`docs`) — слово и тон оттуда (их считает
 * портал), здесь только пометки со временем; старый портал — по полям sessionInfo.
 * Форма — по сводке «Формы запросов» (`form`), если она есть: там же черновик.
 */
export function docStates(info: Partial<Pick<SessionInfoLite, 'demo' | 'bftFast' | 'bftDeep' | 'confluence' | 'form' | 'docs'>>, when: (iso: string) => string = shortWhen): DocStates {
  const formState = (): DocState => {
    const f = info.form ?? info.docs?.form
    if (!f || f.state === 'none') return FORM_STATE.none
    const link = 'link' in f ? f.link : f.url
    return FORM_STATE[link ? 'sent' : f.state]
  }
  const docs = info.docs
  if (docs) {
    const { scenario, fast, deep } = docs
    const deepNote = deep.stage === 'none' ? DEEP_IDLE_NOTE
      : deep.stage === 'failed' ? DEEP_FAILED_NOTE
        : deep.stage === 'ready' ? (deep.at ? `собран ${when(deep.at)}` : undefined)
          : [deep.at ? `сборка с ${when(deep.at)}` : '', deep.stage === 'rebuilding' ? 'скачать можно готовую версию' : ''].filter(Boolean).join(' · ') || undefined
    const fastNote = fast.tone === 'idle' ? FAST_IDLE_NOTE : fast.at ? when(fast.at) : undefined
    return {
      demo: { tone: scenario.tone, label: scenario.label, ...(scenario.title ? { note: `«${scenario.title}»` } : {}) },
      fast: { tone: fast.tone, label: fast.label, ...(fastNote ? { note: fastNote } : {}) },
      deep: { tone: deep.tone, label: deep.label, ...(deepNote ? { note: deepNote } : {}) },
      confluence: confluenceState(docs.confluence, when),
      form: formState(),
    }
  }
  const { demo, bftFast: f, bftDeep: d } = info
  return {
    demo: demo
      ? { tone: demo.approved ? 'ok' : 'wait', label: demo.approved ? 'Согласован' : 'На согласовании', ...(demo.title ? { note: `«${demo.title}»` } : {}) }
      : { tone: 'idle', label: 'Не составлен' },
    fast: f
      ? f.building ? { tone: 'progress', label: 'Собирается' }
        : f.approvedAt ? { tone: 'ok', label: 'Согласован', note: when(f.approvedAt) } : { tone: 'wait', label: 'На согласовании' }
      : { tone: 'idle', label: 'Не собрана', note: FAST_IDLE_NOTE },
    deep: d
      ? d.stage === 'building' ? { tone: 'progress', label: 'Собирается' }
        : d.stage === 'failed' ? { tone: 'error', label: 'Не собран', note: DEEP_FAILED_NOTE }
          : { tone: 'ok', label: 'Готов', ...(d.finishedAt ? { note: `собран ${when(d.finishedAt)}` } : {}) }
      : { tone: 'idle', label: 'Не собран', note: DEEP_IDLE_NOTE },
    confluence: confluenceState(info.confluence, when),
    form: formState(),
  }
}

/** «4 дек., 18:00» — как в «Информации». */
export function shortWhen(iso: string): string {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : iso
}

/** Кого ждёт заявка: «заказчика», «PO», команды — для шапки детальной страницы. */
const WAIT: Record<string, string> = { customer: 'заказчика', po: 'PO', model: 'модель' }
export function waitingLabel(waitingFor: readonly string[] | undefined): string {
  return (waitingFor ?? []).map((w) => WAIT[w] ?? w.replace(/^team:/, '')).join(', ')
}

// ── История детальной страницы ──────────────────────────────────────────────

/** Событие хроники заявки (customer-form.lifecycle → timeline). */
export interface TimelineEntry { at: string; kind?: string; actor?: string; summary?: string }
export interface HistoryRow { at: string; text: string; sub: string; kind: 'portal' | 'role' | 'task'; now?: boolean }

const ACTOR: Record<string, string> = { customer: 'Заказчик', po: 'PO', model: 'Модель', system: 'Портал', team: 'Команда', board: 'Доска' }

/** История: хроника портала (нет — создание задачи и текущий статус) + отметки ролей доски, новые сверху. */
export function historyOf(card: Pick<Card, 'created' | 'since' | 'sinceExact' | 'status' | 'roleLog'>, timeline: readonly TimelineEntry[] | undefined, when: (iso: string) => string = shortWhen): HistoryRow[] {
  const base: HistoryRow[] = timeline?.length
    ? timeline.map((t) => ({ at: t.at, text: t.summary || t.kind || '', sub: `${when(t.at)}${t.actor ? ` · ${ACTOR[t.actor] ?? t.actor}` : ''}`, kind: 'portal' as const }))
    : [
        { at: card.created, text: 'Задача заведена', sub: when(card.created), kind: 'task' },
        { at: card.since, text: `В статусе «${card.status}»`, sub: `с ${when(card.since)}${card.sinceExact ? '' : ' (не позже)'}`, kind: 'task', now: true },
      ]
  const roles: HistoryRow[] = (card.roleLog ?? []).map((m) => ({ at: m.at, text: roleMarkLabel(m), sub: `${when(m.at)} · ${ACTOR.board}`, kind: 'role' }))
  return [...base, ...roles]
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (Date.parse(b.row.at) || 0) - (Date.parse(a.row.at) || 0) || b.i - a.i)
    .map(({ row }) => row)
    .slice(0, 40)
}

/** Вложение заявки в списке: откуда, подпись, ссылка или скачивание. */
export interface AttachmentRow { source: 'tracker' | 'material' | 'confluence' | 'jira' | 'portal'; key: string; label: string; note?: string; href?: string; download?: boolean }

/**
 * Все вложения заявки одним списком: ссылки Confluence и JIRA, прочие артефакты
 * портала (сценарий приёмки, хроника — документ БФТ показан отдельно), файлы задачи
 * в трекере, материалы диалога (их файл в задаче или чат заявки).
 */
export function attachmentsOf(card: Pick<Card, 'id' | 'attachments'>, portal: Pick<PortalItem, 'artifacts'> | undefined, info: SessionInfoLite | undefined, chatHref?: string, docs?: Pick<RequestDocs, 'confluence' | 'jira'>): AttachmentRow[] {
  const rows: AttachmentRow[] = []
  // Confluence и JIRA — из связанных документов (та же модель, что «Информация»); старый портал — из sessionInfo.
  const confluence = docs ? docs.confluence : info?.confluence
  const jira = docs ? docs.jira : info?.jira
  if (confluence) rows.push({ source: 'confluence', key: 'confluence', label: confluence.title ? `Confluence: ${confluence.title}` : 'Страница в Confluence', href: confluence.url, ...(confluence.publishedAt ? { note: `опубликовано ${confluence.publishedAt.slice(0, 10)}` } : {}) })
  if (jira) rows.push({ source: 'jira', key: 'jira', label: `JIRA: ${jira.key}`, href: jira.url, note: docs?.jira?.story ? `эпик · история ${docs.jira.story.key}` : 'эпик / задача' })
  for (const a of portal?.artifacts ?? []) {
    if (a.kind === 'deep' || a.kind === 'fast' || a.kind === 'ticket' || a.kind === 'form') continue
    rows.push({ source: 'portal', key: `portal:${a.kind}`, label: a.label, href: a.url, ...(a.note ? { note: a.note } : {}) })
  }
  for (const f of card.attachments) {
    rows.push({ source: 'tracker', key: `tracker:${f.id}`, label: f.name, href: attachmentPath(card.id, f.id), download: true, note: ['файл задачи', f.size ? sizeLabel(f.size) : ''].filter(Boolean).join(' · ') })
  }
  for (const f of info?.files ?? []) {
    // Разобранный материал портал кладёт в задачу файлом «M1-….md» — скачиваем его; нет — ведём в чат заявки.
    const file = card.attachments.find((a) => a.name.toLowerCase().startsWith(`${f.id.toLowerCase()}-`))
    const href = file ? attachmentPath(card.id, file.id) : chatHref
    rows.push({
      source: 'material', key: `material:${f.id}`, label: `${f.id} ${f.name}`,
      note: f.status === 'pending' ? 'материал диалога · разбирается…' : `материал диалога${f.label ? ` · ${f.label}` : ''}`,
      ...(href ? { href, ...(file ? { download: true } : {}) } : {}),
    })
  }
  return rows
}

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`
}

export interface MoveRequest {
  kind: BoardKind
  taskId: number
  status: string
  /** Ответственный: обязателен для «Ожидает PO», если у запроса его ещё нет. */
  assigneeId?: number
  /** Куда прикрепить запрос при «Ожидает PO»: id существующего БФТ или новая задача проработки. */
  attachTo?: number | 'new'
}

export interface MoveResult {
  card: Card
  /** Задача проработки БФТ, к которой прикреплён запрос (новая или существующая). */
  bft?: { id: number; title: string; created: boolean }
}

/** Статус запроса, пока по нему идёт проработка БФТ. */
export const STATUS_IN_BFT = 'Проработка БФТ'

/** «Классификация → В мою команду»: заявка уходит на старт воронки «Проработка БФТ» (колонка Backlog). */
export interface IntakeRequest {
  taskId: number
  /** Заметка PO: уходит комментарием в заявку и в проработку БФТ. */
  note?: string
}

export interface IntakeResult {
  bft: { id: number; title: string; created: boolean }
  /** Статус запроса после передачи. */
  status: string
}

const DAY = 24 * 60 * 60 * 1000

/** Полных суток в статусе. */
export function daysSince(iso: string, now: number = Date.now()): number {
  const from = Date.parse(iso)
  return Number.isFinite(from) ? Math.max(0, Math.floor((now - from) / DAY)) : 0
}

/** Сколько висит — по-человечески: «5 ч», «3 дн». */
export function ageLabel(iso: string, now: number = Date.now()): string {
  const from = Date.parse(iso)
  if (!Number.isFinite(from)) return '—'
  const hours = Math.max(0, Math.floor((now - from) / (60 * 60 * 1000)))
  return hours < 24 ? `${hours} ч` : `${Math.floor(hours / 24)} дн`
}

export type SlaTone = 'neutral' | 'warning' | 'danger'

/**
 * Норма статуса в сутках: [внимание, просрочка]. Проработка документа законно идёт дольше
 * разбора входящего — единая планка «неделя» красила почти всю доску, и красное перестало
 * что-то значить. Статуса нет в таблице — 3 и 7 суток.
 */
export const SLA_DAYS: Readonly<Record<string, readonly [warn: number, overdue: number]>> = {
  'Создан': [2, 5],
  'Ожидает PO': [1, 3],
  'Проработка БФТ': [7, 14],
  'Оценка': [3, 7],
  'Backlog': [3, 7],
  'Взято в аналитику': [7, 14],
  'Первичный БФТ': [3, 7],
  'Ожидает согласования': [3, 7],
}
const SLA_DEFAULT = [3, 7] as const

/**
 * SLA в статусе по норме статуса (SLA_DAYS). Финальные статусы SLA не копят.
 * Ждём только заказчика — часы идут у него: не выше «внимания».
 */
export function slaTone(status: string, iso: string, now: number = Date.now(), waitingFor: readonly string[] = []): SlaTone {
  if (FINAL_STATUSES.includes(status)) return 'neutral'
  const [warn, overdue] = SLA_DAYS[status] ?? SLA_DEFAULT
  const days = daysSince(iso, now)
  const tone: SlaTone = days >= overdue ? 'danger' : days >= warn ? 'warning' : 'neutral'
  const customerOnly = waitingFor.length > 0 && waitingFor.every((w) => w === 'customer')
  return tone === 'danger' && customerOnly ? 'warning' : tone
}

/**
 * Отметка смены статуса — комментарий задачи Vikunja. Перемещение между
 * колонками не меняет даже `updated` задачи, поэтому момент входа в статус
 * хранится здесь: его видит и PO в карточке Vikunja.
 */
export function statusComment(from: string, to: string, extra = ''): string {
  return `<p>🔀 Статус: «${escapeHtml(from)}» → «${escapeHtml(to)}»</p>${extra}`
}

const STATUS_RE = /Статус: «(.+?)» → «(.+?)»/

/** Целевой статус из комментария-отметки (или undefined). */
export function statusOfComment(html: string): string | undefined {
  const m = STATUS_RE.exec(html.replace(/&laquo;/g, '«').replace(/&raquo;/g, '»'))
  return m ? unescapeHtml(m[2]) : undefined
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function unescapeHtml(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

/** Куда ведёт клик по задаче (ADR-0020): чат заявки в портале — история, артефакты, можно продолжить;
 *  нет чата — карточка Vikunja, если трекер открывается снаружи. sessions — taskId → сессия портала. */
export type OpenTarget = { kind: 'chat'; sessionId: string; href: string } | { kind: 'tracker'; url: string } | { kind: 'none' }

/** «Доступ для ИИ-агентов» портала (customer-form, ADR-0023) — от корня портала, без ведущего «/». */
export const ASSISTANT_PATH = './?workspace=bft'
export const ACCESS_PATH = 'api/customer-form.mcpAccess'

/** «Настройки → Источники инициатив»: портал по ?settings= сам открывает раздел настроек (customer-form, openPortalSettingsFromLink). */
export const SETTINGS_HREF = '/?settings=initiatives'
/**
 * Путь портала → относительный к <base> страницы. Портал живёт и в корне домена, и под префиксом
 * (https://host/bft/ за nginx): ведущий «/» ушёл бы в корень домена мимо портала (там — другой сервис, 502).
 */
export const portalRelative = (path: string): string => path.replace(/^\/+/, '')

export function openTarget(card: Pick<Card, 'id' | 'url' | 'links'>, sessions: ReadonlyMap<number, string>): OpenTarget {
  // Заявки из источников инициатив (ADR-0033, сессия src-…) чата не имеют — ведём в трекер.
  const sessionId = [sessions.get(card.id), ...card.links.map((l) => sessions.get(l.id))].find((s): s is string => !!s && !s.startsWith('src-'))
  if (sessionId) return { kind: 'chat', sessionId, href: `./?session=${encodeURIComponent(sessionId)}` }
  if (card.url) return { kind: 'tracker', url: card.url }
  return { kind: 'none' }
}

/**
 * Куда ведёт вкладка «БФТ», пока полная БФТ не сгенерирована: в обычный диалог DeepSeek.
 * У заявки есть сессия портала — в неё (src-… из воронки DSH заводит под тем же id: dialog.ts);
 * заявку в диалоге не описывали (задача из трекера) или её ведёт внешний агент через MCP — новая сессия.
 */
export type DialogTarget = { kind: 'session'; sessionId: string; href: string } | { kind: 'new'; href: string }
export const NEW_SESSION_PATH = '/'
export function dialogTarget(sessionId: string | undefined): DialogTarget {
  return sessionId && !sessionId.startsWith('mcp-')
    ? { kind: 'session', sessionId, href: `./?session=${encodeURIComponent(sessionId)}` }
    : { kind: 'new', href: NEW_SESSION_PATH }
}

/** Ответ портала customer-form.bftList → taskId → сессия. */
export function sessionsOf(list: unknown): Map<number, string> {
  const items = (list as { items?: Array<{ taskId?: unknown; sessionId?: unknown }> } | null)?.items ?? []
  return new Map(items.flatMap((i) => (typeof i.taskId === 'number' && typeof i.sessionId === 'string' ? [[i.taskId, i.sessionId] as [number, string]] : [])))
}

/**
 * С какой стороны раскрывается меню портала. У заказчика кнопка «Меню» в левом углу —
 * список раскрывается вправо; у администратора она справа (styles.ts: right: 52px) —
 * список раскрывается влево, иначе уходит за край экрана.
 */
export function menuAlign(role: string | undefined): 'start' | 'end' {
  return role === 'admin' ? 'end' : 'start'
}

// ── Канбан и детальная страница ─────────────────────────────────────────────

/** Колонка канбана: статус воронки и видимые (после поиска и фильтра) карточки. */
export interface Lane {
  bucketId: number
  title: string
  /** Всего задач в статусе, без учёта фильтров. */
  total: number
  cards: Card[]
  /** Финальный статус: в конце доски, по умолчанию свёрнут. */
  final: boolean
}

/**
 * Колонки канбана: рабочие статусы в порядке воронки, финальные — в конце.
 * Карточки внутри — дольше всех висящие сверху.
 */
export function lanesOf(board: Pick<Board, 'columns'>, match: (card: Card) => boolean = () => true): Lane[] {
  const lanes = board.columns.map((column): Lane => ({
    bucketId: column.bucketId,
    title: column.title,
    total: column.count,
    cards: column.cards.filter(match).sort((a, b) => Date.parse(a.since) - Date.parse(b.since)),
    final: FINAL_STATUSES.includes(column.title),
  }))
  return [...lanes.filter((l) => !l.final), ...lanes.filter((l) => l.final)]
}

/**
 * Свёрнута ли колонка. Пустая — всегда узкая полоса (место на доске — карточкам; бросить
 * карточку на полосу можно). Непустую сворачивает и разворачивает PO — его выбор важнее
 * умолчания «финальные свёрнуты».
 */
export function laneCollapsed(lane: Pick<Lane, 'title' | 'total' | 'final'>, choice: Readonly<Record<string, boolean>> = {}): boolean {
  if (lane.total === 0) return true
  return choice[lane.title] ?? lane.final
}

/** Никто не назначен: ни PO, ни техлида, ни аналитика (ADR-0032). */
export const unassigned = (card: Pick<Card, 'assignee' | 'roles'>): boolean => !card.assignee && !card.roles?.po && !card.roles?.techlead

/** Чего ждёт заявка портала (lifecycle.waitingFor) — для SLA и подсказки на карточке. */
const waitingOf = (portal: ReadonlyMap<number, Pick<PortalItem, 'lifecycle'>> | undefined, card: Pick<Card, 'id' | 'links'>): string[] =>
  (portal?.get(card.id) ?? card.links.map((l) => portal?.get(l.id)).find(Boolean))?.lifecycle?.waitingFor ?? []

/** Сводка над доской: сколько в работе, просрочено, требует внимания, без ответственных. */
export function boardStats(board: Pick<Board, 'columns'>, now: number = Date.now(), portal?: ReadonlyMap<number, Pick<PortalItem, 'lifecycle'>>): { active: number; overdue: number; warning: number; unassigned: number } {
  const cards = board.columns.flatMap((c) => c.cards).filter((c) => !FINAL_STATUSES.includes(c.status))
  const tones = cards.map((c) => slaTone(c.status, c.since, now, waitingOf(portal, c)))
  return {
    active: cards.length,
    overdue: tones.filter((t) => t === 'danger').length,
    warning: tones.filter((t) => t === 'warning').length,
    unassigned: cards.filter(unassigned).length,
  }
}

// ── Фильтры доски ────────────────────────────────────────────────────────────

/** Быстрый фильтр сводки: цифры сводки — они же фильтры. */
export type QuickFilter = 'all' | 'overdue' | 'warning' | 'unassigned'

/**
 * Карточка проходит поиск, фильтр «Участник» и быстрый фильтр.
 * owner: 'all' | 'none' (никто не назначен) | id человека — в любой из трёх ролей:
 * PO находит свои заявки, даже если исполнитель в трекере — аналитик.
 */
export function cardFilter(query: string, owner: string, quick: QuickFilter = 'all', now: number = Date.now(), portal?: ReadonlyMap<number, Pick<PortalItem, 'lifecycle'>>): (card: Card) => boolean {
  const q = query.trim().toLowerCase().replace(/^#/, '')
  return (card) => {
    if (owner === 'none' && !unassigned(card)) return false
    if (owner !== 'all' && owner !== 'none' && !rolePeople(card).some((r) => String(r.person.id) === owner)) return false
    if (quick === 'unassigned' && !unassigned(card)) return false
    if (quick === 'overdue' || quick === 'warning') {
      const tone = slaTone(card.status, card.since, now, waitingOf(portal, card))
      if (tone !== (quick === 'overdue' ? 'danger' : 'warning')) return false
    }
    return !q || card.title.toLowerCase().includes(q) || String(card.id) === q
  }
}

/** Подпись фильтра «Участник». */
export function ownerLabel(owner: string, people: readonly Person[]): string {
  if (owner === 'all') return 'Все'
  if (owner === 'none') return 'Никто не назначен'
  return people.find((p) => String(p.id) === owner)?.name ?? '…'
}

// ── Карточка доски: только важное ───────────────────────────────────────────

/** Назначенные роли задачи по порядку ROLES; пустые не показываем. */
export function rolePeople(card: Pick<Card, 'assignee' | 'roles'>): { role: RoleSpec; person: Person }[] {
  return ROLES.flatMap((role) => {
    const person = role.key === 'analyst' ? card.assignee : card.roles?.[role.key]
    return person ? [{ role, person }] : []
  })
}

/** Статусы запроса, на которых у него уже должна быть проработка БФТ: её нет — это сигнал. */
const BFT_EXPECTED: readonly string[] = ['Оценка', 'В работу: влёт этого квартала', 'В работу: в следующий квартал']

export interface CardView {
  /** Бейдж SLA — только когда есть что сказать (внимание или просрочка); иначе возраст — в подсказке. */
  sla?: { tone: Exclude<SlaTone, 'neutral'>; label: string }
  age: string
  roles: { role: RoleSpec; person: Person }[]
  /** Стадия документа в портале; mine — ждут PO: действие за владельцем доски. */
  stage?: { text: string; mine: boolean }
  /**
   * Связь с другой воронкой: у запроса — задача проработки; её нет, но документ есть — его
   * состояние (связанные документы, bftChipOf); нет ничего, а пора — «без БФТ». У БФТ — число запросов.
   */
  link?: { kind: 'bft'; id: number; text: string } | { kind: 'doc'; text: string; title: string } | { kind: 'missing'; text: string } | { kind: 'requests'; text: string }
  hasHtml: boolean
}

export function cardView(kind: BoardKind, card: Card, portal: Pick<PortalItem, 'stageLabel' | 'lifecycle' | 'docs'> | undefined, now: number = Date.now()): CardView {
  const waiting = portal?.lifecycle?.waitingFor ?? []
  const tone = slaTone(card.status, card.since, now, waiting)
  const age = `${card.sinceExact ? '' : '≥ '}${ageLabel(card.since, now)}`
  const bft = card.links[0]
  const link: CardView['link'] = kind === 'requests'
    ? bft ? { kind: 'bft', id: bft.id, text: `БФТ #${bft.id}${bft.status ? ` · ${bft.status}` : ''}` }
      : portal?.docs?.bft.hasDocument ? (({ text, title }) => ({ kind: 'doc' as const, text, title }))(bftChipOf(undefined, portal.docs))
        : BFT_EXPECTED.includes(card.status) ? { kind: 'missing', text: 'без БФТ' } : undefined
    : card.links.length ? { kind: 'requests', text: `Запросов: ${card.links.length}` } : undefined
  return {
    ...(tone !== 'neutral' ? { sla: { tone, label: age } } : {}),
    age,
    roles: rolePeople(card),
    ...(portal?.stageLabel ? { stage: { text: portal.stageLabel, mine: waiting.includes('po') } } : {}),
    ...(link ? { link } : {}),
    hasHtml: kind === 'bft' && card.hasHtml,
  }
}

export type Tab = 'requests' | 'board' | 'classify' | 'quarter'

/** Раздел детальной страницы: вкладки «БФТ · BPX · Планирование» и полная карта Blueprint.
 *  Вкладки «Заявка» нет: её сайдбар — «Информация» во вкладке «БФТ», бриф и чат заявки — в диалоге DeepSeek. */
export type Section = 'bft' | 'bpx' | 'plan' | 'blueprint'
export const SECTIONS: readonly Section[] = ['bft', 'bpx', 'plan', 'blueprint']

/** Адрес страницы: раздел и, если открыта карточка, номер задачи и вкладка. */
export interface Route { tab: Tab; taskId?: number; section?: Section }

/**
 * #bft, #bft/classify → «Классификация» (ADR-0033; старый #bft/requests без номера — туда же:
 * «Сбор идей» убран, заявки живут в «Inbox» и в «Проработке БФТ»); #bft/board → доска БФТ;
 * #bft/quarter → квартальный план; #bft/requests/12, #bft/board/40 → детальная страница задачи,
 * #bft/board/40/bpx — её вкладка (…/blueprint — полная карта Blueprint; старый …/request — тоже БФТ:
 * вкладка «Заявка» убрана). Иначе страница закрыта.
 */
export function parseRoute(hash: string): Route | null {
  if (/^#bft(?:\/classify|\/requests)?\/?$/.test(hash)) return { tab: 'classify' }
  if (/^#bft\/quarter\/?$/.test(hash)) return { tab: 'quarter' }
  const m = /^#bft(?:\/(requests|board)(?:\/(\d+)(?:\/([a-z]+))?)?)?\/?$/.exec(hash)
  if (!m) return null
  const tab: Tab = m[1] === 'board' ? 'board' : 'requests'
  if (!m[2]) return { tab: m[1] === 'board' ? 'board' : 'classify' }
  if (m[3] === 'request') return { tab, taskId: Number(m[2]), section: 'bft' }
  const section = SECTIONS.find((x) => x === m[3])
  if (m[3] && !section) return null
  return section ? { tab, taskId: Number(m[2]), section } : { tab, taskId: Number(m[2]) }
}

export function routeHash(route: Route | null): string {
  if (!route) return ''
  if (route.tab === 'classify' || (route.tab === 'requests' && route.taskId === undefined)) return '#bft/classify'
  if (route.tab === 'quarter') return '#bft/quarter'
  const base = route.tab === 'board' ? '#bft/board' : '#bft'
  if (route.taskId === undefined) return base
  return `${route.tab === 'board' ? '#bft/board' : '#bft/requests'}/${route.taskId}${route.section ? `/${route.section}` : ''}`
}

/** Воронки меню ☰ «Управление БФТ» — в порядке работы: от идей до квартального плана. */
export const FUNNELS: readonly { tab: Tab; label: string }[] = [
  { tab: 'classify', label: 'Классификация' },
  { tab: 'board', label: 'Проработка БФТ' },
  { tab: 'quarter', label: 'Квартальный план' },
]
export const funnelLabel = (tab: Tab): string => FUNNELS.find((f) => f.tab === tab)?.label ?? 'Управление БФТ'

/** Задача по номеру: сначала на доске раздела, затем на соседней (ссылка могла устареть). */
export function findCard(data: Pick<Overview, 'requests' | 'bft'>, tab: Tab, id: number): { kind: BoardKind; card: Card } | undefined {
  const order: BoardKind[] = tab === 'board' ? ['bft', 'requests'] : ['requests', 'bft']
  for (const kind of order) {
    const card = data[kind].columns.flatMap((c) => c.cards).find((c) => c.id === id)
    if (card) return { kind, card }
  }
  return undefined
}

/** Описание задачи Vikunja (HTML редактора) → обычный текст с абзацами. */
export function plainText(html: string | undefined): string {
  if (!html) return ''
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ── Связанные документы заявки (контракт с customer-form/src/request-docs.ts) ──────────

/**
 * Связанные документы заявки — одна модель с вкладкой «Информация» чата: портал считает её
 * одной функцией (requestDocs) и отдаёт в customer-form.bftList (`docs` у заявки),
 * customer-form.sessionInfo (`docs`) и customer-form.requestDocs (GET ?session=, без кэша).
 * Пути `url` — от корня портала с ведущим «/» (portalPath делает их относительными для доски).
 */
export interface DocRow { tone: DocTone; label: string; at?: string; url?: string }
export type BftDocState = 'shipped' | 'published' | 'ready' | 'building' | 'failed' | 'target' | 'fast' | 'none'
export interface RequestDocs {
  target?: { revision: string; at: string; url: string }
  reviewedAt?: string
  taskId: number
  sessionId: string
  bft: { state: BftDocState; tone: DocTone; label: string; hasDocument: boolean }
  scenario: DocRow & { title?: string }
  fast: DocRow
  deep: DocRow & { stage: 'none' | 'building' | 'rebuilding' | 'ready' | 'failed'; downloads: { format: string; url: string }[] }
  confluence: { url: string; title: string | null; publishedAt: string | null } | null
  jira: { key: string; url: string; epic?: { key: string; url: string }; story?: { key: string; url: string }; shippedAt?: string } | null
  form: { state: 'draft' | 'sent' | 'revoked'; url: string | null; total: number; answered: number } | null
}

/** Маршрут портала для детальной страницы (опрос, пока открыта). */
export const REQUEST_DOCS_PATH = 'api/customer-form.requestDocs'
/** Опрос детальной страницы: хроника, входящие, связанные документы (портал отдаёт без кэша). */
export const REQUEST_REFRESH_MS = 5_000
/** Доска и список заявок портала: открыта детальная страница — чаще (статус двигает и цикл), иначе раз в минуту. */
export const boardRefreshMs = (detailOpen: boolean): number => (detailOpen ? 15_000 : 60_000)

/** Путь портала «/api/…» → относительный от корня страницы (document.baseURI). */
export const portalPath = (url: string): string => url.replace(/^\/+/, '')

const TONES: readonly DocTone[] = ['ok', 'progress', 'wait', 'error', 'idle']
const BFT_DOC_STATES: readonly BftDocState[] = ['shipped', 'published', 'ready', 'building', 'failed', 'target', 'fast', 'none']

/** Ответ портала (docs) → RequestDocs; не та форма (старый портал) — undefined. */
export function requestDocsOf(value: unknown): RequestDocs | undefined {
  const v = value as Record<string, any> | null | undefined
  if (!v || typeof v !== 'object' || typeof v.taskId !== 'number' || typeof v.sessionId !== 'string') return undefined
  const row = (r: any): DocRow | undefined => r && TONES.includes(r.tone) && typeof r.label === 'string'
    ? { tone: r.tone, label: r.label, ...(typeof r.at === 'string' ? { at: r.at } : {}), ...(typeof r.url === 'string' ? { url: r.url } : {}) }
    : undefined
  const b = v.bft
  const scenario = row(v.scenario), fast = row(v.fast), deep = row(v.deep)
  if (!b || !BFT_DOC_STATES.includes(b.state) || typeof b.label !== 'string' || !scenario || !fast || !deep) return undefined
  const http = (u: unknown): u is string => typeof u === 'string' && /^https?:\/\//i.test(u)
  const ref = (x: any) => (x && typeof x.key === 'string' && http(x.url) ? { key: x.key as string, url: x.url as string } : undefined)
  const c = v.confluence, j = v.jira, f = v.form
  const epic = ref(j?.epic), story = ref(j?.story)
  return {
    taskId: v.taskId,
    sessionId: v.sessionId,
    ...(typeof v.target?.revision === 'string' && typeof v.target.at === 'string' && typeof v.target.url === 'string'
      && v.target.url.startsWith('/api/customer-form.targetBft?') ? { target: { revision: v.target.revision, at: v.target.at, url: v.target.url } } : {}),
    ...(typeof v.reviewedAt === 'string' ? { reviewedAt: v.reviewedAt } : {}),
    bft: { state: b.state, tone: TONES.includes(b.tone) ? b.tone : 'idle', label: b.label, hasDocument: b.hasDocument === true },
    scenario: { ...scenario, ...(typeof v.scenario.title === 'string' ? { title: v.scenario.title } : {}) },
    fast,
    deep: {
      ...deep,
      stage: ['none', 'building', 'rebuilding', 'ready', 'failed'].includes(v.deep.stage) ? v.deep.stage : 'none',
      downloads: Array.isArray(v.deep.downloads) ? v.deep.downloads.filter((d: any) => typeof d?.format === 'string' && typeof d.url === 'string').map((d: any) => ({ format: d.format, url: d.url })) : [],
    },
    confluence: c && http(c.url) ? { url: c.url, title: typeof c.title === 'string' ? c.title : null, publishedAt: typeof c.publishedAt === 'string' ? c.publishedAt : null } : null,
    jira: j && typeof j.key === 'string' && http(j.url)
      ? { key: j.key, url: j.url, ...(epic ? { epic } : {}), ...(story ? { story } : {}), ...(typeof j.shippedAt === 'string' ? { shippedAt: j.shippedAt } : {}) }
      : null,
    form: f && ['draft', 'sent', 'revoked'].includes(f.state)
      ? { state: f.state, url: typeof f.url === 'string' ? f.url : null, total: Number(f.total) || 0, answered: Number(f.answered) || 0 }
      : null,
  }
}

/**
 * Чип БФТ на карточке запроса: задача проработки на доске БФТ — её статус; нет задачи,
 * но документ есть — его состояние («БФТ · опубликован»); нет ничего — «без БФТ».
 */
export function bftChipOf(link: LinkRef | undefined, docs: Pick<RequestDocs, 'bft'> | undefined): { kind: 'task' | 'doc' | 'none'; text: string; title: string } {
  if (link) return { kind: 'task', text: `БФТ${link.status ? ` · ${link.status}` : ''}`, title: `БФТ #${link.id}: ${link.title}${link.status ? ` — ${link.status}` : ''}` }
  if (docs?.bft.hasDocument) {
    const short: Record<BftDocState, string> = { shipped: 'в JIRA', published: 'опубликован', ready: 'готов', building: 'собирается', failed: 'не собран', target: 'черновик', fast: 'быстрая версия', none: '' }
    return { kind: 'doc', text: `БФТ · ${short[docs.bft.state]}`, title: `${docs.bft.label}. Задачи проработки на доске БФТ нет.` }
  }
  return { kind: 'none', text: 'без БФТ', title: docs ? docs.bft.label : 'БФТ ещё не заведён' }
}

/**
 * «Связанный БФТ» детальной страницы без связанной задачи: что с документом на самом деле
 * (вместо «появится в «Ожидает PO»» при готовом и опубликованном БФТ).
 */
export function linkedBftNote(docs: Pick<RequestDocs, 'bft'> | undefined, hasChat: boolean): string {
  if (docs?.bft.hasDocument) return `${docs.bft.label}. Задачи проработки на доске БФТ нет — её заводит перенос в «Ожидает PO».`
  if (docs) return `${docs.bft.label}. Задача проработки на доске БФТ заводится переносом в «Ожидает PO».`
  return hasChat ? 'Задачи проработки на доске БФТ нет — её заводит перенос в «Ожидает PO».' : 'Задачи проработки на доске БФТ нет.'
}

/** Заявка портала (customer-form.bftList): стадия документа, артефакты, вопросы формы. */
export interface PortalArtifact { kind: string; label: string; url: string; note?: string; downloads?: { format: string; url: string }[] }
export interface PortalItem {
  reviewed?: boolean
  taskId: number
  sessionId: string
  stageLabel: string
  chatUrl?: string
  questions?: { total: number; answered: number }
  lifecycle?: { stage: string; waitingFor: string[]; round: number }
  artifacts: PortalArtifact[]
  /** Связанные документы (customer-form/src/request-docs.ts); нет у старого портала. */
  docs?: RequestDocs
}

/** Ответ customer-form.bftList → taskId → заявка портала; мусор мимо. */
export function portalItemsOf(list: unknown): Map<number, PortalItem> {
  const items = (list as { items?: unknown[] } | null)?.items ?? []
  const out = new Map<number, PortalItem>()
  for (const raw of items) {
    const i = raw as Record<string, unknown>
    if (typeof i?.taskId !== 'number' || typeof i.sessionId !== 'string') continue
    const artifacts = Array.isArray(i.artifacts)
      ? (i.artifacts as Record<string, unknown>[]).filter((a) => typeof a?.url === 'string' && typeof a.label === 'string').map((a): PortalArtifact => ({
          kind: String(a.kind ?? ''),
          label: a.label as string,
          url: a.url as string,
          ...(typeof a.note === 'string' ? { note: a.note } : {}),
          ...(Array.isArray(a.downloads) ? { downloads: (a.downloads as { format: string; url: string }[]).filter((d) => typeof d?.url === 'string') } : {}),
        }))
      : []
    const q = i.questions as PortalItem['questions'] | undefined
    const lc = i.lifecycle as PortalItem['lifecycle'] | undefined
    const docs = requestDocsOf(i.docs)
    out.set(i.taskId, {
      taskId: i.taskId,
      sessionId: i.sessionId,
      ...(i.reviewed === true ? { reviewed: true } : {}),
      stageLabel: typeof i.stageLabel === 'string' ? i.stageLabel : '',
      ...(typeof i.chatUrl === 'string' ? { chatUrl: i.chatUrl } : {}),
      ...(q && typeof q.total === 'number' ? { questions: { total: q.total, answered: Number(q.answered) || 0 } } : {}),
      ...(lc && typeof lc.stage === 'string' ? { lifecycle: { stage: lc.stage, waitingFor: Array.isArray(lc.waitingFor) ? lc.waitingFor : [], round: Number(lc.round) || 0 } } : {}),
      artifacts,
      ...(docs ? { docs } : {}),
    })
  }
  return out
}

/** Заявка портала задачи: её собственная или первого связанного запроса (у задачи «Проработка БФТ»). */
export function portalItemOf(card: Pick<Card, 'id' | 'links'>, items: ReadonlyMap<number, PortalItem>): PortalItem | undefined {
  return items.get(card.id) ?? card.links.map((l) => items.get(l.id)).find((i): i is PortalItem => !!i)
}

// ————— Классификация инициатив (ADR-0033): воронка из источников, данные — customer-form.initiatives —————

export type Verdict = 'mine' | 'not_mine' | 'unsure'
export interface InitiativeView {
  key: string
  ref?: string
  title: string
  text: string
  link?: string
  fields: Record<string, string>
  row: number
  gone?: boolean
  changed?: boolean
  status: 'new' | 'classified' | 'queued' | 'rejected' | 'failed'
  classification?: { verdict: Verdict; confidence: number; reason: string; signals: string[]; model: string; at: string }
  error?: string
  queued?: { taskId: number; url: string; at: string; by?: string; auto: boolean }
  decided?: { action: 'queue' | 'reject'; by?: string; at: string; note?: string }
  /** Заявка заведена вручную (чат портала), а не из источника. */
  manual?: { taskId: number; url: string; sessionId: string }
  sourceId: string
}
export interface FunnelView {
  running: boolean
  phase: string
  configured: boolean
  sources: { id: string; title: string; url: string; enabled: boolean }[]
  lastRun: { at: string; finishedAt?: string; by?: string; fetched: number; added: number; changed: number; classified: number; errors: string[] } | null
  items: InitiativeView[]
}

/** Что запускают кнопки шапки: `load` — «Загрузить» (только источники), `all` — «Разобрать сейчас» (источники и подсказки модели). */
export type FunnelSyncMode = 'load' | 'all'

/**
 * Что показать после прогона, который запустил PO: сводки в шапке нет, поэтому — только то, что требует
 * действия. Ошибки источника и модели (не больше трёх строк), «источник не настроен» и «ничего не прочитано».
 * Всё в порядке — пустая строка.
 */
export function runProblem(view: Pick<FunnelView, 'configured' | 'lastRun'>): string {
  const run = view.lastRun
  if (!view.configured) return 'Источник инициатив не настроен: добавьте ссылку на Google Таблицу в «Настройки → Источники инициатив».'
  if (!run) return ''
  if (run.errors.length) {
    const shown = run.errors.slice(0, 3).join('\n')
    return run.errors.length > 3 ? `${shown}\nи ещё ${run.errors.length - 3}` : shown
  }
  if (!run.fetched) return 'Из источника ничего не прочитано: проверьте ссылку, лист и доступ «всем, у кого есть ссылка» в «Настройки → Источники инициатив».'
  return ''
}

export type FunnelLaneId = 'inbox' | 'team' | 'not_mine'
export const FUNNEL_LANES: { id: FunnelLaneId; title: string; tone: string; hint: string }[] = [
  { id: 'inbox', title: 'Inbox', tone: 'neutral', hint: 'новые инициативы и заявки — решите, чья это зона' },
  { id: 'team', title: 'В мою команду', tone: 'success', hint: 'перенесите сюда — заявка встанет на старт «Проработки БФТ»' },
  { id: 'not_mine', title: 'Не моя зона', tone: 'neutral', hint: 'перенесите сюда то, что вам не подходит' },
]

/** Колонка воронки по решению PO: подсказка модели колонку не определяет. */
export function funnelLane(item: InitiativeView): FunnelLaneId {
  if (item.status === 'queued') return 'team'
  if (item.status === 'rejected') return 'not_mine'
  return 'inbox'
}

const VERDICT_RANK: Record<string, number> = { mine: 0, unsure: 1, not_mine: 2 }

/** Инициативы по колонкам; пропавшие из источника — в конце колонки, в «Inbox» «моя зона» выше, внутри — по уверенности. */
export function funnelLanes(items: readonly InitiativeView[], query = ''): Record<FunnelLaneId, InitiativeView[]> {
  const q = query.trim().toLowerCase()
  const lanes = Object.fromEntries(FUNNEL_LANES.map((l) => [l.id, [] as InitiativeView[]])) as Record<FunnelLaneId, InitiativeView[]>
  for (const item of items) {
    if (q && !`${item.ref ?? ''} ${item.title}`.toLowerCase().includes(q)) continue
    lanes[funnelLane(item)].push(item)
  }
  const rank = (i: InitiativeView) => (i.classification ? VERDICT_RANK[i.classification.verdict] ?? 3 : 3)
  for (const list of Object.values(lanes)) list.sort((a, b) => Number(!!a.gone) - Number(!!b.gone) || rank(a) - rank(b) || (b.classification?.confidence ?? 0) - (a.classification?.confidence ?? 0) || a.row - b.row)
  return lanes
}

export const percent = (confidence: number) => `${Math.round(confidence * 100)}%`
