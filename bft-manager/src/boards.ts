/**
 * Две воронки PO поверх Vikunja (ADR-0009).
 *
 * Обе живут в квартальном проекте «БФТ …» (ADR-0004: проекты по кварталам,
 * задача = инициатива) отдельными канбан-видами с фильтром по лейблу:
 *
 *  - «Запросы» — `labels in <запрос>`: корневые задачи портала заказчика;
 *  - «БФТ-требования» — `labels in <бфт>`: задачи «Проработка БФТ».
 *
 * Статус = колонка вида. Запрос связан со своей проработкой отношением
 * `subtask` (у проработки он — `parenttask`), поэтому к одному БФТ можно
 * прикрепить несколько запросов. Виды и колонки создаются здесь при первом
 * обращении (идемпотентно) — сотрудники видят те же доски в UI Vikunja.
 */
import {
  BFT_STATUSES, plainText, currentRoles, escapeHtml, REQUEST_STATUSES, STATUS_IN_BFT, roleComment, rolesOfComments, STATUS_NEEDS_ASSIGNEE, statusComment, statusOfComment,
  type Board, type BoardKind, type Card, type Column, type IntakeRequest, type IntakeResult, type LinkRef, type MoveRequest, type MoveResult, type Overview, type Person,
  type RoleMark, type RoleRequest,
} from './model.js'
import { isManualStage, lastStageMark, stageComment, type FunnelMark } from './funnel.js'
import { TrackerError, type Tracker } from './tracker.js'

interface VkUser { id: number; username: string; name: string }
interface VkLabel { id: number; title: string }
interface VkRelated { id: number; title: string; labels?: VkLabel[] | null }
interface VkTask {
  id: number
  title: string
  description?: string
  created: string
  updated: string
  done: boolean
  project_id: number
  assignees: VkUser[] | null
  labels: VkLabel[] | null
  attachments: VkAttachment[] | null
  comment_count?: number
  comments?: VkComment[]
  related_tasks: Record<string, VkRelated[] | null> | null
}
interface VkAttachment { id: number; created?: string; file: { name: string; size?: number } }
interface VkBucket { id: number; title: string; position: number; count?: number; tasks?: VkTask[] | null }
interface VkView { id: number; title: string; view_kind: string; default_bucket_id: number; done_bucket_id: number }
interface VkProject { id: number; title: string; owner?: VkUser; views?: VkView[] }
interface VkComment { id: number; comment: string; created: string }

const BOARDS: Record<BoardKind, { view: string; label: string; color: string; statuses: readonly string[] }> = {
  requests: { view: 'Запросы', label: 'запрос', color: '69758a', statuses: REQUEST_STATUSES },
  bft: { view: 'БФТ-требования', label: 'бфт', color: '1d4ed8', statuses: BFT_STATUSES },
}

/** Ограничение Vikunja на страницу (max_items_per_page в /info). */
const PAGE = 50

/** Ошибка запроса PO (неверный статус, нет ответственного) — уходит на страницу текстом. */
export class BadRequest extends Error {}

interface Ready {
  projectId: number
  owner?: VkUser
  labels: Record<BoardKind, number>
  views: Record<BoardKind, VkView>
}

interface Since { bucketId: number; since: string; exact: boolean }

interface Loaded { board: Board; tasks: Map<number, VkTask> }

/** Сколько живут отметки ролей в кэше: смена роли комментарием в трекере видна не позже. */
export const ROLE_MARKS_TTL_MS = 60_000

export class BftBoards {
  private ready?: Promise<Ready>
  /** Момент входа в текущий статус: задача → колонка и время (сбрасывается, если колонка другая). */
  private readonly since = new Map<number, Since>()
  /**
   * Отметки ролей задачи (ADR-0032), из её комментариев. Роль могут сменить комментарием прямо
   * в трекере — поэтому запись живёт, пока не изменилась задача (`updated`) и не старше
   * ROLE_MARKS_TTL_MS; setRole() свою задачу сбрасывает.
   */
  private readonly marks = new Map<number, { log: RoleMark[]; funnelMark?: FunnelMark; updated: string; at: number }>()

