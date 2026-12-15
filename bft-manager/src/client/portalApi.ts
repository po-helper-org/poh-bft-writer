/**
 * Маршруты портала customer-form, которыми пользуется «Управление БФТ» — в одном месте
 * (ревизия 4 декабря: было четыре самописные fetch-обёртки по компонентам).
 *
 *  - bftList — заявки портала: taskId → сессия, стадия документа, артефакты (ADR-0020);
 *  - sessionInfo — сведения заявки, те же, что во вкладке «Информация» чата;
 *  - requestDocs — связанные документы заявки (общий контракт customer-form/src/request-docs.ts):
 *    детальная страница опрашивает их, пока открыта; тот же объект — в sessionInfo.docs и bftList[].docs;
 *  - lifecycle — хроника цикла заявки (история детальной страницы).
 *
 * Разбор ответов — в model.ts (portalItemsOf, sessionInfoOf, requestDocsOf).
 * Портал не ответил — undefined: страница работает на данных трекера.
 */
import { portalItemsOf, portalRelative, REQUEST_DOCS_PATH, requestDocsOf, sessionInfoOf, type PortalItem, type RequestDocs, type SessionInfoLite, type TimelineEntry } from '../model.js'

const portalUrl = (path: string) => new URL(portalRelative(path), document.baseURI)

async function getJson<T>(path: string): Promise<T | undefined> {
  try {
    const res = await fetch(portalUrl(path), { cache: 'no-store' })
    if (!res.ok) return undefined
    const body = await res.json() as { ok?: boolean } & T
    return body.ok === false ? undefined : body
  } catch { return undefined }
}

export async function portalAdmin(): Promise<boolean> {
  return (await getJson<{ admin: boolean }>('api/customer-form.adminStatus'))?.admin === true
}

/** RPC портала (как у оболочки dsh): POST { rpcId, payload } → { result: { ok, value } }. */
async function rpc(endpoint: string, payload: unknown): Promise<unknown> {
  try {
    const res = await fetch(portalUrl(`api/${endpoint}`), {
      method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rpcId: 'bm', payload }),
    })
    if (!res.ok) return undefined
    const body = await res.json() as { result?: { ok?: boolean; value?: unknown } }
    return body.result?.ok ? body.result.value : undefined
  } catch { return undefined }
}

export async function releaseBriefQuestion(sessionId: string): Promise<void> {
  await rpc('customer-form.fastAskRelease', { sessionId })
}

export async function loadPortalItems(): Promise<Map<number, PortalItem> | undefined> {
  const list = await getJson<{ items?: unknown }>('api/customer-form.bftList?view=board')
  return Array.isArray(list?.items) ? portalItemsOf(list) : undefined
}

/** Сведения заявки — источник вкладки «Информация» (в т.ч. связанные документы, поле docs). */
export async function loadRequestInfo(sessionId: string): Promise<SessionInfoLite | undefined> {
  const value = await rpc('customer-form.sessionInfo', { sessionId })
  return value === undefined ? undefined : sessionInfoOf(value)
}

/** Связанные документы заявки — портал отдаёт без кэша; не та форма (старый портал) — undefined. */
export async function loadRequestDocs(sessionId: string): Promise<RequestDocs | undefined> {
  const body = await getJson<{ docs?: unknown }>(`${REQUEST_DOCS_PATH}?session=${encodeURIComponent(sessionId)}`)
  return requestDocsOf(body?.docs)
}

export async function loadTimeline(sessionId: string): Promise<TimelineEntry[] | undefined> {
  const cycle = await getJson<{ timeline?: TimelineEntry[] }>(`api/customer-form.lifecycle?session=${encodeURIComponent(sessionId)}`)
  return Array.isArray(cycle?.timeline) ? cycle.timeline : undefined
}

export interface BuildStatus {
  stage: 'none' | 'building' | 'ready' | 'failed'
  startedAt: string | null
  error?: string
  progress?: { steps: string[]; output: string; model: string }
}

export async function loadDeepStatus(sessionId: string): Promise<BuildStatus | undefined> {
  const body = await getJson<BuildStatus>(`api/customer-form.bftDeepStatus?session=${encodeURIComponent(sessionId)}`)
  if (!body || !['none', 'building', 'ready', 'failed'].includes(body.stage)) return undefined
  return body
}

/**
 * «Написать БФТ»: запуск сборки полного БФТ моделью портала (тот же маршрут, что «Собрать заново»).
 * Портал отказал — текст его ошибки (первичные требования не согласованы, модель недоступна).
 */
export async function startDeep(sessionId: string): Promise<{ ok: true; startedAt: string | null } | { ok: false; message: string }> {
  try {
    const res = await fetch(portalUrl('api/customer-form.bftDeepRetry'), {
      method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }),
    })
    const body = await res.json().catch(() => ({})) as { ok?: unknown; startedAt?: unknown; error?: unknown }
    if (res.ok && body.ok === true) return { ok: true, startedAt: typeof body.startedAt === 'string' ? body.startedAt : null }
    if (res.ok) return { ok: false, message: 'портал не подтвердил запуск сборки' }
    return { ok: false, message: typeof body.error === 'string' ? body.error : `портал ответил ${res.status}` }
  } catch { return { ok: false, message: 'портал недоступен' } }
}

/** Перейти по адресу портала (чат заявки, страница доступа) в том же окне. */
export function goPortal(href: string): void {
  location.assign(portalUrl(href).toString())
}

export function portalHref(path: string): string {
  return portalUrl(path).toString()
}
