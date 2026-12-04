/**
 * «Настройки → Интеграции»: всё про Jira и Confluence в одном разделе (вместо «Источники
 * данных», «Confluence», «JIRA» и групп «Ключи и доступы»).
 *  1. Чтение Jira и Confluence — шлюз источников плагина data-sources (ADR-0013/0015): состояние
 *     и пробный поиск. Маршруты те же: /api/data-sources.status, /api/data-sources.search.
 *  2. Запись в Confluence — адрес, пользователь и ключ записи (ADR-0028/0030) и рекомендуемые
 *     родительские страницы.
 *  3. Публикация в JIRA — токен JIRA MCP, проекты, переменные (ADR-0031); адрес MCP и шаблон
 *     шагов — под «Дополнительно».
 * Хранилища и маршруты не менялись: раздел только собирает прежние части в одном месте.
 */
import { useEffect, useState, type CSSProperties, type ReactElement } from 'react'
import { portalHref } from './url.js'
import { KeyList, useKeysView } from './keys.js'
import { ConfluencePinnedSettings } from './confluence-pinned.js'
import { JiraSettingsView } from './jira-settings.js'
import { KEY_PLACES } from '../settings-sections.js'

export const SOURCES_STATUS_ROUTE = '/api/data-sources.status'
export const SOURCES_SEARCH_ROUTE = '/api/data-sources.search'

interface SourceStatus {
  id: string
  name: string
  url: string
  connected: boolean
  configured?: boolean
  label?: string
  error?: string
  tools: string[]
}

interface Finding {
  kind: 'confluence' | 'jira'
  id: string
  title: string
  url: string
  container?: string
  type?: string
  status?: string
  updated?: string
  snippet: string
}

const line = 'color-mix(in srgb, currentColor 14%, transparent)'
const s: Record<string, CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 22, maxWidth: 760 },
  title: { fontSize: 18, fontWeight: 600, margin: 0 },
  part: { display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 16, borderTop: `1px solid ${line}` },
  h3: { fontSize: 15, fontWeight: 600, margin: 0 },
  lead: { opacity: 0.7, margin: '4px 0 0', fontSize: 13, lineHeight: 1.5 },
  card: { border: '1px solid color-mix(in srgb, currentColor 16%, transparent)', borderRadius: 10, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 },
  head: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  name: { fontWeight: 600, fontSize: 14 },
  dot: { width: 8, height: 8, borderRadius: 999, display: 'inline-block' },
  muted: { opacity: 0.65, fontSize: 12, lineHeight: 1.5, wordBreak: 'break-all' },
  error: { color: '#dc2626', fontSize: 12, lineHeight: 1.5 },
  button: { font: 'inherit', fontSize: 13, fontWeight: 500, padding: '6px 14px', borderRadius: 8, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  row: { display: 'flex', gap: 8 },
  input: { flex: 1, font: 'inherit', fontSize: 13, padding: '6px 10px', borderRadius: 8, border: '1px solid color-mix(in srgb, currentColor 22%, transparent)', background: 'transparent', color: 'inherit' },
  list: { margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 },
  meta: { opacity: 0.6, fontSize: 11 },
}