  constructor(private readonly tracker: Tracker) {}

  async overview(): Promise<Overview> {
    const ready = await this.setup()
    // Люди — до досок: отметки ролей сопоставляются с ними по логину.
    const people = await this.people(ready)
    const [requests, bft] = await this.linkedBoards(ready, people)
    return { requests: requests.board, bft: bft.board, people, trackerUrl: this.tracker.cfg.publicUrl, loadedAt: new Date().toISOString() }
  }

  async requirementCards() {
    const [requests, bft] = await this.linkedBoards(await this.setup())
    const rows = ({ board }: Loaded) => board.columns.flatMap(c => c.cards.map(({ id, title, status, links, description, funnelMark }) => ({
      id, title, status, links, funnelMark, description: plainText(description),
    })))
    return { requests: rows(requests), bft: rows(bft) }
  }

  private async linkedBoards(ready: Ready, people?: readonly Person[]) {
    const [requests, bft] = await Promise.all([this.load(ready, 'requests', people), this.load(ready, 'bft', people)])
    // Перекрёстные ссылки: у запроса — его БФТ, у БФТ — прикреплённые запросы.
    link(requests, bft, 'subtask')
    link(bft, requests, 'parenttask')
    return [requests, bft] as const
  }

  async deleteCard(kind: BoardKind, taskId: number): Promise<void> {
    const ready = await this.setup()
    try {
      const task = await this.tracker.get<VkTask>(`/tasks/${taskId}`)
      if (task.project_id !== ready.projectId || !task.labels?.some(label => label.id === ready.labels[kind])) {
        throw new BadRequest(`Карточка #${taskId} не принадлежит выбранной доске`)
      }
      await this.tracker.delete(`/tasks/${taskId}`)
    } catch (error) {
      if (!(error instanceof TrackerError && error.status === 404)) throw error
    }
    this.marks.delete(taskId)
    this.since.delete(taskId)
  }

  async transferRequirements(from: number, to: number) {
    const ready = await this.setup()
    const board = await this.requirementCards()
    const requests = board.requests.filter(c => c.id === from || c.id === to)
    // Проверка обеих задач до любой записи в трекер.
    const tasks = await Promise.all([from, to].map(id => this.tracker.get<VkTask>(`/tasks/${id}`)))
    if (requests.length !== 2 || tasks.some(t => t.project_id !== ready.projectId || !t.labels?.some(l => l.id === ready.labels.requests)))
      throw new BadRequest('Нужны две заявки одной доски БФТ')
    const links = requests.find(c => c.id === from)!.links
    for (const child of links) {
      const dest = await this.tracker.get<VkTask>(`/tasks/${to}`)
      await this.attachBft(ready, dest, undefined, child.id)
      const check = await this.tracker.get<VkTask>(`/tasks/${to}`)
      if (!check.related_tasks?.subtask?.some(t => t.id === child.id)) throw new Error('Не подтверждена связь с требованием #' + child.id)
      await this.tracker.delete(`/tasks/${from}/relations/subtask/${child.id}`)
    }
  }

  async setFunnelStage(taskId: number, stage: unknown, reason?: unknown): Promise<void> {
    if (!isManualStage(stage)) throw new BadRequest('Этап нельзя установить вручную')
    if (reason !== undefined && (typeof reason !== 'string' || stage !== 'CANCELED')) throw new BadRequest('Причину можно указать текстом при отмене')
    const ready = await this.setup()
    const task = await this.tracker.get<VkTask>(`/tasks/${taskId}`)
    if (task.project_id !== ready.projectId || !task.labels?.some((l) => l.id === ready.labels.requests || l.id === ready.labels.bft)) {
      throw new BadRequest(`Задача #${taskId} не входит в проработку БФТ`)
    }
    await this.tracker.put(`/tasks/${taskId}/comments`, { comment: stageComment(stage, reason) })
    this.marks.delete(taskId)
  }

