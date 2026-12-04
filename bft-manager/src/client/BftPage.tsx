/**
 * «Управление БФТ» — страница PO (ADR-0009).
 *
 *  - BftMenu — кнопка-меню главной: «Новая заявка» / «Управление БФТ» / «Доступ для ИИ-агентов»
 *    (личные токены MCP, ADR-0023).
 *  - Обе воронки — канбан (Kanban.tsx): колонки = статусы, пустые и финальные свёрнуты;
 *    перенос карточки перетаскиванием или меню «⋯».
 *  - Клик по карточке — детальная страница задачи (Detail.tsx) со своим адресом.
 *  - Адреса: #bft, #bft/board — разделы; #bft/requests/12, #bft/board/40 — карточка (parseRoute).
 *  - «Классификация» (#bft/classify, ADR-0033) — воронка инициатив из источников (Classify.tsx).
 *
 * Компоненты — примитивы DSH UI; данные — узел bft-manager поверх REST Vikunja
 * и маршруты портала customer-form (заявки, хроника, входящие).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Button, Input, Menu, Modal, SegmentedControl, SegmentedTabs, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  ACCESS_PATH, boardRefreshMs, boardStats, findCard, menuAlign, openTarget, parseRoute, portalItemOf, portalItemsOf, routeHash, STATUS_NEEDS_ASSIGNEE,
  type Board, type BoardKind, type Card, type MoveRequest, type MoveResult, type Overview, type Person, type PortalItem, type RoleRequest, type Route, type Tab,
} from '../model.js'
import { Classify } from './Classify.js'
import { Detail } from './Detail.js'
import { IconBack, IconBoard, IconChat, IconExternal, IconLink, IconMenu, IconRefresh, IconSearch, IconUser } from './icons.js'
import { Kanban } from './Kanban.js'
import { Avatar, PersonPicker } from './parts.js'

export type Call = <T>(endpoint: string, payload?: unknown) => Promise<{ ok: true; value: T } | { ok: false; message: string }>

function useRoute(): [Route | null, (route: Route | null) => void] {
  const [route, setRoute] = useState<Route | null>(() => parseRoute(location.hash))
  useEffect(() => {
    const onHash = () => setRoute(parseRoute(location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const go = useCallback((next: Route | null) => {
    const hash = routeHash(next)
    if (hash) { if (location.hash !== hash) location.hash = hash } // запись в историю: «Назад» браузера работает
    else history.replaceState(null, '', location.pathname + location.search) // без «#» в адресе
    setRoute(next)
  }, [])
  return [route, go]
}

/** Фильтр «Ответственный» помнит браузер: PO открывает страницу сразу со своими задачами. */
const OWNER_KEY = 'bft-manager.owner'
function storedOwner(): string {
  try { return localStorage.getItem(OWNER_KEY) ?? 'all' } catch { return 'all' }
}

export function BftManager({ call }: { call: Call }): ReactElement {
  const [route, go] = useRoute()
  return (
    <>
      {route === null ? <BftMenu onOpen={() => go({ tab: 'requests' })} /> : null}
      {route !== null ? <BftPage call={call} route={route} go={go} /> : null}
    </>
  )
}

function BftMenu({ onOpen }: { onOpen(): void }): ReactElement {
  const [open, setOpen] = useState(false)
  // Администратору кнопка стоит у правого края (styles.ts): меню, выровненное по её левому краю,
  // уходит за экран — ему выравниваем по правому. Роль портал ставит после загрузки, поэтому читаем при открытии.
  const [align, setAlign] = useState<'start' | 'end'>('start')
  const items: MenuEntry[] = [
    { id: 'chat', label: 'Новая заявка', icon: <IconChat size={16} /> },
    { id: 'bft', label: 'Управление БФТ', icon: <IconBoard size={16} /> },
    { id: 'access', label: 'Доступ для ИИ-агентов', icon: <IconLink size={16} /> },
  ]
  return (
    <div className="bm-trigger" data-bft-menu>
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        align={align}
        items={items}
        onSelect={(id) => {
          setOpen(false)
          if (id === 'bft') onOpen()
          // Страница портала (customer-form), не вкладка dsh: личные токены MCP.
          if (id === 'access') location.assign(new URL(ACCESS_PATH, document.baseURI).toString())
        }}
        anchor={<Button
          variant="toolbar" size="sm" aria-label="Меню" title="Меню: новая заявка, управление БФТ, доступ для ИИ-агентов" onClick={() => {
            setAlign(menuAlign(document.documentElement.dataset['portalRole']))
            setOpen((v) => !v)
          }}
          // Заказчику «Меню» стоит на месте кнопки сайдбара — иконка панели; администратору оно справа,
          // рядом с кнопкой правой панели dsh, — там иконка доски, чтобы не двоилось (styles.ts).
          icon={<><span className="bm-ico bm-ico--panel"><IconMenu size={16} /></span><span className="bm-ico bm-ico--board"><IconBoard size={16} /></span></>}
        />}
      />
    </div>
  )
}

