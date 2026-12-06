/**
 * «Настройки → Интеграции → Публикация в JIRA» (ADR-0031): всё, что нужно «Отгрузить в прод →
 * JIRA», — здесь, не в коде.
 *  - подключение к JIRA MCP — статус и токен (`token`); адрес MCP — под «Дополнительно» (`advanced`);
 *  - проекты команды — куда можно заводить эпик (можно подтянуть из JIRA);
 *  - переменные — типы задач, название истории, переход «закрыть», адрес JIRA для ссылок
 *    (jiraBrowse — им же строятся ссылки «Информации»);
 *  - инструкция — что и в какой последовательности делается, словами;
 *  - шаблон шагов — под «Дополнительно»: вызовы инструментов JIRA MCP с подстановками {{…}},
 *    которые по порядку выполняет Temporal.
 */
import { useEffect, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { portalHref } from './url.js'

const SETTINGS_ROUTE = '/api/customer-form.jiraSettings'
const PROJECTS_ROUTE = '/api/customer-form.jiraProjects'

interface Project { key: string; name: string; id?: string; vars?: Record<string, string>; epicFields?: Record<string, unknown>; storyFields?: Record<string, unknown> }
const pid = (p: Project) => p.id || p.key
/** Своё у проекта (команды) — для правки текстом JSON. */
const extrasOf = (p: Project) => JSON.stringify({ id: p.id ?? "", vars: p.vars ?? {}, epicFields: p.epicFields ?? {}, storyFields: p.storyFields ?? {} }, null, 2)
interface Step { id: string; title: string; tool: string; args: Record<string, unknown>; save?: Record<string, string>; pick?: unknown }
interface View {
  projects: Project[]
  vars: Record<string, string>
  steps: Step[]
  instruction: string
  changedAt?: string
  by?: string
  saved: boolean
  connected: boolean
  defaults: { vars: Record<string, string>; steps: Step[]; instruction: string }
}

/** Подписи известных переменных; остальные — по имени. */
const VAR_LABELS: Record<string, string> = {
  epicType: 'Тип задачи эпика',
  storyType: 'Тип задачи истории',
  storyTitle: 'Название истории',
  epicTitle: 'Название эпика ({{requestTitle}} — название заявки)',
  jiraBrowse: 'Адрес JIRA для ссылок: эпик, «Ссылка на JIRA» в «Информации» (https://jira.example.ru)',
  epicLinkField: 'Поле «Ссылка на эпик» у истории (epicKey — найти само; Jira Server — customfield_…)',
  closePrefer: 'Закрытие истории: переходы по предпочтению, через запятую (как в JIRA)',
  closeAvoid: 'Каких переходов избегать (часть названия, через запятую)',
  closedStatus: 'Статус «история закрыта» (через запятую)',
  checklistField: 'Поле чек-листа (Smart Checklist «Checklists», customfield_…): перед закрытием все пункты отмечаются; пусто — не трогать',
}

const line = 'color-mix(in srgb, currentColor 14%, transparent)'
const s: Record<string, CSSProperties> = {
  wrap: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 760 },
  title: { fontSize: 15, fontWeight: 600, margin: 0 },
  summary: { fontSize: 13, fontWeight: 600, cursor: 'pointer', margin: '8px 0 0' },
  h3: { fontSize: 14, fontWeight: 600, margin: '8px 0 0' },
  lead: { opacity: 0.7, margin: '4px 0 0', fontSize: 13, lineHeight: 1.5 },
  item: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderTop: `1px solid ${line}` },
  row: { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  label: { fontSize: 12, opacity: 0.7, minWidth: 260 },
  input: { font: 'inherit', fontSize: 13, padding: '6px 9px', borderRadius: 8, border: '1px solid color-mix(in srgb, currentColor 22%, transparent)', background: 'transparent', color: 'inherit', flex: 1, minWidth: 160 },
  area: { font: '12px/1.45 ui-monospace,Menlo,monospace', padding: '8px 10px', borderRadius: 8, border: '1px solid color-mix(in srgb, currentColor 22%, transparent)', background: 'transparent', color: 'inherit', width: '100%', boxSizing: 'border-box' },
  button: { font: 'inherit', fontSize: 13, padding: '5px 12px', borderRadius: 8, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  ghost: { font: 'inherit', fontSize: 12, padding: '3px 10px', borderRadius: 8, border: `1px solid ${line}`, background: 'transparent', color: 'inherit', cursor: 'pointer' },
  ok: { color: '#16a34a', fontSize: 12 },
  bad: { color: '#dc2626', fontSize: 12, whiteSpace: 'pre-line' },
  warn: { color: '#b45309', fontSize: 13 },
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const pretty = (steps: Step[]) => JSON.stringify(steps, null, 2)

async function api<T>(route: string, init?: RequestInit): Promise<T> {
  const r = await fetch(portalHref(route), { cache: 'no-store', ...init })
  const j = await r.json() as T & { error?: string }
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`)
  return j
}

export function JiraSettingsView(props: { token?: ReactNode; advanced?: ReactNode }): ReactElement {
  const [view, setView] = useState<View | null>(null)
  const [projects, setProjects] = useState<Project[]>([])
  const [vars, setVars] = useState<Record<string, string>>({})
  const [instruction, setInstruction] = useState('')
  const [stepsText, setStepsText] = useState('')
  const [found, setFound] = useState<Project[] | null>(null)
  const [newKey, setNewKey] = useState('')
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  /** Открытые «Поля» проекта: id выбора → текст JSON. */
  const [extras, setExtras] = useState<Record<string, string>>({})
  const load = (v: View) => {
    setView(v); setProjects(v.projects); setExtras({}); setVars(v.vars); setInstruction(v.instruction); setStepsText(pretty(v.steps))
  }
  useEffect(() => {
    api<View>(SETTINGS_ROUTE).then(load).catch((e) => setError(String(e instanceof Error ? e.message : e)))
  }, [])
  if (!view) return <div style={s.wrap} data-jira-settings><p style={s.lead}>{error || 'Загружаю…'}</p></div>

  const dirty = () => { setNote(''); setError('') }
  const addProject = (p: Project) => {
    const key = p.key.trim().toUpperCase()
    if (!key || projects.some((x) => pid(x) === key)) return
    setProjects([...projects, { key, name: p.name.trim() || key }]); dirty()
  }
  const fetchProjects = async () => {
    setBusy(true); setError('')
    try { setFound((await api<{ projects: Project[] }>(PROJECTS_ROUTE, { method: 'POST' })).projects) }
    catch (e) { setError(String(e instanceof Error ? e.message : e)) }
    finally { setBusy(false) }
  }
  const save = async () => {
    let steps: unknown
    try { steps = JSON.parse(stepsText) } catch (e) { setError(`Шаблон шагов — не JSON: ${(e as Error).message}`); return }
    setBusy(true); setError(''); setNote('')
    try {
      const pendingKey = newKey.trim().toUpperCase()
      let merged: Project[]
      try {
        merged = projects.map((p) => {
          const text = extras[pid(p)]
          if (text === undefined) return p
          const x = JSON.parse(text) as Partial<Project>
          return { key: p.key, name: p.name, ...(x.id ? { id: x.id } : {}), ...(x.vars ? { vars: x.vars } : {}), ...(x.epicFields ? { epicFields: x.epicFields } : {}), ...(x.storyFields ? { storyFields: x.storyFields } : {}) }
        })
      } catch (e) { setError(`Поля проекта — не JSON: ${(e as Error).message}`); return }
      const list = pendingKey && !merged.some((p) => pid(p) === pendingKey) ? [...merged, { key: pendingKey, name: newName.trim() || pendingKey }] : merged
      load(await api<View>(SETTINGS_ROUTE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projects: list, vars, instruction, steps }) }))
      setNewKey(''); setNewName(''); setNote('Сохранено')
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e))
    } finally { setBusy(false) }
  }
  const varNames = [...new Set([...Object.keys(view.defaults.vars), ...Object.keys(vars)])]

  return (
    <div style={s.wrap} data-jira-settings>
      <div>
        <h3 style={s.title}>Публикация в JIRA</h3>
        <p style={s.lead}>«Отгрузить в прод → JIRA» на странице БФТ: эпик в проекте команды, связь эпика с документом в Confluence,
          история «Проработка БФТ-требований» в эпике и её закрытие. Шаги выполняет Temporal по шаблону ниже, без модели.
          Всё про конкретную JIRA — здесь: перенос коробки на другую систему — правка этих настроек.</p>
      </div>

      <div>
        <h3 style={s.h3}>Подключение к JIRA MCP</h3>
        {view.connected
          ? <p style={s.ok} data-jira-connected>Токен подключения задан. Проверить связь — кнопка «Проверить связь» ниже.</p>
          : <p style={s.warn} data-jira-connected="no">Не настроено: задайте «Токен JIRA MCP» ниже (адрес — в «Дополнительно», пусто — шлюз записи на этом сервере).
              Шлюз записи ставит harness/deploy/install-sources-gateway.sh --jira-write. Пока подключения нет, заводить в JIRA нельзя.</p>}
        {props.token}
      </div>

      <div>
        <h3 style={s.h3}>Проекты команды</h3>
        <p style={s.lead}>Из них пользователь выбирает команду при заведении эпика. «Поля» — своё у команды: id (когда у нескольких команд
          один проект: DEMO-LIVE), vars — свои значения переменных (storyType, closePrefer…), epicFields и storyFields — поля JIRA,
          которые выделяют команду в проекте ({'{"customfield_12345": {"value": "Alpha"}}'}): они уходят в эпик и в историю.</p>
        {projects.length === 0 && <p style={s.lead}>Проектов нет — без них заводить в JIRA нельзя.</p>}
        {projects.map((p) => (
          <div key={pid(p)} data-jira-project={pid(p)}>
            <div style={s.item}>
              <b style={{ minWidth: 90 }}>{p.key}</b><span style={{ flex: 1 }}>{p.name}{p.id ? ` · ${p.id}` : ''}
                {(p.epicFields || p.storyFields || p.vars) ? <small style={{ opacity: 0.6 }}> · свои поля</small> : null}</span>
              <button type="button" style={s.ghost} data-jira-project-extras
                onClick={() => { const k = pid(p); const next = { ...extras }; if (next[k] === undefined) next[k] = extrasOf(p); else delete next[k]; setExtras(next) }}>Поля</button>
              <button type="button" style={s.ghost} onClick={() => { setProjects(projects.filter((x) => pid(x) !== pid(p))); dirty() }}>Убрать</button>
            </div>
            {extras[pid(p)] !== undefined && (
              <textarea style={{ ...s.area, minHeight: 150, marginBottom: 8 }} spellCheck={false} value={extras[pid(p)]}
                onChange={(e) => { setExtras({ ...extras, [pid(p)]: e.target.value }); dirty() }} />
            )}
          </div>
        ))}
        <div style={{ ...s.row, marginTop: 8 }}>
          <input style={{ ...s.input, maxWidth: 140 }} placeholder="Ключ (DEMO)" value={newKey} onChange={(e) => setNewKey(e.target.value)} data-jira-new-key />
          <input style={s.input} placeholder="Название (необязательно)" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button type="button" style={s.button} onClick={() => { addProject({ key: newKey, name: newName }); setNewKey(''); setNewName('') }}>Добавить</button>
          <button type="button" style={s.button} disabled={busy || !view.connected} onClick={() => void fetchProjects()} data-jira-fetch-projects>Загрузить из JIRA</button>
        </div>
        {found && (
          <div style={{ marginTop: 8, maxHeight: 220, overflowY: 'auto', border: `1px solid ${line}`, borderRadius: 8, padding: '4px 10px' }}>
            {found.length === 0 && <p style={s.lead}>Подключение не видит ни одного проекта.</p>}
            {found.map((p) => (
              <label key={p.key} style={{ ...s.item, cursor: 'pointer' }}>
                <input type="checkbox" checked={projects.some((x) => pid(x) === p.key)}
                  onChange={(e) => { if (e.target.checked) addProject(p); else { setProjects(projects.filter((x) => pid(x) !== p.key)); dirty() } }} />
                <b style={{ minWidth: 90 }}>{p.key}</b><span>{p.name}</span>
              </label>
            ))}
          </div>
        )}
      </div>

      <div>
        <h3 style={s.h3}>Переменные шаблона</h3>
        <p style={s.lead}>Подставляются в шаги как {'{{имя}}'}. Ещё доступны: project, projectName, taskId, slug, requestTitle, confluenceUrl, confluenceTitle и то, что запомнили прошлые шаги (epicKey, storyKey); {'{{@epicFields}} / {{@storyFields}}'} — поля команды.</p>
        {varNames.map((name) => (
          <div key={name} style={s.item}>
            <span style={s.label}>{VAR_LABELS[name] ?? name} <code style={{ opacity: 0.6 }}>{name}</code></span>
            <input style={s.input} value={vars[name] ?? ''} onChange={(e) => { setVars({ ...vars, [name]: e.target.value }); dirty() }} data-jira-var={name} />
          </div>
        ))}
      </div>

      <div>
        <h3 style={s.h3}>Инструкция: что и в какой последовательности</h3>
        <textarea style={{ ...s.area, minHeight: 110, font: 'inherit', fontSize: 13 }} value={instruction} onChange={(e) => { setInstruction(e.target.value); dirty() }} data-jira-instruction />
      </div>

      <details data-jira-advanced>
        <summary style={s.summary}>Дополнительно: адрес MCP и шаблон шагов</summary>
        {props.advanced}
        <h3 style={s.h3}>Шаблон шагов (JIRA MCP)</h3>
        <p style={s.lead}>Каждый шаг — вызов инструмента: tool, args (с подстановками), save — что запомнить из ответа (путь в JSON),
          pick — выбрать элемент списка (например, переход по имени). Разрешены только инструменты заведения эпика.</p>
        <textarea style={{ ...s.area, minHeight: 320 }} spellCheck={false} value={stepsText} onChange={(e) => { setStepsText(e.target.value); dirty() }} data-jira-steps />
        <div style={{ ...s.row, marginTop: 6 }}>
          <button type="button" style={s.ghost} onClick={() => { setStepsText(pretty(view.defaults.steps)); setInstruction(view.defaults.instruction); dirty() }}>Вернуть шаблон по умолчанию</button>
        </div>
      </details>

      <div style={s.row}>
        <button type="button" style={s.button} disabled={busy} onClick={() => void save()} data-jira-save>Сохранить</button>
        {note && <span style={s.ok}>{note}</span>}
        {view.changedAt && <span style={{ fontSize: 12, opacity: 0.6 }}>изменено {when(view.changedAt)}{view.by ? `, ${view.by}` : ''}</span>}
      </div>
      {error && <p style={s.bad} data-jira-error>{error}</p>}
    </div>
  )
}
