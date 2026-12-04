/**
 * «Информация» → «Опубликовать в Confluence» и «Опубликовать в JIRA»: решения без DOM и React,
 * чтобы их проверяли тесты (клиент — src/client/info-publish.tsx).
 *
 *  - Confluence: кнопка открывает документ полного БФТ в панели с окном «Отгрузить в прод»
 *    (`#confluence`, confluence-publish-page.ts) — то же окно и та же отправка через
 *    Temporal-воркер, что по кнопке на странице документа. Своего окна здесь нет.
 *  - JIRA: `POST customer-form.jiraShip {once:true}` — тот же маршрут и workflow JiraShip, что
 *    «Отгрузить в прод → JIRA» (ADR-0031); `once` не даёт завести второй эпик.
 *  - Публикуют PO и администратор (`manage`); заказчик видит только ссылки.
 */

export const JIRA_SHIP_PATH = '/api/customer-form.jiraShip'

/** Что «Информации» нужно знать о заявке (подмножество SessionInfo). */
export interface PublishInfo {
  manage?: boolean
  bftDeep?: { stage: 'building' | 'ready' | 'failed' } | null
  confluence?: { url: string } | null
  jira?: { key: string } | null
}

export type ButtonState = { show: false } | { show: true; enabled: boolean; hint?: string }

export const CONFLUENCE_HINT = 'Отправить можно, когда соберётся полный БФТ.'
export const JIRA_HINT = 'Эпик ссылается на страницу БФТ — сначала опубликуйте в Confluence.'

/** Кнопки «Опубликовать в …»: нет полного БФТ / есть БФТ / уже опубликовано. */
export function publishButtons(info: PublishInfo | undefined): { confluence: ButtonState; jira: ButtonState } {
  if (!info?.manage) return { confluence: { show: false }, jira: { show: false } }
  const ready = info.bftDeep?.stage === 'ready'
  const confluence: ButtonState = info.confluence ? { show: false } : ready ? { show: true, enabled: true } : { show: true, enabled: false, hint: CONFLUENCE_HINT }
  const jira: ButtonState = info.jira ? { show: false } : info.confluence ? { show: true, enabled: true } : { show: true, enabled: false, hint: JIRA_HINT }
  return { confluence, jira }
}

/** Тело запроса «Опубликовать в JIRA»: проект — если PO выбрал, иначе сервер берёт прошлый или единственный. */
export function jiraPublishBody(session: string, project?: string): { session: string; once: true; project?: string } {
  return { session, once: true, ...(project ? { project } : {}) }
}

/** Ответ GET customer-form.jiraShip (то, что читает «Информация»). */
export interface JiraShipView {
  admin?: boolean
  settingsUrl?: string
  connected?: boolean
  missing?: string[]
  projects?: Array<{ id?: string; key: string; name: string }>
  project?: { key: string; id?: string } | null
  shipped?: { links: Array<{ key: string; url: string; label: string }> } | null
  progress?: {
    status: 'running' | 'done' | 'failed' | 'unknown'
    steps?: Array<{ key: string; label: string; status: string; detail?: string }>
    error?: string
    links?: Array<{ key: string; url: string; label: string }>
  } | null
}

export type JiraStage =
  | { kind: 'setup'; missing: string[]; href?: string }
  | { kind: 'pick'; projects: Array<{ id?: string; key: string; name: string }> }
  | { kind: 'ready'; project?: string }
  | { kind: 'running' }
  | { kind: 'failed'; error: string }

/**
 * Что показать после «Опубликовать в JIRA» по ответу GET. Не настроено — список и ссылка в
 * настройки (нет токена — «Ключи и доступы», иначе раздел «JIRA»); проектов несколько и прошлого
 * нет — выбор; идёт заведение — ход; иначе можно заводить.
 */
export function jiraStage(view: JiraShipView): JiraStage {
  const st = view.progress?.status
  if (st === 'running') return { kind: 'running' }
  const missing = view.missing ?? []
  if (missing.length) return { kind: 'setup', missing, ...(view.admin && view.settingsUrl ? { href: jiraSettingsHref(view) } : {}) }
  const projects = view.projects ?? []
  // Проект различаем по id (две команды в одном проекте JIRA), без id — по ключу.
  const pid = (p: { id?: string; key: string }): string => p.id || p.key
  const last = view.project ? pid(view.project) : ''
  if (last && projects.some((p) => pid(p) === last)) return { kind: 'ready', project: last }
  if (projects.length === 1) return { kind: 'ready', project: pid(projects[0]!) }
  return { kind: 'pick', projects }
}

/** Ссылка в настройки: без подключения — «Ключи и доступы», иначе «Настройки → JIRA». */
export function jiraSettingsHref(view: Pick<JiraShipView, 'settingsUrl' | 'connected'>): string {
  const url = view.settingsUrl ?? 'customer-form.admin?to=settings&section=jira'
  return view.connected === false ? url.replace(/section=[a-z]+/, 'section=keys') : url
}

/** Ошибка портала по ответу: не-JSON (502 при выкладке, страница входа) — понятным текстом. */
export function portalError(status: number, redirected: boolean, json: boolean, message?: string): string {
  if (json && message) return message
  if (status === 401 || status === 403 || redirected || (status >= 200 && status < 400)) return 'Сессия истекла — обновите страницу и войдите снова.'
  if (status === 502 || status === 503 || status === 504) return `Портал перезапускается или временно недоступен (HTTP ${status}). Повторите через минуту.`
  return `Портал ответил ошибкой (HTTP ${status}). Обновите страницу и повторите.`
}
