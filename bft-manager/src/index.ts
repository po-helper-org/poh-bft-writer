/**
 * bft-manager · узловая половина (ADR-0009): «Управление БФТ» для PO.
 *
 * Два маршрута на общем канале `/api` (тот же приём, что у customer-form):
 *  - bft-manager.overview — обе воронки, люди, адрес трекера;
 *  - bft-manager.move — смена статуса (и ответственного) задачи;
 *  - bft-manager.intake — «В мою команду» из «Классификации»: проработка БФТ на старте воронки;
 *  - bft-manager.role — роль заявки: PO, техлид исполнения, аналитик БФТ (ADR-0032);
 *  - bft-manager.attachment (GET) — файл задачи трекера для скачивания со страницы.
 * Источник и приёмник данных — только REST Vikunja.
 */
import { buildFunnel, moveChoices } from './funnel.js'
import { BadRequest, BftBoards } from './boards.js'
import { portalItemsOf, plainText, ROLES, type BoardKind, type IntakeRequest, type MoveRequest, type RoleRequest } from './model.js'
import { Tracker, trackerCfgFromEnv } from './tracker.js'

export const name = 'bft-manager'

interface HarnessContext {
  provide(name: string, value: unknown): () => void
  get(name: string): unknown
  effect(fn: () => (() => void) | void, label?: string): void
  inject(names: string[], apply: (scoped: HarnessContext) => void): void
}

interface ConnectionLike {
  fetch?: { register: (route: { path: string; methods: string[]; requestBody: 'buffered'; fetch(request: Request): Promise<Response> }) => () => void }
}

type Handler = (payload: Record<string, unknown>) => Promise<unknown>

function fail(code: string, message: string) {
  return { ok: false, error: { code, message, details: {} } }
}

/** RPC-конверт харнесса: {rpcId, payload} → {type: server-response, rpcId, result}. */
function rpcRoute(path: string, handler: Handler) {
  return {
    path,
    methods: ['POST'],
    requestBody: 'buffered' as const,
    fetch: async (request: Request) => {
      let rpcId = 'r'
      let result: unknown
      try {
        const body = (await request.json().catch(() => ({}))) as { rpcId?: string; payload?: Record<string, unknown> }
        rpcId = body.rpcId ?? rpcId
        result = { ok: true, value: await handler(body.payload ?? {}) }
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        if (!(e instanceof BadRequest)) console.error(`[bft-manager] ${path}:`, e)
        result = fail(e instanceof BadRequest ? 'bad-request' : 'tracker', message)
      }
      return Response.json({ type: 'server-response', rpcId, result })
    },
  }
}

function moveRequest(payload: Record<string, unknown>): MoveRequest {
  const { kind, taskId, status, assigneeId, attachTo } = payload
  if (kind !== 'requests' && kind !== 'bft') throw new BadRequest('kind: requests | bft')
  if (typeof taskId !== 'number' || typeof status !== 'string') throw new BadRequest('нужны taskId и status')
  return {
    kind,
    taskId,
    status,
    assigneeId: typeof assigneeId === 'number' ? assigneeId : undefined,
    attachTo: typeof attachTo === 'number' || attachTo === 'new' ? attachTo : undefined,
  }
}

function intakeRequest(payload: Record<string, unknown>): IntakeRequest {
  const { taskId, note } = payload
  if (typeof taskId !== 'number' || !Number.isInteger(taskId) || taskId <= 0) throw new BadRequest('нужен taskId')
  return { taskId, ...(typeof note === 'string' && note.trim() ? { note } : {}) }
}

function roleRequest(payload: Record<string, unknown>): RoleRequest {
  const { kind, taskId, role, personId } = payload
  if (kind !== 'requests' && kind !== 'bft') throw new BadRequest('kind: requests | bft')
  if (typeof taskId !== 'number') throw new BadRequest('нужен taskId')
  const spec = ROLES.find((r) => r.key === role)
  if (!spec) throw new BadRequest(`role: ${ROLES.map((r) => r.key).join(' | ')}`)
  if (personId !== null && typeof personId !== 'number') throw new BadRequest('personId: номер человека или null')
  return { kind, taskId, role: spec.key, personId }
}

