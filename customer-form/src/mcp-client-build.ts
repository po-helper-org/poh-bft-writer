import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ApplicationFailure } from '@temporalio/activity'
import { deepFiles, deepJudge, failDeep, finishDeep, readDeepState, saveDeepState, type DeepJudgeInput, type DeepState, type DeepTrail, type PreviousAttempt } from './bft-deep.js'
import { FAST_ROOT, fastFiles, fastPageUrl, fastSlug, fastState, portalUrl } from './bft-fast.js'
import type { Backlog, Ticket } from './host.js'
import type { ClientVerdict, GenerationJob } from './lifecycle.js'
import type { BftMcpDeps } from './mcp-bft.js'

interface McpDeepRun { input: DeepJudgeInput; sourcesPath: string; startedAt: string; attempts: number; trail: DeepTrail; previous?: PreviousAttempt; acceptedAt?: string; last?: { digest: string; result: ClientVerdict } }
const deepRunPath = (dir: string, job?: GenerationJob) => join(dir, job
  ? 'mcp-deep-' + createHash('sha256').update(job.key).digest('hex') + '.json'
  : 'mcp-deep.json')

async function readRun(path: string): Promise<McpDeepRun | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
}

async function saveRun(path: string, run: McpDeepRun) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(run), 'utf8')
  await rename(tmp, path)
}

type ClientDeps = Pick<BftMcpDeps, 'deepInput' | 'reportDeep'>
async function checkJob(files: ReturnType<typeof fastFiles>, job?: GenerationJob) {
  const fast = await fastState(files)
  if (!fast?.approvedAt || (job && fast.rev !== job.revision)) {
    throw ApplicationFailure.nonRetryable('Для выбранной версии брифа требуется согласование заказчика.')
  }
}

export async function prepareClientBft(deps: ClientDeps, sessionId: string, ticket: Ticket, queries: string[], job?: GenerationJob) {
  const files = fastFiles(FAST_ROOT, fastSlug(ticket.taskId))
  await checkJob(files, job)
  const path = deepRunPath(files.dir, job)
  let run = job ? await readRun(path) : undefined
  const startedAt = job?.startedAt ?? new Date().toISOString()
  if (!run) {
    const prepared = await deps.deepInput(ticket, sessionId, queries)
    run = { input: prepared.input, sourcesPath: prepared.sourcesPath, startedAt, attempts: 0, trail: { lintErrorsByAttempt: [], checkErrorsByAttempt: [], warnings: [], fixes: [] } }
    await saveRun(path, run)
  }
  const judge = await deepJudge(run.input)
  if (!job) {
    const current = await readDeepState(judge.files)
    if (current?.stage !== 'ready') await saveDeepState(judge.files, { stage: 'building', startedAt })
  }
  const prompt = judge.prompt()
  return [
    `Заявка #${ticket.taskId}. Источники: ${run.input.sources ? `${run.input.sources.source || 'Jira/Confluence'}, находок ${run.input.sources.count} (${run.input.sources.mode})` : 'не подключены'}. Сгенерируй полный канон своей моделью. Сдай его целиком через ${job ? 'bft_submit_generated' : 'bft_submit_full_bft'}.`,
    '', '=== SYSTEM ===', prompt.system, '', '=== USER ===', prompt.user,
  ].join('\n')
}

