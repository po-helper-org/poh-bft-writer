import type { RequestDocs, SessionInfoLite } from '../model.js'

export function RequestLinks({
  docs,
  info,
  description,
}: {
  docs: RequestDocs | undefined
  info: SessionInfoLite | undefined
  description: string
}) {
  const links = new Map<string, string>()
  function add(raw: string | undefined, label: string) {
    if (!raw) return
    try {
      const url = new URL(raw)
      if (['https:', 'http:'].includes(url.protocol) && !links.has(url.href)) links.set(url.href, label)
    } catch {
      /* A tracker description can contain incomplete URLs. */
    }
  }
  const wiki = docs?.confluence ?? info?.confluence
  const jira = docs?.jira ?? info?.jira
  add(wiki?.url, wiki?.title ? 'Confluence · ' + wiki.title : 'Confluence · БФТ')
  const epic = docs?.jira?.epic ?? jira
  add(epic?.url, 'Jira · ' + epic?.key)
  const story = docs?.jira?.story
  add(story?.url, 'Jira · ' + story?.key)
  for (const text of [description, ...(info?.files.map((f) => f.name) ?? [])]) {
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'\])]+/gi)) {
      const raw = match[0].replace(/[.,;]+$/, '').replace(/&amp;/g, '&')
      let url: URL
      try {
        url = new URL(raw)
      } catch {
        continue
      }
      if (url.hostname === 'docs.google.com') add(raw, 'Google Docs')
      else if (url.hostname === 'drive.google.com') add(raw, 'Google Drive')
      else if (/\/browse\/[A-Z][A-Z0-9_]+-\d+\/?$/i.test(url.pathname))
        add(raw, 'Jira · ' + url.pathname.split('/').filter(Boolean).pop())
      else if (/\/(?:wiki\/|display\/|pages\/viewpage\.action)/.test(url.pathname)) add(raw, 'Confluence')
    }
  }
  return (
    <div className="bm-resource-list">
      {[...links].map(([url, label]) => (
        <a className="bm-resource" key={url} href={url} target="_blank" rel="noopener noreferrer">
          <b>{label} ↗</b>
          <small>{url}</small>
        </a>
      ))}
      {!links.size && <p className="bm-muted">К заявке пока не прикреплены ссылки.</p>}
    </div>
  )
}
