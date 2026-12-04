/**
 * «Настройки → Интеграции → Запись в Confluence»: рекомендуемые (закреплённые) страницы-родители
 * для отправки БФТ.
 * В сайдбаре «Отправить в Confluence» они стоят первыми, над ТОП-5 по смыслу заявки.
 */
import { useEffect, useState, type CSSProperties, type ReactElement } from 'react'
import { portalHref } from './url.js'

export const PINNED_ROUTE = '/api/customer-form.confluencePinned'

interface PinnedPage { id: string; title: string; space?: string; url?: string }
interface PinnedView { pages: PinnedPage[]; changedAt?: string; by?: string }
/** Строка черновика: сохранённая страница или новая ссылка. */
type Draft = { page: PinnedPage } | { link: string }

const line = 'color-mix(in srgb, currentColor 14%, transparent)'
const s: Record<string, CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 720 },
  title: { fontSize: 14, fontWeight: 600, margin: '8px 0 0' },
  lead: { opacity: 0.7, margin: '4px 0 0', fontSize: 13, lineHeight: 1.5 },
  item: { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: `1px solid ${line}` },
  name: { fontSize: 14, flex: 1, minWidth: 0 },
  meta: { fontSize: 12, opacity: 0.6 },
  row: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  input: { font: 'inherit', fontSize: 13, padding: '6px 9px', borderRadius: 8, border: '1px solid color-mix(in srgb, currentColor 22%, transparent)', background: 'transparent', color: 'inherit', minWidth: 260, flex: 1 },
  button: { font: 'inherit', fontSize: 13, padding: '5px 12px', borderRadius: 8, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  ghost: { font: 'inherit', fontSize: 12, padding: '3px 10px', borderRadius: 8, border: `1px solid ${line}`, background: 'transparent', color: 'inherit', cursor: 'pointer' },
  ok: { color: '#16a34a', fontSize: 12 },
  bad: { color: '#dc2626', fontSize: 12, whiteSpace: 'pre-line' },
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const draftOf = (v: PinnedView): Draft[] => v.pages.map((page) => ({ page }))

export function ConfluencePinnedSettings(): ReactElement {
  const [view, setView] = useState<PinnedView | null>(null)
  const [draft, setDraft] = useState<Draft[]>([])
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    fetch(portalHref(PINNED_ROUTE), { cache: 'no-store' })
      .then(async (r) => { const j = await r.json() as PinnedView & { error?: string }; if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); setView(j); setDraft(draftOf(j)) })
      .catch((e) => setError(String(e instanceof Error ? e.message : e)))
  }, [])
  if (!view) return <div style={s.wrap} data-confluence-pinned><p style={s.lead}>{error || 'Загружаю…'}</p></div>

  const add = () => {
    const v = link.trim()
    if (!v) return
    setDraft([...draft, { link: v }])
    setLink('')
    setSaved(false)
  }
  // Ссылка, оставленная в поле без «Добавить», тоже сохраняется.
  const save = async () => {
    const pending = link.trim()
    setBusy(true)
    setError('')
    try {
      const links = [...draft.map((d) => ('page' in d ? d.page.url ?? d.page.id : d.link)), ...(pending ? [pending] : [])]
      const res = await fetch(portalHref(PINNED_ROUTE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ links }) })
      const j = await res.json() as PinnedView & { error?: string }
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`)
      setView(j)
      setDraft(draftOf(j))
      setLink('')
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(view))

  return (
    <div style={s.wrap} data-confluence-pinned>
      <div>
        <h4 style={s.title}>Рекомендуемые родительские страницы</h4>
        <p style={s.lead}>
          Рекомендуемые страницы для БФТ: куда принято класть требования. В окне «Отправить в Confluence» они
          стоят первыми (★), над ТОП-5 по смыслу заявки. Вставьте ссылку на страницу из строки браузера или её номер.
        </p>
      </div>
      <div>
        {draft.length === 0 && <p style={s.meta}>Рекомендуемых страниц нет — в окне отправки только ТОП-5 по смыслу заявки.</p>}
        {draft.map((d, i) => (
          <div key={i} style={s.item} data-pinned-row>
            <span style={s.name}>
              {'page' in d ? (d.page.url ? <a href={d.page.url} target="_blank" rel="noopener">{d.page.title}</a> : d.page.title) : <span style={{ opacity: 0.7 }}>{d.link}</span>}
              {'page' in d && d.page.space && <span style={s.meta}> · пространство {d.page.space}</span>}
              {'link' in d && <span style={s.meta}> · новая, сохраните</span>}
            </span>
            <button type="button" style={s.ghost} disabled={busy || i === 0} aria-label="Выше" onClick={() => { const n = [...draft]; [n[i - 1], n[i]] = [n[i]!, n[i - 1]!]; setDraft(n); setSaved(false) }}>↑</button>
            <button type="button" style={s.ghost} disabled={busy} onClick={() => { setDraft(draft.filter((_, j) => j !== i)); setSaved(false) }}>Убрать</button>
          </div>
        ))}
      </div>
      <div style={s.row}>
        <input style={s.input} type="text" value={link} placeholder="https://…/pages/viewpage.action?pageId=…" aria-label="Ссылка на страницу Confluence"
          onChange={(e) => setLink(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add() }} />
        <button type="button" style={s.ghost} disabled={busy || !link.trim()} onClick={add}>Добавить</button>
      </div>
      <div style={s.row}>
        <button type="button" style={s.button} disabled={busy || (!dirty && !link.trim())} onClick={() => void save()} data-pinned-save>
          {busy ? 'Сохраняю…' : 'Сохранить'}
        </button>
        {saved && !dirty && <span style={s.ok}>Сохранено</span>}
        {view.changedAt && <span style={s.meta}>изменено {when(view.changedAt)}{view.by ? ` · ${view.by}` : ''}</span>}
      </div>
      {error && <span role="alert" style={s.bad}>{error}</span>}
    </div>
  )
}