  async move(req: MoveRequest): Promise<MoveResult> {
    const ready = await this.setup()
    const spec = BOARDS[req.kind]
    if (!spec) throw new BadRequest(`неизвестная доска: ${String(req.kind)}`)
    const view = ready.views[req.kind]
    const buckets = await this.tracker.get<VkBucket[]>(`/projects/${ready.projectId}/views/${view.id}/buckets`)
    const target = buckets.find((b) => b.title === req.status)
    if (!target) throw new BadRequest(`статуса «${req.status}» нет на доске «${spec.view}»`)
    let task = await this.tracker.get<VkTask>(`/tasks/${req.taskId}`)
    if (!task.labels?.some((l) => l.id === ready.labels[req.kind])) throw new BadRequest(`задача #${req.taskId} не с доски «${spec.view}»`)

    const known = this.since.get(task.id)
    const from = buckets.find((b) => b.id === known?.bucketId)?.title ?? '—'

    if (req.assigneeId && req.assigneeId !== task.assignees?.[0]?.id) task = await this.assign(task, req.assigneeId)
    // Тот же статус — только смена ответственного (детальная страница): ни переноса, ни отметки, SLA не сбрасывается.
    if (known && known.bucketId === target.id) {
      if (!req.assigneeId) throw new BadRequest(`задача #${task.id} уже в статусе «${target.title}»`)
      return { card: this.card(task, target, known) }
    }
    let bft: MoveResult['bft']
    let extra = ''
    if (req.kind === 'requests' && req.status === STATUS_NEEDS_ASSIGNEE) {
      const owner = task.assignees?.[0]
      if (!owner) throw new BadRequest('Для статуса «Ожидает PO» назначьте ответственного за инициативу')
      bft = await this.attachBft(ready, task, owner, req.attachTo)
      extra = `<p>Ответственный: ${escapeHtml(personOf(owner).name)}. ${bft.created ? 'Заведена' : 'Прикреплён к'} проработка БФТ <a href="${this.taskUrl(bft.id)}">#${bft.id}</a>.</p>`
    }

    await this.tracker.post(`/projects/${ready.projectId}/views/${view.id}/buckets/${target.id}/tasks`, { task_id: task.id })
    await this.tracker.put(`/tasks/${task.id}/comments`, { comment: statusComment(from, target.title, extra) })
    const entry = { bucketId: target.id, since: new Date().toISOString(), exact: true }
    this.since.set(task.id, entry)
    return { card: this.card(task, target, entry), bft }
  }

  /**
   * «Классификация → В мою команду»: заявка встаёт на старт воронки «Проработка БФТ» — задача проработки
   * в Backlog (новая или уже прикреплённая), запрос — в статус «Проработка БФТ». Заметка PO — комментарием
   * в обе задачи (история заявки). Повтор безопасен: ничего не дублирует. Аналитика назначают потом (роль на карточке).
   */
  async intake(req: IntakeRequest): Promise<IntakeResult> {
    const ready = await this.setup()
    const task = await this.tracker.get<VkTask>(`/tasks/${req.taskId}`)
    if (!task.labels?.some((l) => l.id === ready.labels.requests)) throw new BadRequest(`задача #${req.taskId} не с доски «${BOARDS.requests.view}»`)
    const bft = await this.attachBft(ready, task, task.assignees?.[0], undefined)
    const note = req.note?.trim() ? `<p>📝 ${escapeHtml(req.note.trim().slice(0, 1000))}</p>` : ''
    const text = `<p>🧭 Классификация: «В мою команду». Проработка БФТ <a href="${this.taskUrl(bft.id)}">#${bft.id}</a> заведена в Backlog.</p>${note}`

    const view = ready.views.requests
    const buckets = await this.tracker.get<VkBucket[]>(`/projects/${ready.projectId}/views/${view.id}/buckets`)
    const target = buckets.find((b) => b.title === STATUS_IN_BFT)
    const known = this.since.get(task.id)
    if (target && known?.bucketId !== target.id) {
      const from = buckets.find((b) => b.id === known?.bucketId)?.title ?? REQUEST_STATUSES[0]
      await this.tracker.post(`/projects/${ready.projectId}/views/${view.id}/buckets/${target.id}/tasks`, { task_id: task.id })
      await this.tracker.put(`/tasks/${task.id}/comments`, { comment: statusComment(from, target.title, text) })
      this.since.set(task.id, { bucketId: target.id, since: new Date().toISOString(), exact: true })
    } else {
      await this.tracker.put(`/tasks/${task.id}/comments`, { comment: text })
    }
    if (bft.created || note) {
      await this.tracker.put(`/tasks/${bft.id}/comments`, {
        comment: `<p>🧭 Пришла из «Классификации»: «В мою команду», запрос <a href="${this.taskUrl(task.id)}">#${task.id}</a> «${escapeHtml(task.title)}».</p>${note}`,
      })
    }
    return { bft, status: STATUS_IN_BFT }
  }

