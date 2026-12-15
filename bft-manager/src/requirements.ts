import { isCanceled } from './funnel.js'
import { funnelLane, routeHash, type FunnelView, type InitiativeView, type Card } from './model.js'

export const requirementStages = ['NEW', 'TO_WORK', 'REQUEST_DONE', 'FAST_DONE', 'DEEP_DONE', 'REVIEW_DONE', 'PUBLISHED', 'CANCELED'] as const
export type Stage = typeof requirementStages[number]
export interface RequirementStage {
  stage: Stage
  publication?: { documentUrl: string; epicUrl?: string }
}
interface Row { publication?: RequirementStage['publication']; searchText?: string; key: string; title: string; href?: string; initiative?: InitiativeView; taskId?: number; needsIntake?: boolean }

/** Число (также с # или №) обозначает точный номер заявки. */
export function filterRequirementGroups(groups: Map<Stage, Row[]>, query: string) {
  const term = query.replace(/\*\*/g, '').trim().toLocaleLowerCase('ru')
  if (!term) return [...groups]
  const number = /^[#№]?\s*([0-9]+)$/.exec(term)
  const taskId = number ? Number(number[1]) : undefined
  const words = term.split(/\s+/)
  return [...groups].map(([stage, rows]) => {
    const matches = rows.filter(row => {
      if (taskId !== undefined) return row.taskId === taskId
      const text = `${row.title} ${stage} ${row.searchText ?? ''}`.toLocaleLowerCase('ru')
      return words.every(word => text.includes(word))
    })
    return [stage, matches] as const
  }).filter(([, rows]) => rows.length > 0)
}

type RequirementCard = Pick<Card, 'id' | 'title' | 'status' | 'links' | 'description' | 'funnelMark'>
export interface RequirementCards { requests: RequirementCard[]; bft: RequirementCard[] }

export function requirementGroups(funnel: FunnelView, { requests, bft: bfts }: RequirementCards, stages: ReadonlyMap<number, RequirementStage>) {
  const groups = new Map<Stage, Row[]>(requirementStages.map(stage => [stage, []]))
  const requestIds = new Set(requests.map(c => c.id))
  const byRequest = new Map(requests.map(c => [c.id, c]))
  const included = new Set<number>()
  const hidden = new Set(funnel.items.filter(i => funnelLane(i) === 'not_mine').map(i => i.manual?.taskId ?? i.queued?.taskId))
  for (const initiative of funnel.items) {
    const lane = funnelLane(initiative)
    const taskId = initiative.queued?.taskId ?? initiative.manual?.taskId
    if (lane === 'not_mine' || (taskId && (included.has(taskId) || hidden.has(taskId)))) continue
    if (taskId) included.add(taskId)
    const doc = taskId ? stages.get(taskId) : undefined
    const request = taskId ? byRequest.get(taskId) : undefined
    const stage = request && isCanceled(request) ? 'CANCELED' : doc?.stage ?? (lane === 'team' ? 'TO_WORK' : 'NEW')
    const searchText = [initiative.ref, initiative.text, ...Object.values(initiative.fields ?? {}), request?.title, request?.description].join(' ')
    groups.get(stage)!.push({ publication: doc?.publication, searchText, key: initiative.key, title: initiative.title, initiative, taskId,
      needsIntake: stage !== 'CANCELED' && lane === 'team' && !!taskId && !byRequest.get(taskId)?.links.length,
      href: taskId ? routeHash({ tab: 'requests', taskId }) : undefined })
  }
  for (const card of bfts) {
    const parent = card.links.find(l => requestIds.has(l.id))
    if (parent && (included.has(parent.id) || hidden.has(parent.id) || card.status === 'Отменен')) continue
    if (parent) included.add(parent.id)
    const doc = stages.get(parent?.id ?? card.id)
    const stage = isCanceled((parent && byRequest.get(parent.id)) || card) ? 'CANCELED' : doc?.stage ?? (card.status === 'Первичный БФТ' ? 'REQUEST_DONE' : 'TO_WORK')
    const searchText = [card.title, card.description, parent && byRequest.get(parent.id)?.description].join(' ')
    groups.get(stage)!.push({ publication: doc?.publication, searchText, key: 'bft-' + card.id, title: parent?.title ?? card.title, taskId: card.id, href: routeHash({ tab: 'board', taskId: card.id }) })
  }
  for (const card of requests) {
    const doc = stages.get(card.id)
    const stage = isCanceled(card) ? 'CANCELED' : doc?.stage
    if (stage && !included.has(card.id) && !hidden.has(card.id)) groups.get(stage)!.push({ publication: doc?.publication, searchText: card.description, key: 'request-' + card.id, title: card.title, taskId: card.id, href: routeHash({ tab: 'requests', taskId: card.id }) })
  }
  return groups
}
