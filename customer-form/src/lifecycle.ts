/**
 * Жизненный цикл БФТ (ADR-0022): портал — клиент Temporal. Каждое событие заявки
 * уходит в её workflow `bft-<taskId>` (signalWithStart: первый же сигнал заводит
 * цикл). Портал от Temporal не зависит: адреса нет — цикл выключен; Temporal
 * недоступен — событие только в журнал, портал работает как раньше (теневой режим,
 * шаги 0–1 перехода).
 *
 * Схема событий — bft-flow/src/events.ts; здесь копия того, что шлёт портал.
 */
import { Client, Connection, type WorkflowClient, WorkflowUpdateFailedError, WithStartWorkflowOperation } from '@temporalio/client'
import { createHash } from 'node:crypto'
import { dataConverterFromEnv } from './temporal-codec.js'

export const TASK_QUEUE = 'bft-flow'
export const WORKFLOW_TYPE = 'BftLifecycle'
export const workflowIdOf = (taskId: number): string => `bft-${taskId}`

export type ActorKind = 'customer' | 'po' | 'team' | 'system' | 'mail'
export interface LifecycleEvent {
  eventId: string
  at: string
  actor: { kind: ActorKind; id?: string; name?: string }
  kind: string
  summary?: string
  data?: Record<string, unknown>
}

export interface LifecycleRequest { taskId: number; slug: string; sessionId: string; title?: string; createdAt: string }

export interface LifecycleStatus {
  taskId: number
  stage: string
  waitingFor: string[]
  round: number
  events: number
  updatedAt: string
  [key: string]: unknown
}

/** Входящее событие заявки (отправка формы) со статусом пересборки — копия InboxEntry из bft-flow/src/events.ts. */
export type InboxRebuildState = 'waiting' | 'building' | 'ready' | 'failed' | 'skipped'
export interface InboxEntry {
  id: string
  kind: 'formSubmitted'
  at: string
  formId: string
  author?: string
  addressees: string[]
  saved: number
  unknown: number
  coveredBy?: string
  rebuild: { state: InboxRebuildState; dueAt?: string; at?: string; reason?: string }
}

const RETRY_AFTER_MS = 30_000
const BOARD_STATUS_TTL_MS = 5 * 60_000
type BoardStatus = Pick<LifecycleStatus, 'stage' | 'waitingFor' | 'round'>

/** Исход отправки события в цикл заявки (Lifecycle.deliver). */
export type LifecycleDelivery = 'delivered' | 'closed' | 'failed'

export interface GenerationInput {
  taskId: number; slug: string; sessionId: string; revision: string
  key: string; mode: 'portal' | 'client'; queries: string[]
}
export interface GenerationJob extends GenerationInput { startedAt: string }
export interface GenerationStatus {
  key: string; mode: GenerationInput['mode']
  stage: 'queued' | 'building' | 'awaiting_client' | 'validating' | 'ready' | 'failed'
  detail?: string
}
export interface ClientVerdict { stage: 'ready' | 'awaiting_client' | 'failed'; detail: string }

export class Lifecycle {
  private client?: Promise<Client>
  private failedAt = 0
  private readonly closed = new Set<number>()
  private readonly boardStatuses = new Map<number, { status: BoardStatus; readAt: number }>()

  constructor(
    readonly address = (process.env.TEMPORAL_ADDRESS ?? '').trim(),
    readonly namespace = (process.env.TEMPORAL_NAMESPACE ?? 'bft').trim(),
    private readonly log: (message: string) => void = (m) => console.warn(m),
  ) {}

  get enabled(): boolean { return !!this.address }

  private async connect(): Promise<Client | undefined> {
    if (!this.enabled) return undefined
    if (!this.client) {
      if (Date.now() - this.failedAt < RETRY_AFTER_MS) return undefined
      this.client = Connection.connect({ address: this.address, connectTimeout: '5s' })
        .then((connection) => new Client({ connection, namespace: this.namespace, dataConverter: dataConverterFromEnv(this.namespace) }))
      this.client.catch((e: Error) => {
        this.client = undefined
        this.failedAt = Date.now()
        this.log(`[customer-form] жизненный цикл: Temporal ${this.address} недоступен — ${e.message}`)
      })
    }
    return this.client.catch(() => undefined)
  }

  private async generationCall<T>(call: (workflow: WorkflowClient) => Promise<T>): Promise<T> {
    const client = await this.connect()
    if (!client) throw new Error('Нет соединения с Temporal. Повторите команду с тем же ключом.')
    try {
      return await client.withDeadline(Date.now() + 20_000, () => call(client.workflow))
    } catch (err) {
      if (err instanceof WorkflowUpdateFailedError && err.cause instanceof Error) throw new Error(err.cause.message)
      throw err
    }
  }

  async startGeneration(input: GenerationInput): Promise<GenerationStatus> {
    return this.generationCall(workflow => workflow.executeUpdateWithStart('generate', {
      args: [input],
      startWorkflowOperation: new WithStartWorkflowOperation('McpBftGeneration', {
        workflowId: `bft-generation-${input.taskId}`, taskQueue: TASK_QUEUE,
        args: [input.taskId], workflowIdConflictPolicy: 'USE_EXISTING',
      }),
    }))
  }

