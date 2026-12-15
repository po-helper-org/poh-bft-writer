import { useEffect, useState } from 'react'
import { plainText, portalPath, type RequestDocs, type SessionInfoLite, type Card } from '../model.js'

type Field = 'jira' | 'confluence' | 'external'
type References = Record<Field, string> & { customer: string; materials: string[] }
const fields: Record<Field, string> = { jira: 'Jira', confluence: 'Confluence', external: 'Внешний ID' }

async function references(taskId: number, change?: { field: Field; value: string }): Promise<References> {
  const res = await fetch(
    portalPath('api/customer-form.requestReferences?task=' + taskId),
    change
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) }
      : { cache: 'no-store' },
  )
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Не удалось загрузить связи заявки.')
  return data as References
}

export function RequestLinks({
  taskId,
  card,
  docs,
  info,
}: {
  taskId: number
  card: Card
  docs: RequestDocs | undefined
  info: SessionInfoLite | undefined
}) {
  const [saved, setSaved] = useState<References>()
  const [editing, setEditing] = useState<Field | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let alive = true
    setError('')
    references(taskId)
      .then((data) => {
        if (alive) setSaved(data)
      })
      .catch((e) => {
        if (alive) setError(e.message)
      })
    return () => {
      alive = false
    }
  }, [taskId, attempt])

  const links = new Set<string>()
  const materials = [...(saved?.materials ?? []), ...(info?.files.map((f) => f.name) ?? []), card.description ?? '']
  for (const text of materials) {
    for (const m of text.matchAll(/https?:\/\/[^\s<>"'\])]+/gi)) {
      try {
        links.add(new URL(m[0].replace(/&amp;/g, '&').replace(/[.,;]+$/, '')).href)
      } catch {
        /* Incomplete tracker link. */
      }
    }
  }
  const external =
    saved?.external ||
    plainText(card.description).match(/(?:^|\n)(?:Внешний ID|ID инициативы|Идентификатор инициативы):\s*([^\s]+)/iu)?.[1] ||
    ''
  if (/^https?:\/\/(docs|drive)\.google\.com\//i.test(external)) links.add(external)
  const google = [...links].filter((href) => /^(docs|drive)\.google\.com$/.test(new URL(href).hostname))
  const found: Record<Field, string> = {
    jira:
      saved?.jira ||
      docs?.jira?.epic?.url ||
      docs?.jira?.url ||
      info?.jira?.url ||
      [...links].find((u) => /\/browse\/[a-z][\w]*-\d+/i.test(u)) ||
      '',
    confluence:
      saved?.confluence ||
      docs?.confluence?.url ||
      info?.confluence?.url ||
      [...links].find((u) => /\/(wiki\/|display\/|pages\/viewpage\.action)/.test(u)) ||
      '',
    external,
  }
  const customer = saved?.customer || plainText(card.description).match(/(?:^|\n)\s*Заказчик:\s*([^\n]+)/i)?.[1]
  async function save(field: Field) {
    setWorking(true)
    setError('')
    try {
      setSaved(await references(taskId, { field, value: draft }))
      setEditing(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setWorking(false)
    }
  }
  return (
    <>
      <div className="bm-info-ident">
        <small>Заявка #{taskId}</small>
        <h3>{card.title.replace(/^Проработка БФТ:\s*/, '')}</h3>
      </div>
      {Object.entries(fields).map(([key, label]) => {
        const field = key as Field
        const value = found[field]
        const href = field === 'external' ? undefined : value
        return (
          <div className="bm-ref-row" key={field}>
            <div className="bm-ref-label">
              <span>{label}</span>
              {editing !== field && saved && (
                <button
                  type="button"
                  aria-label={`Изменить: ${label}`}
                  disabled={working}
                  onClick={() => {
                    setDraft(value)
                    setEditing(field)
                    setError('')
                  }}
                >
                  {value ? 'Изменить' : 'Добавить'}
                </button>
              )}
            </div>
            {editing === field ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void save(field)
                }}
              >
                <input
                  autoFocus
                  aria-label={label}
                  value={draft}
                  disabled={working}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={field === 'external' ? 'Например, INI-172' : 'https://…'}
                />
                <button type="submit" className="bm-chip" disabled={working}>
                  Сохранить
                </button>
                <button
                  type="button"
                  className="bm-chip"
                  disabled={working}
                  onClick={() => {
                    setEditing(null)
                    setError('')
                  }}
                >
                  Отмена
                </button>
              </form>
            ) : href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {field === 'jira' ? href.match(/\/browse\/([^/?#]+)/)?.[1] || 'Открыть задачу' : 'Открыть страницу'} ↗
              </a>
            ) : (
              <span>{value || 'Не указано'}</span>
            )}
          </div>
        )
      })}
      {error && (
        <p role="alert" className="bm-err">
          {error}{' '}
          {!saved && (
            <button className="bm-chip" onClick={() => retry((n) => n + 1)}>
              Повторить
            </button>
          )}
        </p>
      )}
      <div className="bm-ref-row">
        <span className="bm-ref-label">Google Docs</span>
        {google.length ? (
          google.map((url) => (
            <a href={url} target="_blank" rel="noopener noreferrer" key={url}>
              {url} ↗
            </a>
          ))
        ) : (
          <span>Нет связанных документов</span>
        )}
      </div>
      <div className="bm-ref-row">
        <span className="bm-ref-label">Заказчик</span>
        {customer || 'Не указан'}
      </div>
    </>
  )
}
