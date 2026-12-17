/**
 * Узловая половина customer-form: заявка в беклоге Vikunja (ADR-0007).
 *
 * Чат заказчика — обычная сессия dsh; здесь только то, чего у dsh нет:
 * фиксация обращения задачей с лейблом «запрос» и связь «сессия → задача»
 * (файл в DSH_HOME — том контейнера переживает рестарты).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface Cfg {
  trackerUrl: string
  trackerPublicUrl: string
  trackerUser: string
  trackerPassword: string
  ticketsFile: string
}

export function cfgFromEnv(env: NodeJS.ProcessEnv): Cfg {
  return {
    trackerUrl: (env.TRACKER_URL ?? 'http://tracker:3456/api/v1').replace(/\/$/, ''),
    // Пустой TRACKER_PUBLIC_URL (сервер, ADR-0014) — трекер не публичный: ссылок не строим,
    // иначе вышел бы '/tasks/N' от корня хоста — к чужому приложению.
    trackerPublicUrl: (env.TRACKER_PUBLIC_URL ?? 'http://127.0.0.1:3456').trim().replace(/\/+$/, ''),
    trackerUser: env.TRACKER_USER ?? 'bft-admin',
    trackerPassword: env.TRACKER_PASSWORD ?? '',
    ticketsFile: join(env.DSH_HOME ?? '/data', 'customer-form', 'tickets.json'),
  }
}

export interface Ticket {
  taskId: number
  /** Ссылка на задачу в трекере; '' — трекер наружу не опубликован (TRACKER_PUBLIC_URL=''). */
  url: string
  /** Когда заказчик нажал «Согласую» на сценарии приёмки (ISO). */
  demoApprovedAt?: string
}

/** Заявка для текста (чат, документ): ссылка, если трекер публичный, иначе '#N'. */
export function ticketRef(ticket: Ticket): string {
  return ticket.url || `#${ticket.taskId}`
}

/** «Заявка #N зарегистрирована в беклоге[: ссылка. Статус — по ссылке]» — без ссылки в никуда. */
export function ticketRegistered(ticket: Ticket): string {
  return ticket.url
    ? `Заявка #${ticket.taskId} зарегистрирована в беклоге: ${ticket.url}. Статус — по ссылке.`
    : `Заявка #${ticket.taskId} зарегистрирована в беклоге.`
}

/** Обращение в списке «Мои обращения» на стартовом экране портала. */
export interface RequestSummary {
  sessionId: string
  taskId: number
  url: string
  title: string
  /** ISO-время создания задачи в трекере. */
  created: string
  /** Колонка доски «Запросы»: Создан, Ожидает PO, Проработка БФТ… */
  status?: string | undefined
  demoApproved: boolean
}

/** Дата для людей: заказчик и PO — в Москве. */
export function moscowTime(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' })
}

/** Постановка, собранная микродиалогом (задание владельца: 7 пунктов). */
export interface Intake {
  title: string
  customerName: string
  customerEmail: string
  summary: string
  /** Заказчик не описывал текущий процесс — пусто (план C1). */
  asis?: string
  gap: string
  tobe: string
  howToDemo: string[]
  glossary: { term: string; expansion: string }[]
  links: string[]
  openQuestions: string[]
}

/** Текст в HTML описания/комментария Vikunja (редактор tiptap хранит HTML). */
function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function paragraphs(text: string): string {
  return text.split(/\n+/).filter(Boolean).map((line) => `<p>${esc(line)}</p>`).join('')
}

function items(tag: 'ul' | 'ol', values: string[], empty: string): string {
  return values.length ? `<${tag}>${values.map((v) => `<li>${v}</li>`).join('')}</${tag}>` : `<p>${empty}</p>`
}

