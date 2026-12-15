import { useState, type DragEvent, type ReactElement } from 'react'
import { cardView, unassigned, type BoardKind, type Card, type PortalItem } from '../model.js'
import { moveChoices, STAGE_HINT, type Funnel, type FunnelCard } from '../funnel.js'
import { IconChat, IconDoc } from './icons.js'
import { Avatar, CardMenu, statusTone } from './parts.js'

const DRAG_TYPE = 'text/bft-card'

function storedChoice(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem('bft-manager.lanes.funnel') ?? '{}') as Record<string, boolean> } catch { return {} }
}

export function Kanban({ funnel, portal, onOpen, onOpenLinked, onChat, onMove }: {
  funnel: Funnel
  portal: ReadonlyMap<number, PortalItem>
  onOpen(card: FunnelCard): void
  /** Клик по связи карточки: БФТ запроса — на «Доске БФТ». */
  onOpenLinked(kind: BoardKind, id: number): void
  onChat(card: Card): void
  onMove(card: FunnelCard, status: string): void
}): ReactElement {
  const [over, setOver] = useState<number | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)
  const [choice, setChoiceState] = useState(storedChoice)
  const setChoice = (title: string, collapsed: boolean) => {
    const next = { ...choice, [title]: collapsed }
    setChoiceState(next)
    try { localStorage.setItem('bft-manager.lanes.funnel', JSON.stringify(next)) } catch { /* не запомнится — не беда */ }
  }

  const drop = (status: string) => (e: DragEvent) => {
    e.preventDefault()
    setOver(null)
    setDragging(null)
    const card = funnel.byId.get(Number(e.dataTransfer.getData(DRAG_TYPE)))
    if (card && card.status !== status) onMove(card, status)
  }
  const dropProps = (lane: { bucketId: number; title: string }) => ({
    onDragOver: (e: DragEvent) => { if (dragging !== null) { e.preventDefault(); setOver(lane.bucketId) } },
    onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver((v) => (v === lane.bucketId ? null : v)) },
    onDrop: drop(lane.title),
  })

  return (
    <div className="bm-board" data-bft-board="funnel" data-dragging={dragging !== null ? '' : undefined}>
      {funnel.columns.map(renderLane)}
    </div>
  )

  function renderLane(lane: Funnel['columns'][number]): ReactElement {
    const collapsed = choice[lane.title] ?? false
    const tone = statusTone(lane.title)
    const count = lane.cards.length
    if (collapsed) {
      return (
        <section
          key={lane.bucketId}
          className={`bm-lane bm-lane--collapsed${over === lane.bucketId ? ' bm-drop' : ''}`}
          data-column={lane.title}
          data-tone={count ? tone : 'neutral'}
          data-empty={count ? undefined : ''}
          {...dropProps(lane)}
        >
          <button type="button" className="bm-lane-strip" onClick={() => setChoice(lane.title, false)} title={`Развернуть «${lane.title}»`} aria-expanded={false}>
            <span className="bm-dot" />
            <span className="bm-lane-count">{count}</span>
            <span className="bm-lane-vtitle">{lane.title}</span>
          </button>
        </section>
      )
    }
    return (
      <section
        key={lane.bucketId}
        className={`bm-lane${over === lane.bucketId ? ' bm-drop' : ''}${lane.title === 'PUBLISHED' ? ' bm-lane--final' : ''}`}
        data-column={lane.title}
        data-tone={tone}
        {...dropProps(lane)}
      >
        <header className="bm-lane-head">
          <span className="bm-dot" />
          <span className="bm-lane-title" title={STAGE_HINT[lane.title]}>{lane.title}</span>
          <span className="bm-lane-count">{count}</span>
          <button type="button" className="bm-lane-fold" onClick={() => setChoice(lane.title, true)} title="Свернуть колонку" aria-expanded>
            <span aria-hidden>‹</span>
          </button>
        </header>
        <div className="bm-lane-body">
          {lane.cards.map((card) => (
            <KanbanCard
              key={card.id}
              kind={card.source}
              card={card}
              portal={portal.get(card.id)}
              statuses={moveChoices(card)}
              dragging={dragging === card.id}
              onDragStart={(e) => {
                e.dataTransfer.setData(DRAG_TYPE, String(card.id))
                e.dataTransfer.effectAllowed = 'move'
                setDragging(card.id)
              }}
              onDragEnd={() => { setDragging(null); setOver(null) }}
              onOpen={() => onOpen(card)}
              onOpenLinked={onOpenLinked}
              onChat={() => onChat(card)}
              onMove={(status) => onMove(card, status)}
            />
          ))}
          {lane.cards.length === 0 ? <div className="bm-lane-empty">Пусто</div> : null}
        </div>
      </section>
    )
  }
}