  /**
   * Назначить роль заявки (ADR-0032). Аналитик БФТ — исполнитель задачи в трекере
   * (как прежний «Ответственный»), PO и техлид — отметки-комментарии задачи.
   * Каждое назначение — комментарий «👤 Роль: Имя (@логин)»: история и источник правды.
   */
  async setRole(req: RoleRequest): Promise<{ role: RoleRequest['role']; person: Person | null }> {
    const ready = await this.setup()
    const spec = BOARDS[req.kind]
    if (!spec) throw new BadRequest(`неизвестная доска: ${String(req.kind)}`)
    let task = await this.tracker.get<VkTask>(`/tasks/${req.taskId}`)
    if (!task.labels?.some((l) => l.id === ready.labels[req.kind])) throw new BadRequest(`задача #${req.taskId} не с доски «${spec.view}»`)
    const people = await this.people(ready)
    const person = req.personId === null ? null : people.find((p) => p.id === req.personId)
    if (person === undefined) throw new BadRequest(`человека #${String(req.personId)} нет среди участников проекта`)
    if (req.role === 'analyst') {
      if (!person) throw new BadRequest('Аналитика БФТ снять нельзя — назначьте другого: исполнитель нужен для «Ожидает PO»')
      if (task.assignees?.[0]?.id === person.id && (task.assignees?.length ?? 0) === 1) return { role: req.role, person }
      task = await this.assign(task, person.id)
    } else {
      const log = await this.roleLog(task, people)
      const now = currentRoles(log)[req.role]
      if ((now?.username ?? null) === (person?.username ?? null)) return { role: req.role, person }
    }
    await this.tracker.put(`/tasks/${task.id}/comments`, { comment: roleComment(req.role, person) })
    // Следующая загрузка доски перечитает отметки задачи — вместе с этой.
    this.marks.delete(task.id)
    return { role: req.role, person }
  }

  /** Файл задачи доски (вложение Vikunja) — для скачивания со страницы. */
  async attachment(taskId: number, attachmentId: number): Promise<{ name: string; body: Response }> {
    const ready = await this.setup()
    const task = await this.tracker.get<VkTask>(`/tasks/${taskId}`)
    const onBoard = task.labels?.some((l) => l.id === ready.labels.requests || l.id === ready.labels.bft)
    if (!onBoard) throw new BadRequest(`задача #${taskId} не с досок «Управления БФТ»`)
    const file = task.attachments?.find((a) => a.id === attachmentId)
    if (!file) throw new BadRequest(`у задачи #${taskId} нет файла #${attachmentId}`)
    return { name: file.file.name, body: await this.tracker.download(`/tasks/${taskId}/attachments/${attachmentId}`) }
  }