type Load = { phase: 'loading' } | { phase: 'ready'; data: Overview } | { phase: 'error'; message: string }

interface Pending { card: Card; status: string }

function BftPage({ call, route, go }: { call: Call; route: Route; go(route: Route | null): void }): ReactElement {
  const tab = route.tab
  const [load, setLoad] = useState<Load>({ phase: 'loading' })
  const [banner, setBanner] = useState('')
  const [query, setQuery] = useState('')
  const [owner, setOwnerState] = useState(storedOwner)
  const [pending, setPending] = useState<Pending | null>(null)

  const setOwner = (value: string) => {
    setOwnerState(value)
    try { localStorage.setItem(OWNER_KEY, value) } catch { /* приватное окно — фильтр просто не запомнится */ }
  }

  // Заявки портала (taskId → заявка): чат, стадия документа, артефакты (ADR-0020).
  const [portal, setPortal] = useState<Map<number, PortalItem>>(() => new Map())
  const sessions = useMemo(() => new Map([...portal].map(([id, item]) => [id, item.sessionId] as const)), [portal])
  const loadPortal = useCallback(async () => {
    try {
      const res = await fetch(new URL('api/customer-form.bftList', document.baseURI), { cache: 'no-store' })
      if (res.ok) setPortal(portalItemsOf(await res.json()))
    } catch { /* портал не ответил — клик откроет Vikunja, как раньше */ }
  }, [])
  const openChat = useCallback((card: Pick<Card, 'id' | 'url' | 'links'>) => {
    const target = openTarget(card, sessions)
    if (target.kind === 'chat') location.assign(new URL(target.href, document.baseURI).toString())
    else if (target.kind === 'tracker') window.open(target.url, '_blank', 'noopener')
    else setBanner(`У задачи #${card.id} нет чата в портале: её завели не через диалог заказчика.`)
  }, [sessions])

  const refresh = useCallback(async () => {
    void loadPortal()
    const res = await call<Overview>('bft-manager.overview')
    if (res.ok) { setLoad({ phase: 'ready', data: res.value }); setBanner('') }
    else setLoad((prev) => prev.phase === 'ready' ? (setBanner(res.message), prev) : { phase: 'error', message: res.message })
  }, [call, loadPortal])

  const detailOpen = route.taskId !== undefined
  useEffect(() => {
    void refresh()
    // Статусы меняют и в UI Vikunja, и цикл заявки (публикация → «Оценка»): детальная страница — чаще.
    const timer = setInterval(() => { void refresh() }, boardRefreshMs(detailOpen))
    return () => clearInterval(timer)
  }, [refresh, detailOpen])

  const move = useCallback(async (req: MoveRequest): Promise<boolean> => {
    const res = await call<MoveResult>('bft-manager.move', req)
    if (!res.ok) { setBanner(res.message); return false }
    setBanner('')
    await refresh()
    return true
  }, [call, refresh])

  /** Роль заявки (ADR-0032): PO, техлид исполнения, аналитик БФТ — отметкой в трекере. */
  const setRole = useCallback(async (req: RoleRequest) => {
    const res = await call<unknown>('bft-manager.role', req)
    if (!res.ok) { setBanner(res.message); return }
    setBanner('')
    await refresh()
  }, [call, refresh])

  /** «Ожидает PO» — через окно (ответственный + проработка БФТ), остальное — сразу. */
  const requestMove = (kind: BoardKind, card: Card, status: string) => {
    if (card.status === status) return
    if (kind === 'requests' && status === STATUS_NEEDS_ASSIGNEE) setPending({ card, status })
    else void move({ kind, taskId: card.id, status })
  }

  const data = load.phase === 'ready' ? load.data : undefined
  const match = useMemo(() => cardFilter(query, owner), [query, owner])
  const ownerLabel = owner === 'all' ? 'Все' : owner === 'none' ? 'Без ответственного' : data?.people.find((p) => String(p.id) === owner)?.name ?? '…'
  const kind: BoardKind = tab === 'board' ? 'bft' : 'requests'
  const found = data && route.taskId !== undefined ? findCard(data, tab, route.taskId) : undefined
  // Карточку открыли с доски этой страницы — «Назад» шагает по истории браузера (доска с прокруткой как была);
  // пришли по прямой ссылке — ведёт на доску раздела, а не прочь из портала.
  const fromBoard = useRef(false)
  const openCard = (k: BoardKind, id: number) => { fromBoard.current = true; go({ tab: k === 'bft' ? 'board' : 'requests', taskId: id }) }
  const back = () => {
    if (fromBoard.current) { fromBoard.current = false; history.back() }
    else go({ tab })
  }

  const tabs = [
    { value: 'requests' as const, label: `Входящие запросы${data ? ` · ${countOf(data.requests)}` : ''}`, id: 'bm-tab-requests', panelId: 'bm-panel-requests' },
    { value: 'board' as const, label: `Доска БФТ${data ? ` · ${countOf(data.bft)}` : ''}`, id: 'bm-tab-board', panelId: 'bm-panel-board' },
    { value: 'classify' as const, label: 'Классификация', id: 'bm-tab-classify', panelId: 'bm-panel-classify' },
  ] as const
  const classify = tab === 'classify'
  const stats = data ? boardStats(data[kind]) : undefined
  const viewUrl = data?.[kind].viewUrl

  return (
    <div className="bm-page" data-bft-page={tab} data-bft-view={route.taskId !== undefined ? 'detail' : 'board'}>
      <header className="bm-header">
        <Button variant="ghost" size="sm" icon={<IconBack size={14} />} onClick={() => go(null)}>Новая заявка</Button>
        <h1 className="bm-title">Управление БФТ</h1>
        <SegmentedTabs items={tabs} value={tab} onChange={(t: Tab) => go({ tab: t })} label="Раздел" />
        <span className="bm-spacer" />
        {route.taskId === undefined ? (
          <div className="bm-tools">
            <Input className="bm-search" icon={<IconSearch size={14} />} placeholder="Название или #номер" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Поиск" />
            {classify ? null : <OwnerFilter people={data?.people ?? []} value={owner} label={ownerLabel} onChange={setOwner} />}
            {classify ? null : <Button variant="outline" size="sm" icon={<IconRefresh size={14} />} onClick={() => { void refresh() }} title="Обновить из Vikunja">Обновить</Button>}
            {viewUrl && !classify ? <Button variant="ghost" size="sm" icon={<IconExternal size={14} />} onClick={() => window.open(viewUrl, '_blank', 'noopener')}>Vikunja</Button> : null}
          </div>
        ) : (
          <div className="bm-tools">
            <Button variant="outline" size="sm" icon={<IconRefresh size={14} />} onClick={() => { void refresh() }} title="Обновить из Vikunja">Обновить</Button>
          </div>
        )}
      </header>
      {banner ? <div className="bm-banner" role="alert">{banner}<button type="button" className="bm-banner-x" onClick={() => setBanner('')} aria-label="Скрыть">×</button></div> : null}
      <div className="bm-body" id={classify ? 'bm-panel-classify' : tab === 'board' ? 'bm-panel-board' : 'bm-panel-requests'} role="tabpanel">
        {classify ? <Classify query={query} onOpenTask={(id) => openCard('requests', id)} /> : null}
        {load.phase === 'loading' && !classify ? <BoardSkeleton /> : null}
        {load.phase === 'error' && !classify ? <div className="bm-empty"><b>Не удалось загрузить доски</b><span>{load.message}</span><Button variant="outline" size="sm" onClick={() => { void refresh() }}>Повторить</Button></div> : null}
        {data && route.taskId !== undefined && !found ? (
          <div className="bm-empty"><b>Задача #{route.taskId} не найдена</b><span>Её могли перенести в другой проект или удалить.</span><Button variant="outline" size="sm" onClick={() => go({ tab })}>К доске</Button></div>
        ) : null}
        {data && found ? (
          <Detail
            key={found.card.id}
            kind={found.kind}
            card={found.card}
            data={data}
            portal={portalItemOf(found.card, portal)}
            sessions={sessions}
            onBack={back}
            onOpenTask={openCard}
            onMove={(status) => requestMove(found.kind, found.card, status)}
            onRole={(role, personId) => { void setRole({ kind: found.kind, taskId: found.card.id, role, personId }) }}
          />
        ) : null}
        {data && route.taskId === undefined && !classify ? (
          <div className="bm-boardwrap">
            {stats ? (
              <div className="bm-stats" aria-label="Сводка">
                <span><b>{stats.active}</b> в работе</span>
                {stats.overdue ? <span className="bm-stat" data-tone="danger"><b>{stats.overdue}</b> просрочено</span> : null}
                {stats.warning ? <span className="bm-stat" data-tone="warning"><b>{stats.warning}</b> требуют внимания</span> : null}
                {stats.unassigned ? <span className="bm-stat"><b>{stats.unassigned}</b> без ответственного</span> : null}
                <span className="bm-spacer" />
                <span className="bm-muted">Перетащите карточку, чтобы сменить статус</span>
              </div>
            ) : null}
            <Kanban
              key={kind}
              kind={kind}
              board={data[kind]}
              match={match}
              portal={portal}
              onOpen={(card) => openCard(kind, card.id)}
              onChat={openChat}
              onMove={(card, status) => requestMove(kind, card, status)}
            />
          </div>
        ) : null}
      </div>
      {pending && data ? (
        <AwaitPoDialog
          card={pending.card}
          people={data.people}
          bft={data.bft}
          onClose={() => setPending(null)}
          onConfirm={async (assigneeId, attachTo) => {
            const ok = await move({ kind: 'requests', taskId: pending.card.id, status: pending.status, assigneeId, attachTo })
            if (ok) setPending(null)
            return ok
          }}
        />
      ) : null}
    </div>
  )
}

