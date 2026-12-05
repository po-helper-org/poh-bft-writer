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
export const FINAL_STATUSES: readonly string[] = ['Отменено', 'Отменен', 'Утвержден заказчиком', 'В работу: влёт этого квартала', 'В работу: в следующий квартал']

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
  /** Роли сверх исполнителя: последние отметки-комментарии задачи (ADR-0031). */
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

// ── Роли заявки (ADR-0031) ───────────────────────────────────────────────────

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

/** Ответ customer-form.sessionInfo: что из него берёт детальная страница. Полей может не быть (старый портал). */
export interface SessionInfoLite {
  files: { id: string; name: string; status: string; label: string }[]
  confluence: { url: string; title: string | null; publishedAt: string | null } | null
  jira: { url: string; key: string } | null
}

export function sessionInfoOf(value: unknown): SessionInfoLite {
  const v = (value ?? {}) as Record<string, unknown>
  const http = (u: unknown): u is string => typeof u === 'string' && /^https?:\/\//i.test(u)
  const files = Array.isArray(v.files)
    ? (v.files as Record<string, unknown>[]).filter((f) => typeof f?.id === 'string' && typeof f.name === 'string').map((f) => ({
        id: f.id as string, name: f.name as string, status: String(f.status ?? ''), label: String(f.label ?? ''),
      }))
    : []
  const c = v.confluence as Record<string, unknown> | null | undefined
  const j = v.jira as Record<string, unknown> | null | undefined
  return {
    files,
    confluence: c && http(c.url) ? { url: c.url, title: typeof c.title === 'string' ? c.title : null, publishedAt: typeof c.publishedAt === 'string' ? c.publishedAt : null } : null,
    jira: j && http(j.url) && typeof j.key === 'string' ? { url: j.url, key: j.key } : null,
  }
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

/** SLA в статусе: до 3 суток — норма, 3–7 — внимание, больше недели — просрочка. */
export function slaTone(status: string, iso: string, now: number = Date.now()): SlaTone {
  if (FINAL_STATUSES.includes(status)) return 'neutral'
  const days = daysSince(iso, now)
  return days >= 7 ? 'danger' : days >= 3 ? 'warning' : 'neutral'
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
export const ACCESS_PATH = 'api/customer-form.mcpAccess'

export function openTarget(card: Pick<Card, 'id' | 'url' | 'links'>, sessions: ReadonlyMap<number, string>): OpenTarget {
  // Заявки из источников инициатив (ADR-0033, сессия src-…) чата не имеют — ведём в трекер.
  const sessionId = [sessions.get(card.id), ...card.links.map((l) => sessions.get(l.id))].find((s): s is string => !!s && !s.startsWith('src-'))
  if (sessionId) return { kind: 'chat', sessionId, href: `./?session=${encodeURIComponent(sessionId)}` }
  if (card.url) return { kind: 'tracker', url: card.url }
  return { kind: 'none' }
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

/** Свёрнута ли колонка: решение PO (по статусу) важнее умолчания — пустые и финальные свёрнуты. */
export function laneCollapsed(lane: Pick<Lane, 'title' | 'total' | 'final'>, choice: Readonly<Record<string, boolean>> = {}): boolean {
  return choice[lane.title] ?? (lane.final || lane.total === 0)
}

/** Сводка над доской: сколько в работе, просрочено, без ответственного. */
export function boardStats(board: Pick<Board, 'columns'>, now: number = Date.now()): { active: number; overdue: number; warning: number; unassigned: number } {
  const cards = board.columns.flatMap((c) => c.cards).filter((c) => !FINAL_STATUSES.includes(c.status))
  const tones = cards.map((c) => slaTone(c.status, c.since, now))
  return {
    active: cards.length,
    overdue: tones.filter((t) => t === 'danger').length,
    warning: tones.filter((t) => t === 'warning').length,
    unassigned: cards.filter((c) => !c.assignee).length,
  }
}

export type Tab = 'requests' | 'board' | 'classify'

/** Адрес страницы: раздел и, если открыта карточка, номер задачи. */
export interface Route { tab: Tab; taskId?: number }

/**
 * #bft, #bft/requests → входящие; #bft/board → доска БФТ; #bft/classify → классификация
 * инициатив (ADR-0033); #bft/requests/12, #bft/board/40 → детальная страница задачи.
 * Иначе страница закрыта.
 */
export function parseRoute(hash: string): Route | null {
  if (/^#bft\/classify\/?$/.test(hash)) return { tab: 'classify' }
  const m = /^#bft(?:\/(requests|board)(?:\/(\d+))?)?\/?$/.exec(hash)
  if (!m) return null
  const tab: Tab = m[1] === 'board' ? 'board' : 'requests'
  return m[2] ? { tab, taskId: Number(m[2]) } : { tab }
}

export function routeHash(route: Route | null): string {
  if (!route) return ''
  if (route.tab === 'classify') return '#bft/classify'
  const base = route.tab === 'board' ? '#bft/board' : '#bft'
  if (route.taskId === undefined) return base
  return `${route.tab === 'board' ? '#bft/board' : '#bft/requests'}/${route.taskId}`
}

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
export type DocTone = 'ok' | 'progress' | 'wait' | 'error' | 'idle'
export interface DocRow { tone: DocTone; label: string; at?: string; url?: string }
export type BftDocState = 'shipped' | 'published' | 'ready' | 'building' | 'failed' | 'fast' | 'none'
export interface RequestDocs {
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
const BFT_DOC_STATES: readonly BftDocState[] = ['shipped', 'published', 'ready', 'building', 'failed', 'fast', 'none']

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
    const short: Record<BftDocState, string> = { shipped: 'в JIRA', published: 'опубликован', ready: 'готов', building: 'собирается', failed: 'не собран', fast: 'быстрая версия', none: '' }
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
  decided?: { action: 'queue' | 'reject'; by?: string; at: string }
  sourceId: string
}
export interface FunnelView {
  running: boolean
  phase: string
  configured: boolean
  autoQueue: boolean
  threshold: number
  sources: { id: string; title: string; url: string; enabled: boolean }[]
  lastRun: { at: string; finishedAt?: string; by?: string; fetched: number; added: number; changed: number; classified: number; queued: number; errors: string[] } | null
  items: InitiativeView[]
}

export type FunnelLaneId = 'pending' | 'mine' | 'unsure' | 'not_mine' | 'queued' | 'rejected'
export const FUNNEL_LANES: { id: FunnelLaneId; title: string; tone: string; hint: string }[] = [
  { id: 'pending', title: 'На разборе', tone: 'neutral', hint: 'новые и изменившиеся — ждут модели' },
  { id: 'mine', title: 'Моя зона', tone: 'success', hint: 'ниже порога или авто-очередь выключена — решите сами' },
  { id: 'unsure', title: 'Не уверен', tone: 'warning', hint: 'признаков мало — решите сами' },
  { id: 'queued', title: 'В очереди БФТ', tone: 'info', hint: 'заявка во «Входящих запросах»' },
  { id: 'not_mine', title: 'Не моя зона', tone: 'neutral', hint: 'по мнению модели' },
  { id: 'rejected', title: 'Отклонено', tone: 'neutral', hint: 'решение PO' },
]

/** Колонка воронки по состоянию инициативы. */
export function funnelLane(item: InitiativeView): FunnelLaneId {
  if (item.status === 'queued') return 'queued'
  if (item.status === 'rejected') return 'rejected'
  if (item.status !== 'classified' || !item.classification) return 'pending'
  return item.classification.verdict
}

/** Инициативы по колонкам; пропавшие из источника — в конце колонки, внутри — по уверенности. */
export function funnelLanes(items: readonly InitiativeView[], query = ''): Record<FunnelLaneId, InitiativeView[]> {
  const q = query.trim().toLowerCase()
  const lanes = Object.fromEntries(FUNNEL_LANES.map((l) => [l.id, [] as InitiativeView[]])) as Record<FunnelLaneId, InitiativeView[]>
  for (const item of items) {
    if (q && !`${item.ref ?? ''} ${item.title}`.toLowerCase().includes(q)) continue
    lanes[funnelLane(item)].push(item)
  }
  for (const list of Object.values(lanes)) list.sort((a, b) => Number(!!a.gone) - Number(!!b.gone) || (b.classification?.confidence ?? 0) - (a.classification?.confidence ?? 0) || a.row - b.row)
  return lanes
}

export const percent = (confidence: number) => `${Math.round(confidence * 100)}%`