/** Описание задачи в согласованном формате первичной постановки БФТ. */
export function intakeHtml(intake: Intake, taskId: number, demoApprovedAt?: string): string {
  return [
    `<h1>Запрос инициативы #${taskId}</h1>`,
    `<p><strong>Заказчик:</strong> ${esc(intake.customerName)} &lt;${esc(intake.customerEmail)}&gt;</p>`,
    '<h2>Суть</h2>', paragraphs(intake.summary),
    '<h2>ASIS — как работает сейчас</h2>', intake.asis?.trim() ? paragraphs(intake.asis) : '<p>— заказчик не описывал —</p>',
    '<h2>GAP — почему не устраивает</h2>', paragraphs(intake.gap),
    '<h2>TOBE — как должно работать</h2>', paragraphs(intake.tobe),
    `<h2>HowToDemo — сценарий приёмки${demoApprovedAt ? ` (согласован заказчиком ${moscowTime(demoApprovedAt)})` : ''}</h2>`, items('ol', intake.howToDemo.map(esc), '— уточнит PO —'),
    '<h2>Глоссарий</h2>',
    items('ul', intake.glossary.map((g) => `<strong>${esc(g.term)}</strong> — ${esc(g.expansion)}`), '— сокращений нет —'),
    '<h2>Ссылки</h2>', items('ul', intake.links.map((l) => `<a href="${esc(l)}">${esc(l)}</a>`), '— нет —'),
    '<h2>Открытые вопросы</h2>', items('ul', intake.openQuestions.map(esc), '— нет —'),
  ].join('')
}

interface TrackerTask { id: number; title?: string; created?: string; done?: boolean }
type RequestBucket = { title: string; tasks?: TrackerTask[] }

type FetchLike = (url: string, init: RequestInit) => Promise<Response>

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/

export class Backlog {
  private vkToken = ''
  private vkProject = 0
  private tickets: Promise<Record<string, Ticket>>
  /** Одна заявка на сессию даже при гонке «первое сообщение ↔ /request». */
  private pending = new Map<string, Promise<Ticket>>()

  /**
   * Все запросы к трекеру. Токен Vikunja живёт недолго, а узел — сутками:
   * на 401 входим заново и повторяем запрос один раз (rev17). Без этого после
   * истечения токена молча переставали создаваться заявки, вложения и
   * постановки — заказчик узнавал об этом только на сдаче.
   */
  private readonly fetchImpl: FetchLike

  constructor(private readonly cfg: Cfg, rawFetch: FetchLike = (u, i) => fetch(u, i)) {
    this.fetchImpl = async (url, init) => {
      const res = await rawFetch(url, init)
      const auth = new Headers(init.headers).get('authorization')
      if (res.status !== 401 || !auth?.startsWith('Bearer ')) return res
      this.vkToken = ''
      const fresh = (await this.vkHeaders()).authorization
      const headers = new Headers(init.headers)
      headers.set('authorization', fresh)
      return rawFetch(url, { ...init, headers })
    }
    this.tickets = readFile(cfg.ticketsFile, 'utf8')
      .then((s) => JSON.parse(s) as Record<string, Ticket>)
      .catch(() => ({}))
      // Ссылка — из текущего TRACKER_PUBLIC_URL, а не сохранённая: файл мог
      // записать узел с другим адресом трекера (или с пустым → '/tasks/N').
      .then((all) => {
        for (const ticket of Object.values(all)) ticket.url = this.taskUrl(ticket.taskId)
        return all
      })
  }

  /** E2E (rev17): токен «истёк» — следующий запрос получит 401, как у живого узла через несколько минут. */
  expireTokenForTest(): void {
    if (this.vkToken) this.vkToken = 'expired.' + this.vkToken
  }

  /** E2E (rev17): трекер «недоступен» для обращения с этой меткой — заявка создастся при сдаче. */
  failCreateForTest(marker: string): void {
    this.failCreate.add(marker)
  }
  private readonly failCreate = new Set<string>()

  /** Заявка только что заведена (жизненный цикл, ADR-0022). Наблюдатель, не участник: ошибки глотаются. */
  onRegistered?: (sessionId: string, ticket: Ticket, text: string) => void

  async find(sessionId: string): Promise<Ticket | undefined> {
    return (await this.tickets)[sessionId]
  }

