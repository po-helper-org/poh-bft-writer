import { escapeHtml, plainText, type BoardKind, type Card, type Overview, type PortalItem } from './model.js'

export const FUNNEL_STAGES = ['BACKLOG', 'REQUEST_DONE', 'DEEP_DONE', 'REVIEW_DONE', 'PUBLISHED', 'CANCELED'] as const
export type FunnelStage = typeof FUNNEL_STAGES[number]
export const STAGE_HINT: Record<FunnelStage, string> = {
  BACKLOG: 'Стартовый статус заявки',
  REQUEST_DONE: 'Сформированы первичные требования',
  DEEP_DONE: 'Сформирован БФТ-документ',
  REVIEW_DONE: 'Ревью завершено, документ ожидает публикации',
  CANCELED: 'Проработка отменена',
  PUBLISHED: 'Изменения отгружены в JIRA и Confluence',
}

export interface FunnelCard extends Card {
  stageSince?: string
  source: BoardKind
  status: FunnelStage
  /** Подтверждённый документами этап. */
  documentStage: FunnelStage
}

export interface FunnelMark { stage: FunnelStage; at: string; reason?: string }

export function isManualStage(value: unknown): value is FunnelStage {
  return FUNNEL_STAGES.some((s) => s === value)
}

export function stageComment(stage: FunnelStage, reason?: string): string {
  const note = stage === 'CANCELED' && reason?.trim() ? `<p>Причина отмены: ${escapeHtml(reason.trim())}</p>` : ''
  return `<p>Этап проработки БФТ: ${stage}</p>${note}`
}

