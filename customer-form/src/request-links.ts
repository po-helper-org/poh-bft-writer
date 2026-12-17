/**
 * Ссылки заявки для вкладки «Информация»: Confluence, Jira, карточка на доске «Управление БФТ».
 *
 * - Confluence — то, что записала отправка (`confluence-publish.json`, ADR-0028) или агент
 *   через MCP `bft_record_publication` (`confluence.json`): адрес, название, когда опубликовано.
 * - Jira — ссылку на задачу или эпик ставит PO (администратор портала) прямо в карточке:
 *   `jira-link.json` в папке заявки. Базовый адрес Jira — переменная `jiraBrowse`
 *   («Настройки → Интеграции → Публикация в JIRA»); в коде домена нет. Задан — ссылка должна
 *   вести на него, и можно ввести просто ключ `KEY-123`.
 * - Доска — адрес детальной страницы заявки в bft-manager (`#bft/requests/<номер>`, parseRoute).
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// ── Confluence ───────────────────────────────────────────────────────────

export interface ConfluenceLink { url: string; title: string | null; publishedAt: string | null }

/** Опубликованная страница заявки; не публиковали — null. */
export async function readConfluenceLink(dir: string): Promise<ConfluenceLink | null> {
  const json = async (name: string) => JSON.parse(await readFile(join(dir, name), 'utf8')) as Record<string, unknown>
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const http = (v: unknown) => { const s = str(v); return s && /^https?:\/\//i.test(s) ? s : null }
  const state = await json('confluence-publish.json').catch(() => ({} as Record<string, unknown>))
  const stateUrl = http(state.url)
  if (stateUrl && str(state.publishedAt)) return { url: stateUrl, title: str(state.title), publishedAt: str(state.publishedAt) }
  // Запись агента (MCP) или прикрепление существующей страницы — название, если записали.
  const record = await json('confluence.json').catch(() => ({} as Record<string, unknown>))
  const recordUrl = http(record.url)
  if (recordUrl) return { url: recordUrl, title: str(record.title), publishedAt: str(record.at) }
  return null
}

// ── Jira ─────────────────────────────────────────────────────────────────

export interface JiraLink { url: string; key: string; setAt: string; by?: string }

const KEY = /^[A-Z][A-Z0-9_]{0,19}-\d{1,9}$/

/** Базовый адрес Jira из переменной `jiraBrowse` настроек JIRA: http(s), без хвостовых «/»; нет — undefined. */
export function jiraBase(vars: { jiraBrowse?: string } | undefined): string | undefined {
  const base = (vars?.jiraBrowse ?? '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[^\s/]+/i.test(base) ? base : undefined
}

/**
 * Разобрать ввод PO: адрес задачи Jira `…/browse/KEY-123` или (при заданном базовом адресе)
 * просто ключ. Ошибка — текстом для человека.
 */
export function parseJiraLink(input: string, base?: string): { url: string; key: string } | { error: string } {
  const text = input.trim()
  if (!text) return { error: 'Вставьте ссылку на задачу Jira.' }
  const bare = text.toUpperCase()
  if (KEY.test(bare)) {
    if (!base) return { error: 'Адрес Jira не настроен — вставьте ссылку целиком (…/browse/KEY-123).' }
    return { url: `${base}/browse/${bare}`, key: bare }
  }
  let url: URL
  try { url = new URL(text) } catch { return { error: 'Это не ссылка: нужен адрес вида https://…/browse/KEY-123 или ключ задачи.' } }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: 'Нужна ссылка http(s).' }
  if (url.username || url.password) return { error: 'Ссылка не должна содержать логин или пароль.' }
  const m = /\/browse\/([A-Za-z][A-Za-z0-9_]{0,19}-\d{1,9})\/?$/.exec(url.pathname)
  if (!m) return { error: 'Это не ссылка на задачу Jira: нужен адрес вида …/browse/KEY-123.' }
  if (base) {
    const want = new URL(base)
    const prefix = want.pathname.replace(/\/+$/, '')
    if (url.origin !== want.origin || !url.pathname.startsWith(`${prefix}/browse/`)) return { error: `Ссылка ведёт не в Jira портала (${want.host}).` }
  }
  const key = m[1]!.toUpperCase()
  return { url: `${url.origin}${url.pathname.replace(/\/browse\/[^/]+\/?$/, '')}/browse/${key}`, key }
}

const JIRA_FILE = 'jira-link.json'

export async function readJiraLink(dir: string): Promise<JiraLink | null> {
  try {
    const raw = JSON.parse(await readFile(join(dir, JIRA_FILE), 'utf8')) as Partial<JiraLink>
    if (typeof raw.url !== 'string' || typeof raw.key !== 'string' || !KEY.test(raw.key) || !/^https?:\/\//.test(raw.url)) return null
    return { url: raw.url, key: raw.key, setAt: typeof raw.setAt === 'string' ? raw.setAt : '', ...(typeof raw.by === 'string' ? { by: raw.by } : {}) }
  } catch {
    return null
  }
}

/** Записать ссылку (null — убрать). */
export async function writeJiraLink(dir: string, link: JiraLink | null): Promise<void> {
  await mkdir(dir, { recursive: true })
  const path = join(dir, JIRA_FILE)
  const tmp = path + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(link ?? {}, null, 2), 'utf8')
  await rename(tmp, path)
}

// ── Доска «Управление БФТ» ───────────────────────────────────────────────

/** Детальная страница заявки на доске bft-manager (тот же формат, что routeHash/parseRoute). */
export const requestBoardHash = (taskId: number): string => `#bft/requests/${taskId}`