  async generationStatus(taskId: number, key: string): Promise<GenerationStatus | undefined> {
    return this.generationCall(workflow => workflow.getHandle(`bft-generation-${taskId}`).query('generationStatus', key))
  }

  async submitGeneration(taskId: number, key: string, canon: string): Promise<GenerationStatus> {
    const digest = createHash('sha256').update(canon).digest('hex')
    return this.generationCall(workflow => workflow.getHandle(`bft-generation-${taskId}`).executeUpdate('submitCanon', { args: [{ key, canon, digest }] }))
  }

  /** Событие заявки → её цикл (заводит цикл, если его ещё нет). false — не доставлено (дошлём позже). */
  async record(request: LifecycleRequest, event: LifecycleEvent): Promise<boolean> {
    return (await this.deliver(request, event)) !== 'failed'
  }

  /**
   * То же, но с исходом: «delivered» — цикл принял событие и сам его обработает;
   * «closed» — цикл заявки уже закрыт (передан в работу, отменён) и событие не обработает;
   * «failed» — Temporal недоступен. Кто ждёт от цикла действия (сборки), различает
   * «closed» и «delivered»: закрытый цикл ничего не сделает — делать самому.
   */
  async deliver(request: LifecycleRequest, event: LifecycleEvent): Promise<LifecycleDelivery> {
    const client = await this.connect()
    if (!client) return 'failed'
    try {
      await client.workflow.signalWithStart(WORKFLOW_TYPE, {
        workflowId: workflowIdOf(request.taskId),
        taskQueue: TASK_QUEUE,
        args: [request],
        signal: 'event',
        signalArgs: [event],
        // Завершённый цикл (отменён, передан) новым событием не воскрешаем; прерванный
        // администратором (terminate — например, пересбор теневой истории) — заводим заново.
        workflowIdReusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY',
      })
      return 'delivered'
    } catch (e) {
      // Цикл закрыт (отменён, передан в исполнение): события ему больше не нужны — не повторяем.
      if ((e as Error).name === 'WorkflowExecutionAlreadyStartedError') {
        if (!this.closed.has(request.taskId)) this.log(`[customer-form] жизненный цикл #${request.taskId}: цикл закрыт — события больше не шлём`)
        this.closed.add(request.taskId)
        return 'closed'
      }
      this.log(`[customer-form] жизненный цикл #${request.taskId}: событие ${event.kind} не доставлено — ${(e as Error).message}`)
      return 'failed'
    }
  }

  /** Входящие события цикла (query `inbox`); undefined — цикла нет или Temporal недоступен. */
  async inbox(taskId: number): Promise<InboxEntry[] | undefined> {
    const client = await this.connect()
    if (!client) return undefined
    try {
      return await client.workflow.getHandle(workflowIdOf(taskId)).query<InboxEntry[]>('inbox')
    } catch {
      return undefined
    }
  }

  /** Доска берёт стадию из фоновой сверки. До первой сверки и при долгом сбое используются документы заявки. */
  boardStatus(taskId: number): BoardStatus | undefined {
    const entry = this.boardStatuses.get(taskId)
    if (entry && Date.now() - entry.readAt < BOARD_STATUS_TTL_MS) return entry.status
    this.boardStatuses.delete(taskId)
    return undefined
  }

  async currentStatus(taskId: number): Promise<LifecycleStatus | undefined> {
    const client = await this.connect()
    if (!client) return undefined
    const readAt = Date.now()
    try {
      const status = await client.workflow.getHandle(workflowIdOf(taskId)).query<LifecycleStatus>('status')
      if (readAt >= (this.boardStatuses.get(taskId)?.readAt ?? 0)) {
        const { stage, waitingFor, round } = status
        this.boardStatuses.set(taskId, { status: { stage, waitingFor, round }, readAt })
      }
      return status
    } catch {
      return undefined
    }
  }

  /** Статус и хроника цикла; undefined — цикла нет или Temporal недоступен. */
  async status(taskId: number): Promise<{ status: LifecycleStatus; timeline: unknown[] } | undefined> {
    const client = await this.connect()
    if (!client) return undefined
    try {
      const handle = client.workflow.getHandle(workflowIdOf(taskId))
      const [status, timeline] = await Promise.all([handle.query<LifecycleStatus>('status'), handle.query<unknown[]>('timeline')])
      return { status, timeline }
    } catch {
      return undefined
    }
  }
}

let shared: Lifecycle | undefined
export function sharedLifecycle(): Lifecycle {
  shared ??= new Lifecycle()
  return shared
}

/** «Заявка заведена» — первое событие цикла; eventId постоянный: повтор (догрузка при старте) не задваивается. */
export function registeredEvent(at: string, title?: string): LifecycleEvent {
  return { eventId: 'registered', at, actor: { kind: 'customer' }, kind: 'registered', ...(title ? { summary: `Заявка заведена: ${title}` } : {}) }
}
