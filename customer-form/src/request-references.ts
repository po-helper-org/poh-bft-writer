import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseJiraLink, readConfluenceLink, writeJiraLink } from './request-links.js'

type Field = 'confluence' | 'external' | 'google' | 'customer'

export async function savedReference(dir: string, field: Field): Promise<string> {
  try {
    return await readFile(join(dir, 'reference-' + field + '.txt'), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw e
  }
}

/** Manual associations are separate from the records that confirm a successful publication. */
export async function setReference(dir: string, field: unknown, input: unknown, jiraBase?: string): Promise<string> {
  if (typeof input !== 'string' || input.length > 2048) throw new RangeError('Значение должно быть строкой до 2048 символов.')
  const value = input.trim()
  if (field === 'jira') {
    const parsed = value ? parseJiraLink(value, jiraBase) : null
    if (parsed && 'error' in parsed) throw new RangeError(parsed.error)
    await writeJiraLink(dir, parsed ? { ...parsed, setAt: new Date().toISOString() } : null)
    return parsed?.url ?? ''
  }
  if (field !== 'confluence' && field !== 'external' && field !== 'google' && field !== 'customer') throw new RangeError('Неизвестное поле.')
  if (field === 'confluence' && value) {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new RangeError('Введите полный адрес страницы Confluence.')
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      throw new RangeError('Нужна HTTP(S)-ссылка на страницу.')
  }
  if (field === 'google' && value && !/^https?:\/\/(docs|drive)\.google\.com\//i.test(value)) throw new RangeError('Нужна ссылка на Google Docs или Google Drive.')
  if (field === 'external' && /\s|[<>]/u.test(value))
    throw new RangeError('Введите идентификатор без пробелов, например INI-172.')
  if (field === 'external' && value.includes('://') && !/^https?:\/\/(docs|drive)\.google\.com\//i.test(value)) {
    throw new RangeError('Введите внешний ID или ссылку на Google Docs.')
  }
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'reference-' + field + '.txt')
  const tmp = path + '.' + randomUUID()
  await writeFile(tmp, value, 'utf8')
  await rename(tmp, path)
  return value
}

export async function linkedConfluence(dir: string) {
  const [url, published] = await Promise.all([savedReference(dir, 'confluence'), readConfluenceLink(dir)])
  return url && url !== published?.url ? { url, title: null, publishedAt: null } : published
}

/** Complete a publication only after the same reference used by the portal reads back. */
export async function recordConfluenceReference(dir: string, url: string): Promise<void> {
  if (!url) throw new Error('Confluence не вернул ссылку на опубликованную страницу.')
  await setReference(dir, 'confluence', url)
  if (await savedReference(dir, 'confluence') !== url) throw new Error('Ссылка Confluence не сохранилась в заявке.')
}