  /** Заявка сессии: существующая или новая из текста первого обращения. */
  ensure(sessionId: string, text: string): Promise<Ticket> {
    const inFlight = this.pending.get(sessionId)
    if (inFlight) return inFlight
    const job = (async () => {
      const known = await this.find(sessionId)
      if (known) return known
      const ticket = await this.submit(text)
      await this.save(sessionId, ticket)
      try { this.onRegistered?.(sessionId, ticket, text) } catch { /* наблюдатель не роняет заявку */ }
      return ticket
    })()
    this.pending.set(sessionId, job)
    job.catch(() => undefined).finally(() => this.pending.delete(sessionId))
    return job
  }

  private async save(sessionId: string, ticket: Ticket): Promise<void> {
    const all = await this.tickets
    all[sessionId] = ticket
    await mkdir(dirname(this.cfg.ticketsFile), { recursive: true })
    // Атомарно — временный файл и rename: прерванная writeFile обнуляла реестр
    // «сессия → заявка», и следующий рестарт узла терял все заявки разом
    // (инцидент 17.12.2026 — реестр 46 заявок пришлось собирать заново).
    const tmp = `${this.cfg.ticketsFile}.tmp`
    await writeFile(tmp, JSON.stringify(all, undefined, 1), 'utf8')
    await rename(tmp, this.cfg.ticketsFile)
  }

  /**
   * Заказчик сам согласовал сценарий приёмки: отметка в заявке (переживает
   * рестарт), комментарий с шагами и раскадровка файлом — PO видит, на что
   * именно заказчик сказал «да».
   */
  async approveDemo(sessionId: string, ticket: Ticket, steps: string[], done: string, storyboard: string): Promise<Ticket> {
    const approved = { ...ticket, demoApprovedAt: new Date().toISOString() }
    await this.save(sessionId, approved)
    const comment = [
      `<p><strong>✅ Заказчик согласовал сценарий приёмки</strong> — ${esc(moscowTime(approved.demoApprovedAt))}</p>`,
      items('ol', steps.map(esc), ''),
      `<p><strong>Работа принята, если:</strong> ${esc(done)}</p>`,
      '<p>Раскадровка по экранам — во вложении.</p>',
    ].join('')
    const headers = await this.vkHeaders()
    await this.fetchImpl(`${this.cfg.trackerUrl}/tasks/${ticket.taskId}/comments`, {
      method: 'PUT', headers, body: JSON.stringify({ comment }),
    })
    await this.attach(ticket, `howtodemo-${ticket.taskId}.md`, new TextEncoder().encode(storyboard))
    return approved
  }

