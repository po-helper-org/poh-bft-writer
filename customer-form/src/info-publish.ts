/**
 * «Информация» → «Опубликовать в JIRA»: эпик заводит тот же workflow JiraShip («Отгрузить в
 * прод», ADR-0031), а здесь — то, что нужно «Информации» сверх него:
 *  - эпик заведённой заявки → «Ссылка на JIRA» (`jira-link.json`), чтобы карточка «Обращение»
 *    показывала его ключом;
 *  - однократность: если ссылка уже стоит или прошлая попытка эпик уже создала, второй эпик
 *    не заводится — ссылка на существующий.
 * Чистые функции и чтение/запись файлов папки заявки; маршруты — jira-ship-routes.ts.
 */
import { readShipState, type JiraShipState } from './jira-ship.js'
import { readJiraLink, writeJiraLink, type JiraLink } from './request-links.js'

const KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/

/** Ключ эпика: из состояния заявки, иначе из переменных хода (попытка упала после эпика). */
export function epicKeyOf(state: Pick<JiraShipState, 'epicKey' | 'links'>, progress?: unknown): string | undefined {
  const fromLinks = state.links?.find((l) => l.label === 'Эпик')?.key
  const fromRun = (progress as { vars?: Record<string, unknown> } | null | undefined)?.vars?.epicKey
  const key = state.epicKey ?? fromLinks ?? (typeof fromRun === 'string' ? fromRun : undefined)
  return key && KEY.test(key) ? key : undefined
}

/** Ссылка на эпик: адрес из хода (jiraBrowse в настройках JIRA), иначе jiraBrowse из настроек JIRA; нет обоих — пустой. */
export function epicLink(key: string, links: JiraShipState['links'], base: string | undefined, at: string, by?: string): JiraLink {
  const known = links?.find((l) => l.key === key && /^https?:\/\//.test(l.url))?.url
  const url = known ?? (base ? `${base.replace(/\/+$/, '')}/browse/${key}` : '')
  return { url, key, setAt: at, ...(by ? { by } : {}) }
}

/** Записать фактический результат отгрузки и проверить доступную порталу ссылку. */
export async function linkShippedEpic(dir: string, key: string, links: JiraShipState['links'], base: string | undefined, by?: string): Promise<JiraLink> {
  const current = await readJiraLink(dir)

  const link = epicLink(key, links, base, new Date().toISOString(), by)
  if (!link.url && current?.key === key) link.url = current.url
  if (!link.url) throw new Error('JIRA не вернула адрес эпика. Укажите базовый адрес JIRA и повторите сверку.')
  if (current?.key !== key || current.url !== link.url) await writeJiraLink(dir, link)
  const saved = await readJiraLink(dir)
  if (saved?.url !== link.url || saved.key !== key) throw new Error('Ссылка на эпик JIRA не сохранилась в заявке.')
  return saved
}

/** «Ссылка на JIRA» для «Информации»: поставленная PO, иначе эпик «Отгрузить в прод». */
export async function infoJiraLink(dir: string, base: string | undefined): Promise<JiraLink | null> {
  const linked = await readJiraLink(dir)
  if (linked) return linked
  const state = await readShipState(dir)
  const key = state.shippedAt ? epicKeyOf(state) : undefined
  return key ? epicLink(key, state.links, base, state.shippedAt ?? '') : null
}
