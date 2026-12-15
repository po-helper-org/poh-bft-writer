import { createRequirementCache, RequirementsSidebar } from './RequirementsSidebar.js'
/**
 * «Управление БФТ» — страница PO (ADR-0009).
 *
 *  - BftMenu — кнопка-меню главной: «Новая заявка» / «Управление БФТ» / «Доступ для ИИ-агентов»
 *    (личные токены MCP, ADR-0023).
 *  - «Классификация» (#bft/classify, ADR-0033) — первая воронка: Inbox → «В мою команду» / «Не моя зона»
 *    (Classify.tsx); «В мою команду» заводит проработку БФТ на старте воронки «Проработка БФТ».
 *  - «Проработка БФТ» — единый канбан заявок и их документов.
 *  - Клик по карточке — детальная страница задачи (Detail.tsx) со своим адресом.
 *  - Адреса: #bft, #bft/board — разделы; #bft/requests/12, #bft/board/40 — карточка (parseRoute).
 *
 * Компоненты — примитивы DSH UI; данные — узел bft-manager поверх REST Vikunja
 * и маршруты портала customer-form (заявки, хроника, входящие).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Button, Menu, Modal, SegmentedControl, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  ACCESS_PATH, ASSISTANT_PATH, boardRefreshMs, defaultSection, findCard, funnelLabel, menuAlign, openTarget, parseRoute, portalItemOf, routeHash, STATUS_NEEDS_ASSIGNEE,
  type Board, type BoardKind, type Card, type MoveRequest, type MoveResult, type Overview, type Person, type PortalItem, type RoleRequest, type Route, type Tab,
} from '../model.js'
import { Classify } from './Classify.js'
import type { GetChatSessions } from './SessionChat.js'
import { Detail } from './Detail.js'
import { IconBoard, IconChat, IconLink, IconMenu } from './icons.js'
import { AgentButton, FunnelDrawer, QuarterPlan } from './chrome.js'
import { buildFunnel, type FunnelCard } from '../funnel.js'
import { Kanban } from './Kanban.js'
import { PersonPicker } from './parts.js'
import { goPortal, loadPortalItems } from './portalApi.js'

export type Call = <T>(endpoint: string, payload?: unknown) => Promise<{ ok: true; value: T } | { ok: false; message: string }>

function useRoute(): [Route | null, (route: Route | null, replace?: boolean) => void] {
  const [route, setRoute] = useState<Route | null>(() => parseRoute(location.hash))
  useEffect(() => {
    const onHash = () => setRoute(parseRoute(location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const go = useCallback((next: Route | null, replace = false) => {
    const hash = routeHash(next)
    if (hash && replace) history.replaceState(null, '', hash) // вкладка детальной — без записи: «Назад» ведёт к доске
    else if (hash) { if (location.hash !== hash) location.hash = hash } // запись в историю: «Назад» браузера работает
    else history.replaceState(null, '', location.pathname + location.search) // без «#» в адресе
    setRoute(next)
  }, [])
  return [route, go]
}

export function BftManager({ call, getSessions }: { call: Call; getSessions: GetChatSessions }): ReactElement {
  const [route, go] = useRoute()
  const cache = useMemo(() => createRequirementCache(call), [call])
  useEffect(() => {
    // С доски можно перенести или отредактировать заявку. По возвращении нужен новый снимок.
    if (route) { cache.clear(); return }
    const warm = () => {
      if (document.documentElement.dataset.portalRole !== 'admin') return
      observer.disconnect()
      void cache.read().catch(() => {}) // при открытии панель повторит запрос и покажет ошибку
    }
    const observer = new MutationObserver(warm)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-portal-role'] })
    warm()
    return () => observer.disconnect()
  }, [cache, route])
  const [sidebar, setSidebar] = useState(false)
  useEffect(() => {
    const toggle = () => setSidebar(open => !open)
    window.addEventListener('bft-manager:requirements', toggle)
    return () => window.removeEventListener('bft-manager:requirements', toggle)
  }, [])
  useEffect(() => { if (route) setSidebar(false) }, [route])
  return (
    <>
      {route === null ? <BftMenu onOpen={() => setSidebar(true)} /> : null}
      {sidebar && !route && <RequirementsSidebar call={call} cache={cache} onClose={() => setSidebar(false)} />}
      {route !== null ? <BftPage getSessions={getSessions} call={call} route={route} go={go} /> : null}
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
    { id: 'bft', label: 'Управление требованиями', icon: <IconBoard size={16} /> },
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
          if (id === 'access') goPortal(ACCESS_PATH)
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

function BftPage({ call, route, go, getSessions }: { getSessions: GetChatSessions; call: Call; route: Route; go(route: Route | null, replace?: boolean): void }): ReactElement {
  const tab = route.tab
  const [load, setLoad] = useState<Load>({ phase: 'loading' })
  const [banner, setBanner] = useState('')
  const [cancelCard, setCancelCard] = useState<FunnelCard | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // Место в шапке для кнопок раздела («Классификация» ставит туда загрузку и разбор).
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null)

  // Заявки портала (taskId → заявка): чат, стадия документа, артефакты (ADR-0020).
  const [portal, setPortal] = useState<Map<number, PortalItem>>(() => new Map())
  const [portalLoaded, setPortalLoaded] = useState(false)
  const sessions = useMemo(() => new Map([...portal].map(([id, item]) => [id, item.sessionId] as const)), [portal])
  const openChat = useCallback((card: Pick<Card, 'id' | 'url' | 'links'>) => {
    const target = openTarget(card, sessions)
    if (target.kind === 'chat') goPortal(target.href)
    else if (target.kind === 'tracker') window.open(target.url, '_blank', 'noopener')
    else setBanner(`У задачи #${card.id} нет чата в портале: её завели не через диалог заказчика.`)
  }, [sessions])

  const refreshId = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++refreshId.current
    const [res, items] = await Promise.all([call<Overview>('bft-manager.overview'), loadPortalItems()])
    if (id !== refreshId.current) return
    if (items) { setPortal(items); setPortalLoaded(true) }
    if (res.ok) { setLoad({ phase: 'ready', data: res.value }); setBanner('') }
    else setLoad((prev) => prev.phase === 'ready' ? (setBanner(res.message), prev) : { phase: 'error', message: res.message })
  }, [call])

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
  const funnel = useMemo(() => data && buildFunnel(data, portal), [data, portal])
  const saveStage = async (card: FunnelCard, stage: string, reason?: string) => {
    const res = await call('bft-manager.stage', { taskId: card.id, stage, reason })
    if (res.ok) await refresh()
    return res
  }
  const moveStage = async (card: FunnelCard, stage: string) => {
    if (stage === card.status) return
    if (stage === 'CANCELED') { setCancelCard(card); return }
    const res = await saveStage(card, stage)
    if (!res.ok) setBanner(res.message)
  }
  const found = data && route.taskId !== undefined ? findCard(data, tab, route.taskId) : undefined
  const funnelCard = found && funnel?.byId.get(found.card.id)
  const quarter = tab === 'quarter'
  // Карточку открыли с доски этой страницы — «Назад» шагает по истории браузера (доска с прокруткой как была);
  // пришли по прямой ссылке — ведёт на доску раздела, а не прочь из портала.
  const fromBoard = useRef(false)
  const openCard = (k: BoardKind, id: number) => { fromBoard.current = true; go({ tab: k === 'bft' ? 'board' : 'requests', taskId: id }) }
  const back = () => {
    if (fromBoard.current) { fromBoard.current = false; history.back() }
    else go({ tab: tab === 'requests' ? 'board' : tab })
  }

  const classify = tab === 'classify'
  const counts: Partial<Record<Tab, number>> = funnel ? { board: funnel.total } : {}
  // Заявка, у которой уже есть проработка БФТ, открывается её карточкой: заявка — вкладка внутри.
  const openRequest = (id: number) => {
    const bft = data?.requests.columns.flatMap((c) => c.cards).find((c) => c.id === id)?.links[0]
    openCard(bft ? 'bft' : 'requests', bft?.id ?? id)
  }

  return (
    <div className="bm-page" data-bft-page={tab} data-bft-view={route.taskId !== undefined ? 'detail' : 'board'}>
      {route.taskId === undefined ? (
        <header className="bm-header">
          <button type="button" className="bm-hbtn bm-hbtn--icon" aria-label="Меню" aria-expanded={menuOpen} title="Управление БФТ: воронки" onClick={() => setMenuOpen(true)}><IconMenu size={18} /></button>
          <h1 className="bm-title">{funnelLabel(tab)}</h1>
          <span className="bm-spacer" />
          <span className="bm-header-actions" ref={setHeaderSlot} />
          <AgentButton onClick={() => goPortal(ASSISTANT_PATH)} title="Открыть помощника по БФТ" />
        </header>
      ) : null}
      {menuOpen ? (
        <FunnelDrawer
          current={tab}
          counts={counts}
          onClose={() => setMenuOpen(false)}
          onOpen={(t) => { setMenuOpen(false); go({ tab: t }) }}
          onNewRequest={() => { setMenuOpen(false); goPortal('/') }}
          onPortal={() => { setMenuOpen(false); go(null) }}
        />
      ) : null}
      {banner ? <div className="bm-banner" role="alert">{banner}<button type="button" className="bm-banner-x" onClick={() => setBanner('')} aria-label="Скрыть">×</button></div> : null}
      <div className="bm-body" id={`bm-panel-${tab}`}>
        {classify ? <Classify call={call} data={data ?? null} query="" slot={headerSlot} onOpenTask={openRequest} onOpenBft={(id) => openCard('bft', id)} onChanged={() => { void refresh() }} /> : null}
        {quarter ? <QuarterPlan /> : null}
        {load.phase === 'loading' && !classify && !quarter ? <BoardSkeleton /> : null}
        {load.phase === 'error' && !classify && !quarter ? <div className="bm-empty"><b>Не удалось загрузить доску</b><span>{load.message}</span><Button variant="outline" size="sm" onClick={() => { void refresh() }}>Повторить</Button></div> : null}
        {data && route.taskId !== undefined && !found ? (
          <div className="bm-empty"><b>Задача #{route.taskId} не найдена</b><span>Её могли перенести в другой проект или удалить.</span><Button variant="outline" size="sm" onClick={() => go({ tab: 'board' })}>К доске</Button></div>
        ) : null}
        {data && found && funnelCard ? (
          <Detail
            key={found.kind + ':' + found.card.id}
            getSessions={getSessions}
            funnelCard={funnelCard}
            onStage={(stage) => { void moveStage(funnelCard, stage) }}
            kind={found.kind}
            card={found.card}
            data={data}
            portal={portalItemOf(found.card, portal)}
            portalLoaded={portalLoaded}
            sessions={sessions}
            section={route.section ?? defaultSection(found.kind)}
            onSection={(section) => go({ tab, taskId: found.card.id, section }, true)}
            onDeleted={() => { go({ tab: 'board' }, true); void refresh() }}
            onBack={back}
            onOpenTask={openCard}
            onMove={(status) => requestMove(found.kind, found.card, status)}
            onRole={(role, personId) => { void setRole({ kind: found.kind, taskId: found.card.id, role, personId }) }}
          />
        ) : null}
        {funnel && route.taskId === undefined && !classify && !quarter ? (
          <Kanban
            funnel={funnel}
            portal={portal}
            onOpen={(card) => openCard(card.source, card.id)}
            onOpenLinked={openCard}
            onChat={openChat}
            onMove={(card, stage) => { void moveStage(card, stage) }}
          />
        ) : null}
      </div>
      {cancelCard && <CancelDialog card={cancelCard} onClose={() => setCancelCard(null)}
        onConfirm={async reason => {
          const res = await saveStage(cancelCard, 'CANCELED', reason)
          if (!res.ok) throw new Error(res.message)
          setCancelCard(null)
        }} />}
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

function CancelDialog({ card, onClose, onConfirm }: {
  card: FunnelCard
  onClose(): void
  onConfirm(reason?: string): Promise<void>
}): ReactElement {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    setBusy(true)
    setError('')
    try { await onConfirm(reason.trim() || undefined) }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setBusy(false) }
  }
  return <Modal open title="Отменить проработку?" description={`#${card.id} · ${card.title}`}
    closeLabel="Закрыть" onClose={() => { if (!busy) onClose() }} className="bm-modal"
    footer={<>
      <Button variant="ghost" disabled={busy} onClick={onClose}>Вернуться</Button>
      <Button variant="primary" disabled={busy} onClick={submit}>{busy ? 'Сохраняю…' : 'Перевести в CANCELED'}</Button>
    </>}>
    <label className="bm-field"><span>Причина отмены (необязательно)</span>
      <textarea rows={3} disabled={busy} value={reason} onChange={e => setReason(e.target.value)} placeholder="Например, неактуально или дубль заявки № …" />
    </label>
    {error && <p role="alert">{error}</p>}
  </Modal>
}

function BoardSkeleton(): ReactElement {
  return (
    <div className="bm-board" aria-busy="true" aria-label="Загружаю доску из Vikunja">
      {[3, 2, 4, 1, 2, 1].map((n, i) => (
        <section key={i} className="bm-lane bm-lane--skel">
          <header className="bm-lane-head"><span className="bm-skel" style={{ width: '50%' }} /></header>
          <div className="bm-lane-body">{Array.from({ length: n }, (_, j) => <div key={j} className="bm-card bm-card--skel"><span className="bm-skel" style={{ width: '30%' }} /><span className="bm-skel" /><span className="bm-skel" style={{ width: '70%' }} /></div>)}</div>
        </section>
      ))}
    </div>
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