  /** Комментарий в задачу (HTML Vikunja). */
  async comment(ticket: Ticket, html: string): Promise<void> {
    const headers = await this.vkHeaders()
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/tasks/${ticket.taskId}/comments`, {
      method: 'PUT', headers, body: JSON.stringify({ comment: html }),
    })
    if (!res.ok) throw new Error(`трекер: комментарий ${res.status}`)
  }

  /** Повтор операции после сбоя должен дозаписать только недостающие комментарии. */
  async commentOnce(ticket: Ticket, html: string): Promise<void> {
    const headers = await this.vkHeaders()
    let firstId: number | undefined
    for (let page = 1; ; page++) {
      const res = await this.fetchImpl(`${this.cfg.trackerUrl}/tasks/${ticket.taskId}/comments?per_page=50&page=${page}`, { headers })
      if (!res.ok) throw new Error(`трекер: чтение комментариев ${res.status}`)
      const rows = (await res.json() ?? []) as { id: number; comment: string }[]
      if (page > 1 && rows[0]?.id === firstId) break
      firstId ??= rows[0]?.id
      if (rows.some(row => row.comment === html)) return
      if (rows.length < 50) break
    }
    await this.comment(ticket, html)
  }

  /** Все версии, включая файлы с одинаковым названием. Старый id делает повтор однозначным. */
  async transferAttachments(source: Ticket, target: Ticket) {
    const headers = await this.vkHeaders()
    const path = (id: number) => `${this.cfg.trackerUrl}/tasks/${id}`
    type Attachment = { id: number; file: { name: string } }
    const list = async (id: number): Promise<Attachment[]> => {
      const res = await this.fetchImpl(path(id), { headers })
      if (!res.ok) throw new Error('Не удалось прочитать вложения #' + id)
      return (await res.json() as { attachments?: Attachment[] }).attachments ?? []
    }
    const download = async (id: number, file: Attachment) => {
      const res = await this.fetchImpl(path(id) + '/attachments/' + file.id, { headers })
      if (!res.ok) throw new Error('Не удалось прочитать файл #' + file.id)
      return Buffer.from(await res.arrayBuffer())
    }
    const files = await list(source.taskId)
    let copied = await list(target.taskId)
    for (const file of files) {
      const name = `from-${source.taskId}-${file.id}-${file.file.name}`
      const bytes = await download(source.taskId, file)
      if (!copied.some(f => f.file.name === name)) {
        await this.attach(target, name, bytes)
        copied = await list(target.taskId)
      }
      const result = copied.find(f => f.file.name === name)
      if (!result || !bytes.equals(await download(target.taskId, result))) throw new Error('Вложение не совпало: ' + name)
    }
    return files.length
  }

  /** Вложение заказчика → файл задачи (грабля Vikunja: multipart PUT, поле files). */
  async attach(ticket: Ticket, name: string, bytes: Uint8Array): Promise<void> {
    const headers = await this.vkHeaders()
    const form = new FormData()
    form.append('files', new Blob([new Uint8Array(bytes)]), name)
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/tasks/${ticket.taskId}/attachments`, {
      method: 'PUT', headers: { authorization: headers.authorization }, body: form,
    })
    if (!res.ok) throw new Error(`трекер: вложение ${name} ${res.status}`)
  }

  /**
   * Итог микродиалога: описание задачи — постановка в формате БФТ, комментарий —
   * краткая сводка, вложение — файл полного контекста (HowToDemo п.10).
   */
  async finalize(ticket: Ticket, intake: Intake, transcript: string): Promise<void> {
    const headers = await this.vkHeaders()
    const task = `${this.cfg.trackerUrl}/tasks/${ticket.taskId}`
    // POST в Vikunja перезаписывает задачу целиком: меняем два поля у текущей.
    const current = (await (await this.fetchImpl(task, { headers })).json()) as Record<string, unknown>
    const res = await this.fetchImpl(task, {
      method: 'POST', headers,
      body: JSON.stringify({
        ...current,
        title: (intake.title || intake.summary).split('\n')[0].slice(0, 120),
        description: intakeHtml(intake, ticket.taskId, ticket.demoApprovedAt),
      }),
    })
    if (!res.ok) throw new Error(`трекер: обновление задачи ${res.status}`)
    const summary = [
      '<p><strong>Сводка ассистента портала</strong></p>',
      items('ul', [
        `Заказчик: ${esc(intake.customerName)} &lt;${esc(intake.customerEmail)}&gt;`,
        `Суть: ${esc(intake.summary)}`,
        `HowToDemo: шагов — ${intake.howToDemo.length}${ticket.demoApprovedAt ? ', согласован заказчиком' : ', НЕ согласован'}; глоссарий — ${intake.glossary.length}`,
        `Открытых вопросов: ${intake.openQuestions.length}`,
      ], ''),
      '<p>Полный контекст диалога — во вложении.</p>',
    ].join('')
    await this.fetchImpl(`${task}/comments`, { method: 'PUT', headers, body: JSON.stringify({ comment: summary }) })
    await this.attach(ticket, `context-${ticket.taskId}.md`, new TextEncoder().encode(transcript))
  }

  /**
   * Обращения заказчика для стартового экрана: заявки его сессий (браузер
   * помнит их сам) — свежие первыми, статус — колонка доски «Запросы».
   */
  async requestText(ticket: Ticket): Promise<string> {
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/tasks/${ticket.taskId}`, { headers: await this.vkHeaders() })
    if (!res.ok) throw new Error('Трекер не вернул материалы заявки: ' + res.status)
    const task = await res.json() as { title: string; description?: string }
    return [task.title, (task.description ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')].filter(Boolean).join('\n')
  }

  async overview(sessionIds: readonly string[]): Promise<RequestSummary[]> {
    const all = await this.tickets
    const own = sessionIds.flatMap((sessionId) => (all[sessionId] ? [{ sessionId, ticket: all[sessionId] }] : []))
    if (!own.length) return []
    const headers = await this.vkHeaders()
    const buckets = await this.requestBuckets()
    const listed = new Map(buckets.flatMap(bucket => (bucket.tasks ?? []).map(task => [task.id, { task, status: bucket.title }] as const)))
    const items: RequestSummary[] = []
    // В ответе доски уже есть данные задач. За пределами её страницы дочитываем
    // карточки небольшими группами, чтобы опросы не перегружали БД трекера.
    for (let i = 0; i < own.length; i += 4) {
      const batch = await Promise.all(own.slice(i, i + 4).map(async ({ sessionId, ticket }) => {
        const entry = listed.get(ticket.taskId)
        let task = entry?.task
        if (!task?.title || !task.created) {
          const res = await this.fetchImpl(`${this.cfg.trackerUrl}/tasks/${ticket.taskId}`, { headers })
          if (res.status === 404 || res.status === 410 || res.status === 403) return
          if (!res.ok) throw new Error(`трекер: чтение заявки #${ticket.taskId} — HTTP ${res.status}`)
          task = await res.json() as TrackerTask
        }
        return {
          sessionId, taskId: ticket.taskId, url: ticket.url,
          title: task.title || `Заявка #${ticket.taskId}`, created: task.created ?? '',
          status: entry?.status ?? (task.done ? 'Закрыта' : buckets[0]?.title),
          demoApproved: !!ticket.demoApprovedAt,
        }
      }))
      for (const item of batch) if (item) items.push(item)
    }
    return items.sort((a, b) => b.created.localeCompare(a.created) || b.taskId - a.taskId)
  }

  /** Все сессии портала, по которым заведена заявка (страница «Все заявки», ADR-0012). */
  async sessionIds(): Promise<string[]> {
    return Object.keys(await this.tickets)
  }

  /** Доска со всеми обращениями: вид «Запросы» проекта БФТ (или сам проект). */
  async boardUrl(): Promise<string> {
    const pid = await this.projectId()
    const view = (await this.requestsView().catch(() => undefined))?.id
    if (!this.cfg.trackerPublicUrl) return ''
    return `${this.cfg.trackerPublicUrl}/projects/${pid}${view ? `/${view}` : ''}`
  }

  private async requestsView(): Promise<{ id: number } | undefined> {
    const pid = await this.projectId()
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/projects/${pid}`, { headers: await this.vkHeaders() })
    if (!res.ok) throw new Error(`трекер: чтение проекта — HTTP ${res.status}`)
    const views = ((await res.json()) as { views?: { id: number; title: string; view_kind: string }[] }).views ?? []
    return views.find((v) => v.title === 'Запросы') ?? views.find((v) => v.view_kind === 'kanban')
  }

  /**
   * Перенести задачу в колонку доски «Запросы» (ADR-0022, шаг 4: так переносит цикл заявки).
   * Задача стоит не в одной из `allowedFrom` (PO поставил сам) — не трогаем, отдаём, где она.
   */
  /** Перенос в колонку, если задача сейчас в одной из allowedFrom; from — колонка до вызова. */
  async moveRequest(taskId: number, to: string, allowedFrom: readonly string[]): Promise<{ moved: boolean; column: string; from?: string }> {
    const view = await this.requestsView()
    if (!view) throw new Error('трекер: вида «Запросы» нет')
    const columns = await this.requestBuckets(view)
    const current = columns.find(b => b.tasks?.some(t => t.id === taskId))?.title ?? columns[0]?.title ?? ''
    if (current === to) return { moved: false, column: to }
    if (!allowedFrom.includes(current)) return { moved: false, column: current }
    const pid = await this.projectId()
    const headers = await this.vkHeaders()
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/projects/${pid}/views/${view.id}/buckets`, { headers })
    const buckets = (await res.json()) as { id: number; title: string }[]
    const target = Array.isArray(buckets) ? buckets.find((b) => b.title === to) : undefined
    if (!target) throw new Error(`трекер: колонки «${to}» на доске «Запросы» нет`)
    const moved = await this.fetchImpl(`${this.cfg.trackerUrl}/projects/${pid}/views/${view.id}/buckets/${target.id}/tasks`, {
      method: 'POST', headers, body: JSON.stringify({ task_id: taskId }),
    })
    if (!moved.ok) throw new Error(`трекер: перенос в «${to}» ${moved.status}`)
    return { moved: true, column: to, from: current }
  }

  private async requestBuckets(knownView?: { id: number }): Promise<RequestBucket[]> {
    const view = knownView ?? await this.requestsView()
    if (!view) return []
    const pid = await this.projectId()
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/projects/${pid}/views/${view.id}/tasks?per_page=200`, { headers: await this.vkHeaders() })
    if (!res.ok) throw new Error(`трекер: чтение доски — HTTP ${res.status}`)
    const buckets = await res.json() as RequestBucket[]
    if (!Array.isArray(buckets)) throw new Error('трекер: неверный ответ доски')
    return buckets
  }

  private async vkHeaders(): Promise<Record<string, string>> {
    if (!this.vkToken) {
      const res = await this.fetchImpl(`${this.cfg.trackerUrl}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: this.cfg.trackerUser, password: this.cfg.trackerPassword }),
      })
      if (!res.ok) throw new Error(`трекер: вход ${res.status}`)
      this.vkToken = ((await res.json()) as { token: string }).token
    }
    return { authorization: `Bearer ${this.vkToken}`, 'content-type': 'application/json' }
  }

  private async projectId(): Promise<number> {
    if (this.vkProject) return this.vkProject
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/projects`, { headers: await this.vkHeaders() })
    const projects = (await res.json()) as { id: number; title: string }[]
    const found = projects.find((p) => p.title.startsWith('БФТ'))
    if (!found) throw new Error('трекер: проект БФТ не найден (посейте: start.sh)')
    this.vkProject = found.id
    return found.id
  }

  private async submit(text: string): Promise<Ticket> {
    for (const marker of this.failCreate) {
      if (!text.includes(marker)) continue
      this.failCreate.delete(marker)
      throw new Error('трекер: создание задачи 503 (e2e)')
    }
    const body = text.trim()
    const email = EMAIL.exec(body)?.[0]
    const description = [
      '<h1>Запрос инициативы (портал заказчика)</h1>',
      `<p><strong>Заказчик:</strong> ${email ? `&lt;${esc(email)}&gt;` : 'уточняется в диалоге'}</p>`,
      body ? paragraphs(body) : '<p>(текст будет добавлен в диалоге)</p>',
    ].join('')

    const pid = await this.projectId()
    const res = await this.fetchImpl(`${this.cfg.trackerUrl}/projects/${pid}/tasks`, {
      method: 'PUT',
      headers: await this.vkHeaders(),
      body: JSON.stringify({ title: body.split('\n')[0].slice(0, 80) || 'Запрос заказчика', description }),
    })
    if (res.status !== 201) throw new Error(`трекер: создание задачи ${res.status}`)
    const taskId = ((await res.json()) as { id: number }).id

    // Лейбл «запрос» (грабля Vikunja: только отдельным PUT). Не роняет заявку.
    try {
      const labels = await this.fetchImpl(`${this.cfg.trackerUrl}/labels`, { headers: await this.vkHeaders() })
      const label = ((await labels.json()) as { id: number; title: string }[]).find((l) => l.title === 'запрос')
      if (label) {
        await this.fetchImpl(`${this.cfg.trackerUrl}/tasks/${taskId}/labels`, {
          method: 'PUT', headers: await this.vkHeaders(), body: JSON.stringify({ label_id: label.id }),
        })
      }
    } catch { /* лейбл — косметика */ }

    return { taskId, url: this.taskUrl(taskId) }
  }

  /** Публичная ссылка на задачу; '' — трекер наружу не опубликован. */
  private taskUrl(taskId: number): string {
    return this.cfg.trackerPublicUrl ? `${this.cfg.trackerPublicUrl}/tasks/${taskId}` : ''
  }
}

let shared: Backlog | undefined

/**
 * Один Backlog на процесс: им пользуются и узел customer-form (заявка по первому
 * сообщению), и инструмент сдачи внутри пресета агента (customer-form/tool).
 */
export function sharedBacklog(): Backlog {
  shared ??= new Backlog(cfgFromEnv(process.env))
  return shared
}