function SourceCard(props: { source: SourceStatus; onChange(): void }): ReactElement {
  const { source } = props
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [found, setFound] = useState<{ findings: Finding[]; errors: string[] } | null>(null)

  const search = async () => {
    if (!query.trim()) return
    setBusy(true)
    setFound(null)
    try {
      const res = await fetch(portalHref(SOURCES_SEARCH_ROUTE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) })
      const body = await res.json() as { findings?: Finding[]; errors?: string[]; error?: string }
      setFound({ findings: body.findings ?? [], errors: body.errors ?? (body.error ? [body.error] : []) })
    } catch (e) {
      setFound({ findings: [], errors: [String(e)] })
    } finally {
      setBusy(false)
      props.onChange()
    }
  }

  return (
    <div style={s.card} data-source={source.id}>
      <div style={s.head}>
        <span style={{ ...s.dot, background: source.connected ? '#16a34a' : '#dc2626' }} aria-hidden />
        <span style={s.name}>{source.name}</span>
        <span style={s.muted} data-source-state={source.connected ? 'connected' : 'not-configured'}>{source.label ?? (source.connected ? 'подключён: только чтение' : 'не настроен')}</span>
      </div>
      <span style={s.muted}>MCP: {source.url || 'адрес не задан'} · только чтение: {source.tools.join(', ')}</span>
      {source.error && <span style={s.error} role="alert">{source.error}</span>}
      {source.connected && (
        <>
          <div style={s.row}>
            <input style={s.input} aria-label={`Пробный поиск в ${source.name}`} placeholder="Пробный поиск: например, «заявление на отпуск»" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void search() }} />
            <button type="button" style={s.button} disabled={busy || !query.trim()} onClick={() => void search()}>{busy ? 'Ищу…' : 'Найти'}</button>
          </div>
          {found && (
            <div data-source-results>
              {found.errors.map((error) => <div key={error} style={s.error}>{error}</div>)}
              {found.findings.length === 0 && found.errors.length === 0 && <span style={s.muted}>Ничего не нашлось.</span>}
              <ol style={s.list}>
                {found.findings.map((finding) => (
                  <li key={`${finding.kind}:${finding.id}`}>
                    <a href={finding.url} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>{finding.kind === 'jira' ? `${finding.id} · ` : ''}{finding.title}</a>
                    <div style={s.meta}>{[finding.kind === 'jira' ? 'Jira' : 'Confluence', finding.container, finding.type, finding.status, finding.updated?.slice(0, 10)].filter(Boolean).join(' · ')}</div>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function ReadSources(): ReactElement {
  const [sources, setSources] = useState<SourceStatus[] | null>(null)
  const load = () => fetch(portalHref(SOURCES_STATUS_ROUTE), { cache: 'no-store' })
    .then((res) => res.json() as Promise<{ sources?: SourceStatus[] }>)
    .then((body) => setSources(body.sources ?? []))
    .catch(() => setSources([]))
  useEffect(() => { void load() }, [])
  if (sources === null) return <span style={s.muted}>Загружаю…</span>
  if (!sources.length) return <span style={s.muted}>Шлюз источников не подключён (плагин data-sources).</span>
  return <>{sources.map((source) => <SourceCard key={source.id} source={source} onChange={() => void load()} />)}</>
}

export function IntegrationsSettings(): ReactElement {
  const keys = useKeysView()
  const list = (names: readonly string[]) => <KeyList view={keys.view} error={keys.error} names={names} onView={keys.setView} />
  return (
    <div style={s.wrap} data-portal-integrations>
      <h2 style={s.title}>Интеграции</h2>

      <section style={s.part} data-integration="read">
        <h3 style={s.h3}>Чтение Jira и Confluence</h3>
        <p style={s.lead}>Перед сборкой полного БФТ портал ищет связанные эпики, задачи и страницы и даёт модели указатель со ссылками
          («Якоря истины»). Порталу доступно только чтение: отдельный шлюз источников даёт ему инструменты поиска и чтения и ничего больше.
          Подключается на сервере токеном шлюза — здесь состояние, проверка связи и пробный поиск.</p>
        <ReadSources />
        {list(KEY_PLACES.read)}
      </section>

      <section style={s.part} data-integration="confluence">
        <h3 style={s.h3}>Запись в Confluence</h3>
        <p style={s.lead}>Куда и с каким ключом публикуется БФТ («Отправить в Confluence»). Ключ записи есть только у исполнителя публикации.</p>
        {list(KEY_PLACES.confluence)}
        <ConfluencePinnedSettings />
      </section>

      <section style={s.part} data-integration="jira">
        <JiraSettingsView token={list(KEY_PLACES.jira)} advanced={list(KEY_PLACES.jiraAdvanced)} />
      </section>
    </div>
  )
}
