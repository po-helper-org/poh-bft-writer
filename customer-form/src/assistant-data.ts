import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Backlog } from './host.js'
import { formOfRequest, answersMarkdown } from './forms.js'
import { planFiles } from './plan.js'
import { deepFiles, readIntake } from './bft-deep.js'
import { FAST_ROOT, fastFiles, fastSlug, fastPageUrl } from './bft-fast.js'
import { CANCELLABLE_FROM, CLOSED_COLUMNS, COLUMN_CANCELLED, DUPLICATE_FILE, wishesComment, type DuplicateMark } from './duplicates.js'
import type { BftCard } from './bft-list.js'
import type { RequestDocs } from './request-docs.js'

export type PortalCard = BftCard & { docs?: RequestDocs }
export interface BoardCard {
  id: number; title: string; status: string; kind: 'bft' | 'requests'; description?: string
  statuses: string[]; assignee?: { id: number } | null
  stage?: string; stageTaskId?: number; choices: string[]; links: { id: number }[]
}
export interface AssistantBoard {
  transferRequirements(from: number, to: number): Promise<void>
  cards(portal: PortalCard[]): Promise<BoardCard[]>
  moveStatus(kind: BoardCard['kind'], id: number, status: string): Promise<unknown>
  deleteCard(kind: BoardCard['kind'], id: number): Promise<void>
  setStage(id: number, stage: string, reason?: string): Promise<void>
}

export async function readArtifact(taskId: number, kind: string, offset: number) {
  const slug = fastSlug(taskId)
  const files = fastFiles(FAST_ROOT, slug)
  const options = new Map(Object.entries({
    fast: files.md, deep: deepFiles(files, slug).md, context: files.contextMap,
    planning: planFiles(files.dir).note, primary: files.primary,
    requirements: files.requirements, personas: files.personas, intake: join(files.dir, 'intake.json'),
  }))
  const path = options.get(kind)
  if (kind === 'answers') {
    const form = await formOfRequest(files.dir)
    if (!form) throw new Error('Форма вопросов ещё не создана')
    const text = answersMarkdown(form)
    return { kind, offset, length: text.length, text: text.slice(offset, offset + 8000) }
  }
  if (!path) throw new Error('Неизвестный вид документа')
  const text = await readFile(path, 'utf8').catch(e => {
    if (e.code === 'ENOENT') throw new Error('Такого документа у заявки пока нет')
    throw e
  })
  return { kind, offset, length: text.length, text: text.slice(offset, offset + 8000) }
}

const PENDING = 'assistant-merge-pending.json'

async function markOf(dir: string, file = DUPLICATE_FILE): Promise<DuplicateMark | undefined> {
  try { return JSON.parse(await readFile(join(dir, file), 'utf8')) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
}

/** Сохраняем обе заявки и их документы. Номер оригинала закрепляется до переноса,
 * поэтому повтор после сбоя завершает ту же операцию. */
type MergeCard = Pick<PortalCard, 'taskId' | 'sessionId' | 'title' | 'status'>
export async function checkMerge(dup: MergeCard, original: MergeCard) {
  const dir = (id: number) => fastFiles(FAST_ROOT, fastSlug(id)).dir
  if (dup.taskId === original.taskId || !original.status || CLOSED_COLUMNS.includes(original.status)
    || await markOf(dir(original.taskId)) || await markOf(dir(original.taskId), PENDING)) throw new Error('Нужен другой действующий оригинал')
  const path = dir(dup.taskId)
  const mark = await markOf(path)
  const pending = await markOf(path, PENDING)
  if ([mark, pending].some(m => m && m.of !== original.taskId)) throw new Error(`У заявки уже есть другой оригинал`)
  if (!CANCELLABLE_FROM.includes(dup.status ?? '') && !((mark || pending) && dup.status === COLUMN_CANCELLED)) {
    throw new Error(`Статус «${dup.status}» не допускает объединения`)
  }
  return { mark, pending, path }
}

export async function mergePortalRequests(backlog: Backlog, dup: MergeCard, original: MergeCard) {
  const { mark, pending, path } = await checkMerge(dup, original)
  let wishes = (mark ?? pending)?.wishes ?? ''
  if (!mark && !pending) {
    const intake = await readIntake(fastFiles(FAST_ROOT, fastSlug(dup.taskId)))
    wishes = [dup.title, intake?.summary, intake?.asis, intake?.gap, intake?.tobe].filter(Boolean).join('\n')
    await mkdir(path, { recursive: true })
    await writeFile(join(path, PENDING), JSON.stringify({ of: original.taskId, ofSession: original.sessionId, at: new Date().toISOString(), wishes }), { flag: 'wx' })
  }
  const move = await backlog.moveRequest(dup.taskId, COLUMN_CANCELLED, CANCELLABLE_FROM)
  if (move.column !== COLUMN_CANCELLED) {
    if (!mark) await unlink(join(path, PENDING))
    throw new Error(`Статус дубля изменился на «${move.column}». Проверьте карточку.`)
  }
  if (!mark) await rename(join(path, PENDING), join(path, DUPLICATE_FILE))
  const link = (c: MergeCard) => `<a href="${fastPageUrl(c.sessionId)}">#${c.taskId}</a>`
  await backlog.commentOnce({ taskId: original.taskId, url: '' }, `<p>Присоединён дубль ${link(dup)}. Постановка и материалы сохранены в исходной заявке.</p>` + (wishes ? wishesComment(dup, wishes, '') : ''))
  await backlog.commentOnce({ taskId: dup.taskId, url: '' }, `<p>Отменена как дубль ${link(original)}.</p>`)
}
