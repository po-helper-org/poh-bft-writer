import { funnelLane, routeHash, type FunnelView, type InitiativeView, type Overview, type PortalItem } from './model.js'

export const requirementStages = ['NEW', 'TO_WORK', 'REQUEST_DONE', 'FAST_DONE', 'DEEP_DONE', 'REVIEW_DONE', 'PUBLISHED'] as const
type Stage = typeof requirementStages[number]
interface Row { key: string; title: string; href?: string; initiative?: InitiativeView; taskId?: number; needsIntake?: boolean }

function documentStage(item?: PortalItem): Stage | undefined {
  const docs = item?.docs
  if (docs?.jira?.shippedAt && docs.confluence?.url) return 'PUBLISHED'
  if (item?.reviewed) return 'REVIEW_DONE'
  if (docs?.deep.downloads.length || item?.artifacts.some(a => a.kind === 'deep' && a.downloads?.length)) return 'DEEP_DONE'
  if (docs?.fast.tone === 'ok') return 'FAST_DONE'
  if (docs?.fast.tone === 'wait' || item?.artifacts.some(a => a.kind === 'fast')) return 'REQUEST_DONE'
}

export function requirementGroups(funnel: FunnelView, boards: Overview, items: ReadonlyMap<number, PortalItem>) {
  const groups = new Map<Stage, Row[]>(requirementStages.map(stage => [stage, []]))
  const requests = boards.requests.columns.flatMap(c => c.cards)
  const bfts = boards.bft.columns.flatMap(c => c.cards)
  const requestIds = new Set(requests.map(c => c.id))
  const byRequest = new Map(requests.map(c => [c.id, c]))
  const included = new Set<number>()
  const hidden = new Set(funnel.items.filter(i => funnelLane(i) === 'not_mine').map(i => i.manual?.taskId ?? i.queued?.taskId))
  for (const initiative of funnel.items) {
    const lane = funnelLane(initiative)
    const taskId = initiative.queued?.taskId ?? initiative.manual?.taskId
    if (lane === 'not_mine' || (taskId && (included.has(taskId) || hidden.has(taskId)))) continue
    if (taskId) included.add(taskId)
    const stage = documentStage(taskId ? items.get(taskId) : undefined) ?? (lane === 'team' ? 'TO_WORK' : 'NEW')
    groups.get(stage)!.push({ key: initiative.key, title: initiative.title, initiative, taskId,
      needsIntake: lane === 'team' && !!taskId && !byRequest.get(taskId)?.links.length,
      href: taskId ? routeHash({ tab: 'requests', taskId }) : undefined })
  }
  for (const card of bfts) {
    const parent = card.links.find(l => requestIds.has(l.id))
    if (card.status === 'Отменен' || (parent && (included.has(parent.id) || hidden.has(parent.id)))) continue
    if (parent) included.add(parent.id)
    const stage = documentStage(items.get(parent?.id ?? card.id)) ?? (card.status === 'Первичный БФТ' ? 'REQUEST_DONE' : 'TO_WORK')
    groups.get(stage)!.push({ key: 'bft-' + card.id, title: parent?.title ?? card.title, taskId: card.id, href: routeHash({ tab: 'board', taskId: card.id }) })
  }
  for (const card of requests) {
    const stage = documentStage(items.get(card.id))
    if (stage && !included.has(card.id) && !hidden.has(card.id)) groups.get(stage)!.push({ key: 'request-' + card.id, title: card.title, taskId: card.id, href: routeHash({ tab: 'requests', taskId: card.id }) })
  }
  return groups
}