  private async comments(taskId: number, search?: string): Promise<VkComment[]> {
    const comments: VkComment[] = []
    for (let page = 1; ; page++) {
      const rows = await this.tracker.get<VkComment[] | null>(`/tasks/${taskId}/comments?per_page=${PAGE}&page=${page}${search ? '&s=' + encodeURIComponent(search) : ''}`)
      if (!rows?.length) break
      // Старые версии трекера отдают сразу весь список и игнорируют page.
      if (page > 1 && rows[0]!.id === comments[0]!.id) break
      comments.push(...rows)
      if (rows.length < PAGE) break
    }
    return comments
  }

  /** Отметки ролей задачи: свежие из кэша или из её комментариев; люди — по логину из `people`. */
  private async roleLog(task: VkTask, people: readonly Person[]): Promise<RoleMark[]> {
    const fresh = this.freshMarks(task)
    if (fresh) return fresh
    const comments = await this.comments(task.id)
    return this.keepMarks(task, rolesOfComments(comments, people).log, lastStageMark(comments))
  }

  /** Отметки из кэша, если задача не менялась и запись не старше ROLE_MARKS_TTL_MS. */
  private freshMarks(task: VkTask): RoleMark[] | undefined {
    const hit = this.marks.get(task.id)
    return hit && hit.updated === task.updated && Date.now() - hit.at < ROLE_MARKS_TTL_MS ? hit.log : undefined
  }

  private keepMarks(task: VkTask, log: RoleMark[], funnelMark?: FunnelMark): RoleMark[] {
    this.marks.set(task.id, { log, funnelMark, updated: task.updated, at: Date.now() })
    return log
  }

  /** Виды, колонки и лейблы — создаются один раз; при сбое следующий вызов пробует снова. */
  private setup(): Promise<Ready> {
    if (!this.ready) {
      this.ready = this.prepare()
      this.ready.catch(() => { this.ready = undefined })
    }
    return this.ready
  }

  private async prepare(): Promise<Ready> {
    const projects = await this.tracker.get<VkProject[]>('/projects')
    // Тот же квартальный проект, куда портал заказчика кладёт запросы (customer-form/host.ts).
    const project = projects.find((p) => p.title.startsWith('БФТ'))
    if (!project) throw new Error('трекер: проект «БФТ …» не найден (посейте: harness/start.sh)')
    const labels = await this.tracker.get<VkLabel[]>('/labels?per_page=50')
    const labelIds = {} as Record<BoardKind, number>
    const views = {} as Record<BoardKind, VkView>
    for (const kind of Object.keys(BOARDS) as BoardKind[]) {
      const spec = BOARDS[kind]
      labelIds[kind] = labels.find((l) => l.title === spec.label)?.id
        ?? (await this.tracker.put<VkLabel>('/labels', { title: spec.label, hex_color: spec.color })).id
      const existing = project.views?.find((v) => v.view_kind === 'kanban' && v.title === spec.view)
      views[kind] = existing ?? await this.createView(project.id, spec.view, labelIds[kind], spec.statuses)
      await this.ensureBuckets(project.id, views[kind], spec.statuses)
    }
    return { projectId: project.id, owner: project.owner, labels: labelIds, views }
  }

  /**
   * Новый канбан-вид Vikunja приходит с колонками To-Do/Doing/Done и Done как
   * «колонкой выполнено». Ставим колонками статусы воронки, первую — колонкой
   * по умолчанию (туда попадают новые задачи с лейблом), «выполнено» снимаем:
   * «Отменено» и «Утвержден» не должны закрывать задачу.
   */
  private async createView(projectId: number, title: string, labelId: number, statuses: readonly string[]): Promise<VkView> {
    const base = `/projects/${projectId}/views`
    const view = await this.tracker.put<VkView>(base, { title, view_kind: 'kanban', bucket_configuration_mode: 'manual', filter: { filter: `labels in ${labelId}` } })
    const stock = await this.tracker.get<VkBucket[]>(`${base}/${view.id}/buckets`)
    const first = await this.ensureBuckets(projectId, view, statuses)
    const updated = await this.tracker.post<VkView>(`${base}/${view.id}`, { ...view, default_bucket_id: first, done_bucket_id: 0 })
    for (const bucket of stock) {
      if (!statuses.includes(bucket.title)) await this.tracker.delete(`${base}/${view.id}/buckets/${bucket.id}`)
    }
    return updated
  }