/** Имя файла для Content-Disposition: ASCII-запасное и UTF-8 (RFC 6266). */
function disposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function attachmentRoute(boards: BftBoards) {
  return {
    path: '/api/bft-manager.attachment',
    methods: ['GET'],
    requestBody: 'buffered' as const,
    fetch: async (request: Request) => {
      const params = new URL(request.url).searchParams
      const taskId = Number(params.get('task'))
      const id = Number(params.get('id'))
      if (!Number.isInteger(taskId) || !Number.isInteger(id) || taskId <= 0 || id <= 0) return new Response('нужны task и id', { status: 400 })
      try {
        const file = await boards.attachment(taskId, id)
        return new Response(file.body.body, {
          headers: {
            'content-type': file.body.headers.get('content-type') ?? 'application/octet-stream',
            'content-disposition': disposition(file.name),
            'cache-control': 'no-store',
          },
        })
      } catch (e) {
        if (!(e instanceof BadRequest)) console.error('[bft-manager] attachment:', e)
        return new Response(e instanceof BadRequest ? e.message : 'файл не получен из трекера', { status: e instanceof BadRequest ? 404 : 502 })
      }
    },
  }
}

export function apply(ctx: HarnessContext): void {
  const boards = new BftBoards(new Tracker(trackerCfgFromEnv(process.env)))
  ctx.effect(() => ctx.provide('bftAssistantBoard', {
    async cards(portalCards: unknown[]) {
      const overview = await boards.overview()
      const funnel = buildFunnel(overview, portalItemsOf({ items: portalCards }))
      return [overview.requests, overview.bft].flatMap(board => board.columns.flatMap(column => column.cards.map(card => {
        const row = funnel.byId.get(card.id)
        return { ...card, description: plainText(card.description), kind: board.kind, statuses: board.columns.map(c => c.title),
          stage: row?.status, stageTaskId: row?.id, choices: row ? moveChoices(row).filter(s => s !== 'PUBLISHED') : [] }
      })))
    },
    transferRequirements: (from: number, to: number) => boards.transferRequirements(from,to),
    moveStatus: (kind: 'requests' | 'bft', taskId: number, status: string) => boards.move({ kind, taskId, status }),
    deleteCard: (kind: BoardKind, id: number) => boards.deleteCard(kind, id),
    setStage: (id: number, stage: string, reason?: string) => boards.setFunnelStage(id, stage, reason),
  }), 'bft-manager: доска для помощника')
  ctx.inject(['connection'], (scoped) => {
    const register = (scoped.get('connection') as ConnectionLike).fetch?.register
    if (typeof register !== 'function') return
    scoped.effect(() => register(rpcRoute('/api/bft-manager.requirementCards', () => boards.requirementCards())), 'bft-manager: карточки для списка требований')
    scoped.effect(() => register(rpcRoute('/api/bft-manager.overview', () => boards.overview())), 'bft-manager: /api/bft-manager.overview')
    scoped.effect(() => register(rpcRoute('/api/bft-manager.stage', async ({ taskId, stage, reason }) => {
      if (typeof taskId !== 'number' || !Number.isSafeInteger(taskId) || taskId <= 0) throw new BadRequest('Нужен номер задачи')
      await boards.setFunnelStage(taskId, stage, reason)
      return { taskId, stage }
    })), 'bft-manager: /api/bft-manager.stage')
    scoped.effect(() => register(rpcRoute('/api/bft-manager.move', (payload) => boards.move(moveRequest(payload)))), 'bft-manager: /api/bft-manager.move')
    scoped.effect(() => register(rpcRoute('/api/bft-manager.intake', (payload) => boards.intake(intakeRequest(payload)))), 'bft-manager: /api/bft-manager.intake')
    scoped.effect(() => register(rpcRoute('/api/bft-manager.role', (payload) => boards.setRole(roleRequest(payload)))), 'bft-manager: /api/bft-manager.role')
    scoped.effect(() => register(attachmentRoute(boards)), 'bft-manager: /api/bft-manager.attachment')
  })
}