function BoardSkeleton(): ReactElement {
  return (
    <div className="bm-board" aria-busy="true" aria-label="Загружаю доску из Vikunja">
      {[3, 2, 4, 1].map((n, i) => (
        <section key={i} className="bm-lane bm-lane--skel">
          <header className="bm-lane-head"><span className="bm-skel" style={{ width: '50%' }} /></header>
          <div className="bm-lane-body">{Array.from({ length: n }, (_, j) => <div key={j} className="bm-card bm-card--skel"><span className="bm-skel" style={{ width: '30%' }} /><span className="bm-skel" /><span className="bm-skel" style={{ width: '70%' }} /></div>)}</div>
        </section>
      ))}
    </div>
  )
}

function countOf(board: Board): number {
  return board.columns.reduce((sum, column) => sum + column.count, 0)
}

function cardFilter(query: string, owner: string): (card: Card) => boolean {
  const q = query.trim().toLowerCase().replace(/^#/, '')
  return (card) => {
    if (owner === 'none' && card.assignee) return false
    if (owner !== 'all' && owner !== 'none' && String(card.assignee?.id) !== owner) return false
    return !q || card.title.toLowerCase().includes(q) || String(card.id) === q
  }
}

function OwnerFilter({ people, value, label, onChange }: { people: Person[]; value: string; label: string; onChange(value: string): void }): ReactElement {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = [
    { id: 'all', label: 'Все' },
    { id: 'none', label: 'Без ответственного' },
    { type: 'separator', id: 'sep' },
    ...people.map((p) => ({ id: String(p.id), label: p.name, icon: <Avatar person={p} /> })),
  ]
  return (
    <Menu
      open={open}
      onClose={() => setOpen(false)}
      align="end"
      items={items}
      selectedId={value}
      selection="check"
      onSelect={(id) => { setOpen(false); onChange(id) }}
      anchor={<Button variant="outline" size="sm" icon={<IconUser size={14} />} onClick={() => setOpen((v) => !v)}>Ответственный: {label}</Button>}
    />
  )
}

/**
 * Переход запроса в «Ожидает PO»: ответственный обязателен; к запросу
 * прикрепляется проработка БФТ — новая или уже существующая (несколько
 * запросов → одно БФТ).
 */
function AwaitPoDialog({ card, people, bft, onClose, onConfirm }: {
  card: Card
  people: Person[]
  bft: Board
  onClose(): void
  onConfirm(assigneeId: number | undefined, attachTo: number | 'new' | undefined): Promise<boolean>
}): ReactElement {
  const linked = card.links[0]
  const [assignee, setAssignee] = useState<number | undefined>(card.assignee?.id)
  const [mode, setMode] = useState<'new' | 'existing'>(linked ? 'existing' : 'new')
  const candidates = bft.columns.filter((c) => !c.title.startsWith('Отмен')).flatMap((c) => c.cards)
  const [target, setTarget] = useState<number | undefined>(linked?.id)
  const [busy, setBusy] = useState(false)
  const [openBft, setOpenBft] = useState(false)
  const chosen = candidates.find((c) => c.id === target)
  const ready = !!assignee && (mode === 'new' || !!target) && !busy

  return (
    <Modal
      open
      onClose={onClose}
      title="Передать запрос PO"
      description={`#${card.id} «${card.title}» → «${STATUS_NEEDS_ASSIGNEE}». Ответственный обязателен; к запросу прикрепится задача «Проработка БФТ».`}
      closeLabel="Закрыть"
      className="bm-modal"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>Отмена</Button>
          <Button
            variant="primary"
            disabled={!ready}
            onClick={async () => {
              setBusy(true)
              const ok = await onConfirm(assignee === card.assignee?.id ? undefined : assignee, mode === 'new' ? (linked ? 'new' : undefined) : target)
              if (!ok) setBusy(false)
            }}
          >
            {busy ? 'Передаю…' : 'Передать PO'}
          </Button>
        </>
      )}
    >
      <label className="bm-field">
        <span>Ответственный исполнитель *</span>
        <PersonPicker people={people} value={assignee} onChange={setAssignee} className="bm-select" />
      </label>
      <div className="bm-field">
        <span>Проработка БФТ</span>
        <SegmentedControl
          id="bm-attach-mode"
          label="Проработка БФТ"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'new', label: linked ? 'Ещё одна проработка' : 'Новая проработка' },
            { value: 'existing', label: 'Прикрепить к существующему БФТ', disabled: candidates.length === 0 },
          ]}
        />
      </div>
      {mode === 'existing' ? (
        <label className="bm-field">
          <span>БФТ-требование</span>
          <Menu
            open={openBft}
            onClose={() => setOpenBft(false)}
            align="start"
            items={candidates.map((c) => ({ id: String(c.id), label: `#${c.id} ${c.title.replace(/^Проработка БФТ:\s*/, '')} · ${c.status}` }))}
            selectedId={target ? String(target) : undefined}
            selection="check"
            onSelect={(id) => { setOpenBft(false); setTarget(Number(id)) }}
            anchor={<Button variant="outline" className="bm-select" onClick={() => setOpenBft((v) => !v)}>{chosen ? `#${chosen.id} ${chosen.title.replace(/^Проработка БФТ:\s*/, '')}` : 'Выберите БФТ'}</Button>}
          />
        </label>
      ) : (
        <p className="bm-muted" style={{ margin: 0 }}>Будет заведена задача «Проработка БФТ: {card.title}» в колонке Backlog доски БФТ с тем же ответственным.</p>
      )}
    </Modal>
  )
}