  /** Недостающие колонки статусов (PO мог удалить колонку в Vikunja). Возвращает id первой. */
  private async ensureBuckets(projectId: number, view: VkView, statuses: readonly string[]): Promise<number> {
    const path = `/projects/${projectId}/views/${view.id}/buckets`
    const buckets = await this.tracker.get<VkBucket[]>(path)
    let first = 0
    for (const [i, title] of statuses.entries()) {
      const id = buckets.find((b) => b.title === title)?.id
        ?? (await this.tracker.put<VkBucket>(path, { title, position: (i + 1) * 1000 })).id
      if (i === 0) first = id
    }
    return first
  }

  private async load(ready: Ready, kind: BoardKind, people?: readonly Person[]): Promise<Loaded> {
    const view = ready.views[kind]
    const base = `/projects/${ready.projectId}/views/${view.id}/tasks`
    const query = `per_page=${PAGE}${people ? '' : '&expand=comments&expand=comment_count'}`
    const buckets = await this.tracker.get<VkBucket[]>(`${base}?${query}`)
    // Вид отдаёт по странице на колонку; хвост длинной колонки — фильтром по ней.
    await Promise.all(buckets.map(async (bucket) => {
      const tasks = bucket.tasks ?? []
      for (let page = 2; tasks.length < (bucket.count ?? 0) && tasks.length === (page - 1) * PAGE; page++) {
        const filter = encodeURIComponent(`bucket_id = ${bucket.id}`)
        tasks.push(...await this.tracker.get<VkTask[]>(`${base}?${query}&page=${page}&filter=${filter}`))
      }
      bucket.tasks = tasks
    }))

    const tasks = new Map<number, VkTask>()
    const jobs: (() => Promise<void>)[] = []
    const columns: Column[] = order(buckets, BOARDS[kind].statuses).map((bucket) => {
      const column: Column = { bucketId: bucket.id, title: bucket.title, count: bucket.tasks?.length ?? 0, cards: [] }
      for (const task of bucket.tasks ?? []) {
        tasks.set(task.id, task)
        const index = column.cards.length
        column.cards.push(this.card(task, bucket, { bucketId: bucket.id, since: task.created, exact: true }))
        if (people) {
          jobs.push(async () => { column.cards[index] = this.card(task, bucket, await this.sinceOf(task, bucket, view, people)) })
        } else {
          jobs.push(async () => { column.cards[index]!.funnelMark = await this.requirementMark(task) })
        }
      }
      return column
    })
    await pool(jobs, 8)
    for (const column of columns) column.cards.sort((a, b) => Date.parse(a.since) - Date.parse(b.since)) // дольше всех висящие — сверху
    const viewUrl = this.tracker.cfg.publicUrl ? `${this.tracker.cfg.publicUrl}/projects/${ready.projectId}/${view.id}` : ''
    return { board: { kind, viewId: view.id, viewUrl, columns }, tasks }
  }

  private async requirementMark(task: VkTask): Promise<FunnelMark | undefined> {
    // В списке задач Vikunja может вернуть только часть комментариев.
    const comments = task.comments ?? []
    if (task.comment_count === comments.length) return lastStageMark(comments)
    if (this.freshMarks(task)) return this.marks.get(task.id)?.funnelMark
    return lastStageMark(await this.comments(task.id, 'Этап проработки БФТ:'))
  }