export async function submitClientBft(deps: ClientDeps, sessionId: string, ticket: Ticket, canon: string, job?: GenerationJob): Promise<ClientVerdict> {
  const slug = fastSlug(ticket.taskId)
  const files = fastFiles(FAST_ROOT, slug)
  const path = deepRunPath(files.dir, job)
  const run = await readRun(path)
  if (!run) throw new Error('Сначала получите задание на генерацию.')
  const digest = createHash('sha256').update(canon).digest('hex')
  if (job && run.last?.digest === digest) return run.last.result
  if (run.acceptedAt) throw new Error('Канон по этому заданию уже принят.')
  if (job) await checkJob(files, job)
  if (canon.trim().length < 500) return { stage: 'awaiting_client', detail: 'Нужен полный текст канона от 500 знаков.' }
  const output = deepFiles(files, slug)
  const existing = await readDeepState(output)
  if (job && existing && existing.startedAt > job.startedAt) return { stage: 'failed', detail: 'В DSH начата более новая сборка.' }
  run.attempts += 1
  let result: ClientVerdict
  let state: DeepState
  if (job && existing?.stage === 'ready' && existing.startedAt === job.startedAt) {
    state = existing
  } else {
    // Проверяем черновик отдельно: сбой линтера или рендера сохраняет прежний документ.
    const prefix = join(files.dir, '.mcp-draft-' + randomUUID())
    const draft = { md: prefix + '.md', html: prefix + '.html', state: prefix + '.json' }
    try {
      const judge = await deepJudge(run.input, draft)
      const verdict = await judge.judge(canon, run.attempts >= 3)
      run.trail.lintErrorsByAttempt.push(verdict.lintErrors)
      run.trail.checkErrorsByAttempt.push(verdict.checkErrors)
      run.trail.warnings = verdict.warnings
      run.trail.fixes = verdict.fixes
      if (!verdict.ok) {
        run.previous = verdict.previous
        const failed = run.attempts >= 6 && (!!job || existing?.stage !== 'ready')
        if (failed && existing?.stage !== 'ready') {
          const failure = await failDeep(run.input, judge.files, judge.fastMd, run.trail, run.attempts, run.startedAt, verdict.previous.errors)
          await saveDeepState(output, failure)
        }
        result = { stage: failed ? 'failed' : 'awaiting_client', detail: `Канон не принят (сдача ${run.attempts}).\n${verdict.previous.errors}\n${verdict.previous.warnings ?? ''}` }
        if (job) run.last = { digest, result }
        await saveRun(path, run)
        return result
      }
      state = await finishDeep(run.input, judge, verdict.canon, run.trail, run.attempts, run.startedAt)
      if (job) await checkJob(files, job)
      await rename(draft.md, output.md)
      await rename(draft.html, output.html)
      await saveDeepState(output, state)
    } finally {
      await Promise.all(Object.values(draft).map(path => rm(path, { force: true })))
    }
  }
  await deps.reportDeep(ticket, state, run.sourcesPath)
  result = { stage: 'ready', detail: [
    `Полный БФТ принят (сдача ${run.attempts}) по заявке #${ticket.taskId}.`,
    `Страница документа: ${fastPageUrl(sessionId)}`,
    `Выгрузка: ${['docx', 'pdf', 'md'].map(f => portalUrl(`/api/customer-form.bftDownload?session=${encodeURIComponent(sessionId)}&doc=deep&format=${f}`)).join(' · ')}`,
    `Вопросов к согласованию: ${state.questions?.length ?? 0}. Замечаний: ${run.trail.warnings.length}.`,
    state.quality?.metrics ? `Метрики качества: ${JSON.stringify(state.quality.metrics).slice(0, 600)}` : '',
    `Дальше: bft_create_form (вопросы заказчику и командам), затем bft_export_for_confluence. Документ: ${slug}.md`,
  ].filter(Boolean).join('\n') }
  run.acceptedAt = state.finishedAt
  if (job) run.last = { digest, result }
  await saveRun(path, run)
  return result
}

export function clientGenerationActivities(backlog: Backlog, deps: ClientDeps) {
  const target = async (job: GenerationJob) => {
    const ticket = await backlog.find(job.sessionId)
    if (!ticket || ticket.taskId !== job.taskId) throw ApplicationFailure.nonRetryable('Заявка не найдена.')
    return ticket
  }
  return {
    async prepareMcpClient(job: GenerationJob) {
      return prepareClientBft(deps, job.sessionId, await target(job), job.queries, job)
    },
    async validateMcpClient(job: GenerationJob, canon: string) {
      return submitClientBft(deps, job.sessionId, await target(job), canon, job)
    },
  }
}
