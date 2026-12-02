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
  assignee: Person | null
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
  const sessionId = sessions.get(card.id) ?? card.links.map((l) => sessions.get(l.id)).find((s): s is string => !!s)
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

export type Tab = 'requests' | 'board'

/** Адрес страницы: раздел и, если открыта карточка, номер задачи. */
export interface Route { tab: Tab; taskId?: number }

/**
 * #bft, #bft/requests → входящие; #bft/board → доска БФТ;
 * #bft/requests/12, #bft/board/40 → детальная страница задачи. Иначе страница закрыта.
 */
export function parseRoute(hash: string): Route | null {
  const m = /^#bft(?:\/(requests|board)(?:\/(\d+))?)?\/?$/.exec(hash)
  if (!m) return null
  const tab: Tab = m[1] === 'board' ? 'board' : 'requests'
  return m[2] ? { tab, taskId: Number(m[2]) } : { tab }
}

export function routeHash(route: Route | null): string {
  if (!route) return ''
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
    out.set(i.taskId, {
      taskId: i.taskId,
      sessionId: i.sessionId,
      stageLabel: typeof i.stageLabel === 'string' ? i.stageLabel : '',
      ...(typeof i.chatUrl === 'string' ? { chatUrl: i.chatUrl } : {}),
      ...(q && typeof q.total === 'number' ? { questions: { total: q.total, answered: Number(q.answered) || 0 } } : {}),
      ...(lc && typeof lc.stage === 'string' ? { lifecycle: { stage: lc.stage, waitingFor: Array.isArray(lc.waitingFor) ? lc.waitingFor : [], round: Number(lc.round) || 0 } } : {}),
      artifacts,
    })
  }
  return out
}

/** Заявка портала задачи: её собственная или первого связанного запроса (у задачи «Проработка БФТ»). */
export function portalItemOf(card: Pick<Card, 'id' | 'links'>, items: ReadonlyMap<number, PortalItem>): PortalItem | undefined {
  return items.get(card.id) ?? card.links.map((l) => items.get(l.id)).find((i): i is PortalItem => !!i)
}