  /**
   * С какого момента задача в колонке. Перемещение в Vikunja не трогает даже
   * `updated`, поэтому источник — комментарий-отметка «Статус: … → …», который
   * пишет move(). В первой колонке без отметки — дата создания. Если задачу
   * двигали в UI Vikunja (отметки нет) — последнее изменение, неточно.
   */
  private async sinceOf(task: VkTask, bucket: VkBucket, view: VkView, people: readonly Person[]): Promise<Since> {
    const known = this.since.get(task.id)
    if (known?.bucketId === bucket.id && this.freshMarks(task)) return known
    let entry: Since
    const comments = await this.comments(task.id).catch(() => undefined)
    if (!comments) {
      if (known?.bucketId === bucket.id) return known
      const initial = bucket.id === view.default_bucket_id
      return { bucketId: bucket.id, since: initial ? task.created : task.updated, exact: initial }
    }
    // Те же комментарии несут отметки ролей (ADR-0032) — читаем их заодно, без второго запроса.
    this.keepMarks(task, rolesOfComments(comments, people).log, lastStageMark(comments))
    if (known?.bucketId === bucket.id) return known
    const mark = comments.filter((c) => statusOfComment(c.comment) === bucket.title).sort((a, b) => Date.parse(b.created) - Date.parse(a.created))[0]
    if (mark) entry = { bucketId: bucket.id, since: mark.created, exact: true }
    else if (bucket.id === view.default_bucket_id) entry = { bucketId: bucket.id, since: task.created, exact: true }
    else entry = { bucketId: bucket.id, since: task.updated, exact: false }
    this.since.set(task.id, entry)
    return entry
  }

