// One durable coordinator per ticket. Updates acknowledge admission, not completion.
import {
  allHandlersFinished, ApplicationFailure, condition, continueAsNew, defineQuery, defineUpdate,
  proxyActivities, setHandler, workflowInfo,
} from '@temporalio/workflow'
import { PORTAL_TASK_QUEUE, type DeepBuildRequest, type DeepBuildResult } from './events.js'

export type GenerationMode = 'portal' | 'client'
export interface GenerationInput { taskId: number; sessionId: string; slug: string; revision: string; key: string; mode: GenerationMode; queries: string[] }
interface GenerationJob extends GenerationInput { startedAt: string }
interface Status { key: string; mode: GenerationMode; stage: 'queued' | 'building' | 'awaiting_client' | 'validating' | 'ready' | 'failed'; detail?: string }
interface ClientAnswer { key: string; canon: string; digest: string }
interface Activities {
  buildDeep(input: DeepBuildRequest): Promise<DeepBuildResult>
  prepareMcpClient(job: GenerationJob): Promise<string>
  validateMcpClient(job: GenerationJob, canon: string): Promise<{ stage: 'ready' | 'awaiting_client' | 'failed'; detail: string }>
}
const activities = proxyActivities<Activities>({
  taskQueue: PORTAL_TASK_QUEUE, startToCloseTimeout: '45 minutes', scheduleToCloseTimeout: '3 days',
  retry: { initialInterval: '10 seconds', maximumInterval: '5 minutes' },
})
const portal = proxyActivities<Pick<Activities, 'buildDeep'>>({
  taskQueue: PORTAL_TASK_QUEUE, startToCloseTimeout: '45 minutes', heartbeatTimeout: '2 minutes',
  scheduleToCloseTimeout: '3 days', retry: { initialInterval: '30 seconds', maximumInterval: '5 minutes' },
})
const begin = defineUpdate<Status, [GenerationInput]>('generate')
const submit = defineUpdate<Status, [ClientAnswer]>('submitCanon')
const status = defineQuery<Status | undefined, [string]>('generationStatus')
const reject = (message: string): never => { throw ApplicationFailure.nonRetryable(message) }
interface Carry { history: Status[] }

export async function McpBftGeneration(taskId: number, carry?: Carry): Promise<void> {
  const history = new Map((carry?.history ?? []).map(s => [s.key, s]))
  let job: GenerationJob | undefined
  let current: Status | undefined
  let answer: ClientAnswer | undefined
  const submitted = new Set<string>()
  setHandler(status, key => history.get(key))
  setHandler(begin, input => {
    const existing = history.get(input.key)
    if (existing) {
      if (existing.mode !== input.mode) return reject('Этот запуск уже принят с другим плательщиком.')
      return existing
    }
    if (job) return reject('По заявке уже идёт генерация: ' + job.key)
    if (input.taskId !== taskId) return reject('Неверная заявка')
    job = { ...input, startedAt: new Date().toISOString() }
    submitted.clear()
    current = { key: input.key, mode: input.mode, stage: 'queued' }
    history.set(input.key, current)
    return current
  })
  setHandler(submit, input => {
    const state = history.get(input.key)
    if (!state || state.mode !== 'client') return reject('Нет клиентской генерации с таким ключом.')
    if (state.stage === 'ready' || state.stage === 'failed' || (job?.key === input.key && submitted.has(input.digest))) return state
    if (job?.key !== input.key || state.stage !== 'awaiting_client') return reject('Сначала дождитесь задания для клиента.')
    answer = input
    submitted.add(input.digest)
    state.stage = 'validating'
    delete state.detail
    return state
  })
  for (;;) {
    await condition(() => !!job)
    const active = job!
    const state = current!
    try {
      if (active.mode === 'portal') {
        state.stage = 'building'
        const result = await portal.buildDeep({ ...active, reason: 'mcp-portal' })
        state.stage = result.stage === 'ready' ? 'ready' : 'failed'
        state.detail = result.error ?? result.reason
      } else {
        const prompt = await activities.prepareMcpClient(active)
        state.detail = prompt
        state.stage = 'awaiting_client'
        while (true) {
          await condition(() => !!answer)
          const result = await activities.validateMcpClient(active, answer!.canon)
          answer = undefined
          state.stage = result.stage
          state.detail = result.stage === 'awaiting_client' ? result.detail + '\n\n' + prompt : result.detail
          if (result.stage !== 'awaiting_client') break
        }
      }
    } catch (err) {
      state.stage = 'failed'
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause : err
      state.detail = cause instanceof Error ? cause.message : String(cause)
    }
    job = undefined
    answer = undefined
    if (workflowInfo().continueAsNewSuggested) {
      await condition(allHandlersFinished)
      if (!job) await continueAsNew<typeof McpBftGeneration>(taskId, { history: [...history.values()] })
    }
  }
}