export function lastStageMark(comments: readonly { comment: string; created: string }[]): FunnelMark | undefined {
  let last: FunnelMark | undefined
  for (const c of comments) {
    const match = /^<p>Этап проработки БФТ: ([A-Z_]+)<\/p>(?:<p>Причина отмены: ([\s\S]*?)<\/p>)?$/.exec(c.comment)
    const stage = match?.[1]
    if (isManualStage(stage) && (!last || Date.parse(c.created) >= Date.parse(last.at))) {
      const reason = stage === 'CANCELED' && match?.[2] ? plainText(match[2].replace(/&#34;/g, '"')) : undefined
      last = { stage, at: c.created, ...(reason ? { reason } : {}) }
    }
  }
  return last
}

export function isCanceled(card: Pick<Card, 'funnelMark' | 'status'>): boolean {
  if (card.funnelMark) return card.funnelMark.stage === 'CANCELED'
  return card.status === 'Отменено' || card.status === 'Отменен'
}

function documentStage(item?: PortalItem): FunnelStage {
  const docs = item?.docs
  const versionAt = docs?.deep.stage === 'ready' && docs.deep.at ? Date.parse(docs.deep.at) : 0
  if (docs?.jira?.shippedAt && docs.confluence?.publishedAt
    && Math.min(Date.parse(docs.jira.shippedAt), Date.parse(docs.confluence.publishedAt)) >= versionAt) return 'PUBLISHED'
  const deep = docs ? docs.deep.stage === 'ready' || docs.deep.downloads.length > 0 || docs.bft.state === 'ready'
    : item?.artifacts.some((a) => a.kind === 'deep' && a.downloads?.length)
  if (deep) {
    if (docs?.reviewedAt) return 'REVIEW_DONE'
    return 'DEEP_DONE'
  }
  const fast = docs ? docs.fast.tone === 'ok' || docs.fast.tone === 'wait' : item?.artifacts.some((a) => a.kind === 'fast')
  return fast ? 'REQUEST_DONE' : 'BACKLOG'
}

/** Статусы задач, созданных в трекере до общей воронки. Квартальное планирование не подтверждает публикацию. */
function legacyStage(statuses: readonly (string | undefined)[]): FunnelStage {
  if (statuses.includes('Утвержден заказчиком')) return 'REVIEW_DONE'
  if (statuses.includes('Ожидает согласования')) return 'DEEP_DONE'
  if (statuses.includes('Первичный БФТ')) return 'REQUEST_DONE'
  return 'BACKLOG'
}

export function moveChoices(_card: FunnelCard): readonly FunnelStage[] {
  return FUNNEL_STAGES
}

/** Одна карточка на запрос. Связанные проработки доступны из карточки, самостоятельные — прямо на доске. */
export function buildFunnel(data: Pick<Overview, 'requests' | 'bft'>, portal: ReadonlyMap<number, PortalItem>) {
  const columns = FUNNEL_STAGES.map((title, bucketId) => ({ title, bucketId, cards: [] as FunnelCard[] }))
  const byId = new Map<number, FunnelCard>()
  const linked = new Map<number, number>()
  const requests = data.requests.columns.flatMap((c) => c.cards)
  const tasks = data.bft.columns.flatMap((c) => c.cards)
  const childStatuses = new Map<number, (string | undefined)[]>()
  for (const r of requests) {
    childStatuses.set(r.id, r.links.map((l) => l.status))
    for (const l of r.links) if (!linked.has(l.id)) linked.set(l.id, r.id)
  }
  for (const task of tasks) {
    const firstParent = task.links.find((l) => childStatuses.has(l.id))
    if (firstParent) linked.set(task.id, firstParent.id)
    for (const parent of task.links) childStatuses.get(parent.id)?.push(task.status)
  }
  function add(card: Card, source: BoardKind, legacy: FunnelStage) {
    const item = portal.get(card.id)
    const confirmed = documentStage(item)
    const mark = card.funnelMark
    const docs = item?.docs
    const confirmedAt = confirmed === 'PUBLISHED'
      ? Math.max(Date.parse(docs?.jira?.shippedAt ?? ''), Date.parse(docs?.confluence?.publishedAt ?? ''))
      : Date.parse((confirmed === 'REVIEW_DONE' ? docs?.reviewedAt : confirmed === 'DEEP_DONE' ? docs?.deep.at : docs?.fast.at) ?? '')
    const automatic = FUNNEL_STAGES.indexOf(confirmed) >= FUNNEL_STAGES.indexOf(legacy) ? confirmed : legacy
    let status = automatic
    if (isCanceled(card)) status = 'CANCELED'
    else if (mark && !(confirmedAt > Date.parse(mark.at))) status = mark.stage
    let stageSince = card.funnelMark?.stage === status ? card.funnelMark.at : undefined
    if (!stageSince) {
      const docs = item?.docs
      if (status === 'BACKLOG') stageSince = card.created
      if (status === 'DEEP_DONE' && docs?.deep.stage === 'ready') stageSince = docs.deep.at
      if (status === 'REVIEW_DONE') stageSince = docs?.reviewedAt
      if (status === 'PUBLISHED' && docs?.jira?.shippedAt && docs.confluence?.publishedAt) {
        stageSince = new Date(Math.max(Date.parse(docs.jira.shippedAt), Date.parse(docs.confluence.publishedAt))).toISOString()
      }
    }
    const row: FunnelCard = { ...card, source, status, documentStage: confirmed, stageSince,
      ...(stageSince ? { since: stageSince, sinceExact: true } : {}) }
    byId.set(row.id, row)
    columns[FUNNEL_STAGES.indexOf(status)]!.cards.push(row)
  }
  for (const card of requests) add(card, 'requests', legacyStage(childStatuses.get(card.id) ?? []))
  for (const card of tasks) {
    if (!linked.has(card.id) && !byId.has(card.id)) add(card, 'bft', legacyStage([card.status]))
  }
  for (const column of columns) column.cards.sort((a, b) => Date.parse(a.stageSince ?? a.created) - Date.parse(b.stageSince ?? b.created))
  const total = byId.size
  for (const [child, parent] of linked) {
    const row = byId.get(parent)
    if (row && !byId.has(child)) byId.set(child, row)
  }
  return { columns, byId, total }
}

export type Funnel = ReturnType<typeof buildFunnel>