  /** Кого можно назначить: все, у кого есть доступ к проекту (как поиск исполнителя в Vikunja). */
  private async people(ready: Ready): Promise<Person[]> {
    const users = await this.tracker.get<VkUser[]>(`/projects/${ready.projectId}/projectusers`).catch(() => [] as VkUser[])
    const all = new Map<number, Person>()
    for (const user of [...(ready.owner ? [ready.owner] : []), ...users]) all.set(user.id, personOf(user))
    return [...all.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  }

  /** Ответственный — один: прежних исполнителей снимаем. */
  private async assign(task: VkTask, userId: number): Promise<VkTask> {
    await this.tracker.put(`/tasks/${task.id}/assignees`, { user_id: userId })
    for (const user of task.assignees ?? []) {
      if (user.id !== userId) await this.tracker.delete(`/tasks/${task.id}/assignees/${user.id}`)
    }
    return this.tracker.get<VkTask>(`/tasks/${task.id}`)
  }

  /**
   * Проработка БФТ для запроса: существующая (выбрал PO или уже прикреплена)
   * или новая — в Backlog доски БФТ с тем же ответственным.
   */
  private async attachBft(ready: Ready, request: VkTask, owner: VkUser | undefined, attachTo: MoveRequest['attachTo']): Promise<NonNullable<MoveResult['bft']>> {
    const isBft = (t: { labels?: VkLabel[] | null }) => !!t.labels?.some((l) => l.id === ready.labels.bft)
    const linked: VkTask[] = []
    for (const rel of request.related_tasks?.subtask ?? []) {
      const full = isBft(rel) ? rel as VkTask : await this.tracker.get<VkTask>(`/tasks/${rel.id}`)
      if (isBft(full)) linked.push(full)
    }

    if (typeof attachTo === 'number') {
      const target = await this.tracker.get<VkTask>(`/tasks/${attachTo}`)
      if (!isBft(target)) throw new BadRequest(`задача #${attachTo} — не проработка БФТ`)
      if (!linked.some((t) => t.id === target.id)) {
        await this.tracker.put(`/tasks/${request.id}/relations`, { other_task_id: target.id, relation_kind: 'subtask' })
        await this.tracker.put(`/tasks/${target.id}/comments`, {
          comment: `<p>📎 Прикреплён запрос <a href="${this.taskUrl(request.id)}">#${request.id}</a> «${escapeHtml(request.title)}».</p>`,
        })
      }
      return { id: target.id, title: target.title, created: false }
    }
    if (attachTo !== 'new' && linked[0]) return { id: linked[0].id, title: linked[0].title, created: false }

    const title = `Проработка БФТ: ${request.title}`.slice(0, 250)
    const description = [
      `<p>Проработка БФТ-требований по запросу <a href="${this.taskUrl(request.id)}">#${request.id}</a> «${escapeHtml(request.title)}».</p>`,
      `<p>Цикл: ${BFT_STATUSES.join(' → ')}. БФТ-требованием задача становится, когда собраны первичные требования и приложен .html-шаблон.</p>`,
    ].join('')
    const created = await this.tracker.put<VkTask>(`/projects/${ready.projectId}/tasks`, { title, description })
    await this.tracker.put(`/tasks/${created.id}/labels`, { label_id: ready.labels.bft })
    if (owner) await this.tracker.put(`/tasks/${created.id}/assignees`, { user_id: owner.id })
    await this.tracker.put(`/tasks/${request.id}/relations`, { other_task_id: created.id, relation_kind: 'subtask' })
    return { id: created.id, title, created: true }
  }

  private card(task: VkTask, bucket: VkBucket, since: Since): Card {
    const owner = task.assignees?.[0]
    // Люди отметок сопоставлены с людьми проекта при чтении комментариев (roleLog/sinceOf).
    const log = this.marks.get(task.id)?.log ?? []
    return {
      id: task.id,
      title: task.title,
      status: bucket.title,
      funnelMark: this.marks.get(task.id)?.funnelMark,
      bucketId: bucket.id,
      since: since.since,
      sinceExact: since.exact,
      created: task.created,
      assignee: owner ? personOf(owner) : null,
      roles: currentRoles(log),
      roleLog: log,
      attachments: (task.attachments ?? []).map((a) => ({ id: a.id, name: a.file.name, ...(a.file.size ? { size: a.file.size } : {}), ...(a.created ? { created: a.created } : {}) })),
      links: [],
      hasHtml: !!task.attachments?.some((a) => /\.html?$/i.test(a.file.name)),
      ...(task.description ? { description: task.description } : {}),
      url: this.tracker.cfg.publicUrl ? this.taskUrl(task.id) : '',
    }
  }

  /**
   * Ссылка на задачу. В комментариях трекера при непубличном трекере выходит
   * '/tasks/N' — это ссылка внутри самого Vikunja, там она верна; в браузер
   * портала (card.url) её не отдаём.
   */
  private taskUrl(id: number): string {
    return `${this.tracker.cfg.publicUrl}/tasks/${id}`
  }
}

function personOf(user: VkUser): Person {
  return { id: user.id, username: user.username, name: user.name || user.username }
}

/** Колонки в порядке воронки; колонки, которые PO добавил в Vikunja сам, — следом. */
function order(buckets: VkBucket[], statuses: readonly string[]): VkBucket[] {
  const rank = (b: VkBucket) => { const i = statuses.indexOf(b.title); return i < 0 ? statuses.length : i }
  return [...buckets].sort((a, b) => rank(a) - rank(b) || a.position - b.position)
}

/** Ссылки карточек `from` на задачи доски `to` по виду связи Vikunja. */
function link(from: Loaded, to: Loaded, kind: 'subtask' | 'parenttask'): void {
  const status = new Map<number, string>()
  for (const column of to.board.columns) for (const card of column.cards) status.set(card.id, card.status)
  for (const column of from.board.columns) {
    for (const card of column.cards) {
      const related = from.tasks.get(card.id)?.related_tasks?.[kind] ?? []
      card.links = related.filter((r) => to.tasks.has(r.id)).map((r): LinkRef => ({ id: r.id, title: r.title, status: status.get(r.id) }))
    }
  }
}

async function pool(jobs: (() => Promise<void>)[], size: number): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, jobs.length) }, async () => {
    while (next < jobs.length) await jobs[next++]()
  }))
}
