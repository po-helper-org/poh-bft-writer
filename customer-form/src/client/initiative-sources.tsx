/**
 * «Настройки → Источники инициатив» (ADR-0033): откуда портал забирает инициативы для БФТ,
 * как их читать и что считать «моей зоной». Результат разбора — раздел «Классификация»
 * на странице «Управление БФТ».
 */
import { useEffect, useState, type CSSProperties, type ReactElement } from 'react'
import { portalHref } from './url.js'

export const SOURCES_ROUTE = '/api/customer-form.initiativeSources'
const SYNC_ROUTE = '/api/customer-form.initiativesSync'
const CLASSIFY_HASH = '#bft/classify'

interface Source { id?: string; kind?: 'google-sheet'; url: string; title?: string; prompt: string; enabled: boolean }
interface View {
  sources: Source[]
  zone: string
  autoQueue: boolean
  threshold: number
  changedAt?: string
  by?: string
  defaults: { prompt: string; zone: string }
}

const line = 'color-mix(in srgb, currentColor 14%, transparent)'
const field: CSSProperties = { font: 'inherit', fontSize: 13, padding: '6px 9px', borderRadius: 8, border: '1px solid color-mix(in srgb, currentColor 22%, transparent)', background: 'transparent', color: 'inherit' }
const s: Record<string, CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 760 },
  title: { fontSize: 18, fontWeight: 600, margin: 0 },
  lead: { opacity: 0.7, margin: '4px 0 0', fontSize: 13, lineHeight: 1.5 },
  block: { display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 14, borderTop: `1px solid ${line}` },
  label: { fontWeight: 500, fontSize: 14 },
  hint: { opacity: 0.65, fontSize: 12, lineHeight: 1.5 },
  card: { display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 10, border: `1px solid ${line}` },
  row: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  input: { ...field, flex: 1, minWidth: 240 },
  area: { ...field, width: '100%', boxSizing: 'border-box', minHeight: 72, resize: 'vertical', lineHeight: 1.45 },
  button: { font: 'inherit', fontSize: 13, fontWeight: 500, padding: '6px 14px', borderRadius: 8, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  ghost: { font: 'inherit', fontSize: 12, padding: '3px 10px', borderRadius: 8, border: `1px solid ${line}`, background: 'transparent', color: 'inherit', cursor: 'pointer' },
  ok: { color: '#16a34a', fontSize: 12 },
  bad: { color: '#dc2626', fontSize: 12, whiteSpace: 'pre-line' },
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '')
const blank = (prompt: string): Source => ({ kind: 'google-sheet', url: '', title: '', prompt, enabled: true })

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(portalHref(path), { cache: 'no-store', ...init })
  const text = await r.text()
  let j: unknown
  try { j = JSON.parse(text) } catch { throw new Error(r.status >= 500 ? 'Портал перезапускается — повторите через минуту' : `HTTP ${r.status}`) }
  if (!r.ok && r.status !== 202) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`)
  return j as T
}

export function InitiativeSourcesSettings(): ReactElement {
  const [view, setView] = useState<View | null>(null)
  const [draft, setDraft] = useState<Omit<View, 'defaults' | 'changedAt' | 'by'> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const load = (v: View) => { setView(v); setDraft({ sources: v.sources.length ? v.sources : [blank(v.defaults.prompt)], zone: v.zone, autoQueue: v.autoQueue, threshold: v.threshold }) }
  useEffect(() => { call<View>(SOURCES_ROUTE).then(load).catch((e) => setError(String(e instanceof Error ? e.message : e))) }, [])
  if (!view || !draft) return <div style={s.wrap} data-initiative-sources><p style={s.lead}>{error || 'Загружаю…'}</p></div>

  const patch = (next: Partial<typeof draft>) => { setDraft({ ...draft, ...next }); setNote('') }
  const patchSource = (i: number, next: Partial<Source>) => patch({ sources: draft.sources.map((x, j) => (j === i ? { ...x, ...next } : x)) })
  const save = async (thenSync: boolean) => {
    setBusy(true); setError(''); setNote('')
    try {
      const body = { ...draft, sources: draft.sources.filter((x) => x.url.trim()) }
      load(await call<View>(SOURCES_ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
      if (thenSync) {
        await call(SYNC_ROUTE, { method: 'POST' })
        setNote('Сохранено. Разбор запущен — ход и результат в «Управление БФТ → Классификация».')
      } else setNote('Сохранено.')
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally { setBusy(false) }
  }

  return (
    <div style={s.wrap} data-initiative-sources>
      <div>
        <h2 style={s.title}>Источники инициатив</h2>
        <p style={s.lead}>
          Откуда портал забирает инициативы, чтобы не заносить их руками. Раз в час (и по кнопке) строки источника
          попадают в воронку, модель решает, относится ли инициатива к вашей зоне, а «ваши» встают в очередь
          «Входящие запросы» на проработку БФТ. Весь разбор — в <a href={portalHref(`/${CLASSIFY_HASH}`)} style={{ color: 'inherit' }}>«Управление БФТ → Классификация»</a>.
        </p>
      </div>

      <div style={s.block}>
        <div style={s.label}>Источники</div>
        <div style={s.hint}>Google Таблица с доступом «всем, у кого есть ссылка» (просмотр). Первая строка — заголовки, одна строка — одна инициатива.</div>
        {draft.sources.map((src, i) => (
          <div key={src.id ?? `new-${i}`} style={s.card} data-source-row>
            <div style={s.row}>
              <input style={{ ...s.input, flex: '0 1 200px', minWidth: 160 }} placeholder="Название, например «Реестр инициатив»" value={src.title ?? ''} onChange={(e) => patchSource(i, { title: e.target.value })} aria-label="Название источника" />
              <input style={s.input} placeholder="https://docs.google.com/spreadsheets/d/…" value={src.url} onChange={(e) => patchSource(i, { url: e.target.value })} aria-label="Ссылка на таблицу" />
            </div>
            <label style={s.hint} htmlFor={`src-prompt-${i}`}>Как читать источник — коротко: что в колонках, что важно для решения</label>
            <textarea id={`src-prompt-${i}`} style={s.area} value={src.prompt} placeholder={view.defaults.prompt} onChange={(e) => patchSource(i, { prompt: e.target.value })} />
            <div style={s.row}>
              <label style={{ ...s.hint, display: 'flex', gap: 6, alignItems: 'center', opacity: 0.85 }}>
                <input type="checkbox" checked={src.enabled} onChange={(e) => patchSource(i, { enabled: e.target.checked })} /> забирать инициативы
              </label>
              <span style={{ flex: 1 }} />
              {src.url ? <a href={src.url} target="_blank" rel="noreferrer" style={{ ...s.hint, color: 'inherit' }}>открыть ↗</a> : null}
              <button type="button" style={s.ghost} onClick={() => patch({ sources: draft.sources.filter((_, j) => j !== i) })}>Убрать</button>
            </div>
          </div>
        ))}
        <div><button type="button" style={s.ghost} onClick={() => patch({ sources: [...draft.sources, blank(view.defaults.prompt)] })}>+ Источник</button></div>
      </div>

      <div style={s.block}>
        <label style={s.label} htmlFor="initiative-zone">Моя зона</label>
        <div style={s.hint}>По этому описанию модель решает, относится ли инициатива к вам: продукт, команды, системы, типы задач — и что точно не ваше.</div>
        <textarea id="initiative-zone" style={{ ...s.area, minHeight: 110 }} value={draft.zone} placeholder={view.defaults.zone} onChange={(e) => patch({ zone: e.target.value })} />
      </div>

      <div style={s.block}>
        <label style={{ ...s.label, display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={draft.autoQueue} onChange={(e) => patch({ autoQueue: e.target.checked })} />
          Ставить «мои» в очередь на проработку БФТ автоматически
        </label>
        <div style={s.row}>
          <span style={s.hint}>Порог уверенности</span>
          <input type="range" min={0.3} max={0.95} step={0.05} value={draft.threshold} onChange={(e) => patch({ threshold: Number(e.target.value) })} aria-label="Порог уверенности" />
          <b style={{ fontSize: 13 }}>{Math.round(draft.threshold * 100)}%</b>
        </div>
        <div style={s.hint}>Ниже порога и «не уверен» — решаете вы в «Классификации»: «В очередь» или «Не моё».</div>
      </div>

      <div style={{ ...s.row, paddingTop: 4 }}>
        <button type="button" style={s.button} disabled={busy} onClick={() => { void save(true) }}>Сохранить и разобрать</button>
        <button type="button" style={s.ghost} disabled={busy} onClick={() => { void save(false) }}>Только сохранить</button>
        {note ? <span style={s.ok}>{note}</span> : null}
        {error ? <span style={s.bad}>{error}</span> : null}
      </div>
      {view.changedAt ? <div style={s.hint}>Изменено {when(view.changedAt)}{view.by ? ` · ${view.by}` : ''}</div> : null}
    </div>
  )
}