function KanbanCard({ kind, card, portal, statuses, dragging, onDragStart, onDragEnd, onOpen, onOpenLinked, onChat, onMove }: {
  kind: BoardKind
  card: FunnelCard
  portal: PortalItem | undefined
  statuses: readonly string[]
  dragging: boolean
  onDragStart(e: DragEvent): void
  onDragEnd(): void
  onOpen(): void
  onOpenLinked(kind: BoardKind, id: number): void
  onChat(): void
  onMove(status: string): void
}): ReactElement {
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  // Что показать — решает модель (cardView): SLA — только при внимании или просрочке,
  // роли — только назначенные, связь с БФТ — когда она есть или её уже не хватает.
  const view = cardView(kind, card, portal)
  const link = view.link
  const sla = card.stageSince ? view.sla : undefined
  return (
    <article
      className={`bm-card${dragging ? ' bm-card--dragging' : ''}`}
      data-card={card.id}
      data-tone={sla?.tone ?? 'neutral'}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen() }}
      tabIndex={0}
      role="button"
      aria-label={`#${card.id} ${title}`}
      title={`Этап ${card.status}. Перетащите карточку, чтобы сменить статус`}
    >
      <div className="bm-card-top">
        <span className="bm-card-id">#{card.id}</span>
        <span className="bm-spacer" />
        {view.roles.length ? (
          <span className="bm-faces" aria-label={view.roles.map((r) => `${r.role.label}: ${r.person.name}`).join(', ')}>
            {view.roles.map((r) => (
              <span key={r.role.key} className="bm-face" data-role={r.role.key} title={`${r.role.label}: ${r.person.name}`}>
                <Avatar person={r.person} size={18} />
              </span>
            ))}
          </span>
        ) : unassigned(card) ? <Avatar person={null} size={16} /> : null}
        {sla ? <span className="bm-sla" data-tone={sla.tone} title="Время на этапе">{sla.label}</span> : null}
        <CardMenu
          statuses={statuses}
          current={card.status}
          extra={[{ id: 'open', label: 'Открыть карточку' }, { id: 'chat', label: 'Открыть чат заявки', icon: <IconChat size={16} /> }]}
          onExtra={(id) => (id === 'chat' ? onChat() : onOpen())}
          onSelect={onMove}
        />
      </div>
      <div className="bm-card-title">{title}</div>
      {card.status === 'CANCELED' && card.funnelMark?.reason && <div className="bm-card-reason" title={card.funnelMark.reason}>{card.funnelMark.reason}</div>}
      {view.stage || link || view.hasHtml ? (
        <div className="bm-card-foot">
          {view.stage ? <span className="bm-card-stage" data-mine={view.stage.mine ? '' : undefined} title={view.stage.mine ? 'Ход за вами' : 'Стадия документа в портале'}>{view.stage.text}</span> : <span className="bm-spacer" />}
          {link?.kind === 'bft' ? (
            <button type="button" className="bm-chip bm-chip--bft" title="Открыть проработку на «Доске БФТ»" onClick={(e) => { e.stopPropagation(); onOpenLinked('bft', link.id) }}>
              <IconDoc size={12} />БФТ #{link.id}
            </button>
          ) : link?.kind === 'doc' ? (
            // Задачи проработки нет, а документ есть — его состояние (связанные документы заявки).
            <span className="bm-chip bm-chip--bft" data-bft-chip="doc" title={link.title}><IconDoc size={12} />{link.text}</span>
          ) : link ? <span className={`bm-chip${link.kind === 'missing' ? ' bm-chip--missing' : ''}`} title={link.kind === 'missing' ? 'Статус дальше «Ожидает PO», а ни задачи проработки, ни документа БФТ нет' : card.links.map((l) => `#${l.id} ${l.title}`).join('\n')}>{link.text}</span> : null}
          {view.hasHtml ? <span className="bm-chip bm-chip--bft" title="Приложен .html-шаблон БФТ"><IconDoc size={12} />.html</span> : null}
        </div>
      ) : null}
    </article>
  )
}
