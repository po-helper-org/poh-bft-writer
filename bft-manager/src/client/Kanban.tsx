/**
 * Канбан воронки: колонки = статусы (`lanesOf`), пустые и финальные свёрнуты
 * в узкую полосу (`laneCollapsed`). Перенос карточки — перетаскиванием или
 * меню «⋯»; клик — детальная страница задачи.
 */
import { Fragment, useState, type DragEvent, type ReactElement } from 'react'
import { BFT_STATUSES, cardView, laneCollapsed, lanesOf, REQUEST_STATUSES, unassigned, type Board, type BoardKind, type Card, type PortalItem } from '../model.js'
import { IconChat, IconDoc } from './icons.js'
import { Avatar, CardMenu, statusTone } from './parts.js'

const DRAG_TYPE = 'text/bft-card'

function storedChoice(kind: BoardKind): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(`bft-manager.lanes.${kind}`) ?? '{}') as Record<string, boolean> } catch { return {} }
}

export function Kanban({ kind, board, match, portal, onOpen, onOpenLinked, onChat, onMove }: {
  kind: BoardKind
  board: Board
  match(card: Card): boolean
  portal: ReadonlyMap<number, PortalItem>
  onOpen(card: Card): void
  /** Клик по связи карточки: БФТ запроса — на «Доске БФТ». */
  onOpenLinked(kind: BoardKind, id: number): void
  onChat(card: Card): void
  onMove(card: Card, status: string): void
}): ReactElement {
  const [over, setOver] = useState<number | null>(null)
  const [dragging, setDragging] = useState<number | null>(null)
  const [choice, setChoiceState] = useState(() => storedChoice(kind))
  const setChoice = (title: string, collapsed: boolean) => {
    const next = { ...choice, [title]: collapsed }
    setChoiceState(next)
    try { localStorage.setItem(`bft-manager.lanes.${kind}`, JSON.stringify(next)) } catch { /* не запомнится — не беда */ }
  }

  const lanes = lanesOf(board, match)
  const cards = new Map(board.columns.flatMap((c) => c.cards.map((card) => [card.id, card] as const)))
  const statuses = board.columns.length ? board.columns.map((c) => c.title) : kind === 'bft' ? BFT_STATUSES : REQUEST_STATUSES
  const filtering = lanes.some((l) => l.cards.length !== l.total)
  // Итоговые колонки — за чертой «Итог»: рабочая часть воронки отделена от результата.
  const firstFinal = lanes.findIndex((l) => l.final)

  const drop = (status: string) => (e: DragEvent) => {
    e.preventDefault()
    setOver(null)
    setDragging(null)
    const card = cards.get(Number(e.dataTransfer.getData(DRAG_TYPE)))
    if (card && card.status !== status) onMove(card, status)
  }
  const dropProps = (lane: { bucketId: number; title: string }) => ({
    onDragOver: (e: DragEvent) => { if (dragging !== null) { e.preventDefault(); setOver(lane.bucketId) } },
    onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setOver((v) => (v === lane.bucketId ? null : v)) },
    onDrop: drop(lane.title),
  })

  return (
    <div className="bm-board" data-bft-board={kind} data-dragging={dragging !== null ? '' : undefined}>
      {lanes.map((lane, index) => (
        <Fragment key={lane.bucketId}>
          {index === firstFinal && index > 0 ? <div className="bm-lane-sep" aria-hidden><span>Итог</span></div> : null}
          {renderLane(lane)}
        </Fragment>
      ))}
    </div>
  )

  function renderLane(lane: (typeof lanes)[number]): ReactElement {
        // Поиск нашёл что-то в свёрнутой колонке — раскрываем, иначе находку не видно.
        const collapsed = laneCollapsed(lane, choice) && !(filtering && lane.cards.length > 0 && choice[lane.title] !== true)
        const tone = statusTone(lane.title)
        const count = lane.cards.length === lane.total ? String(lane.total) : `${lane.cards.length} из ${lane.total}`
        if (collapsed) {
          return (
            <section
              key={lane.bucketId}
              className={`bm-lane bm-lane--collapsed${over === lane.bucketId ? ' bm-drop' : ''}`}
              data-column={lane.title}
              data-tone={lane.total ? tone : 'neutral'}
              data-empty={lane.total ? undefined : ''}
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
            className={`bm-lane${over === lane.bucketId ? ' bm-drop' : ''}${lane.final ? ' bm-lane--final' : ''}`}
            data-column={lane.title}
            data-tone={tone}
            {...dropProps(lane)}
          >
            <header className="bm-lane-head">
              <span className="bm-dot" />
              <span className="bm-lane-title" title={lane.title}>{lane.title}</span>
              <span className="bm-lane-count">{count}</span>
              <button type="button" className="bm-lane-fold" onClick={() => setChoice(lane.title, true)} title="Свернуть колонку" aria-expanded>
                <span aria-hidden>‹</span>
              </button>
            </header>
            <div className="bm-lane-body">
              {lane.cards.map((card) => (
                <KanbanCard
                  key={card.id}
                  kind={kind}
                  card={card}
                  portal={portal.get(card.id)}
                  statuses={statuses}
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
              {lane.cards.length === 0 ? <div className="bm-lane-empty">{lane.total ? 'Нет совпадений' : 'Пусто'}</div> : null}
            </div>
          </section>
        )
  }
}

function KanbanCard({ kind, card, portal, statuses, dragging, onDragStart, onDragEnd, onOpen, onOpenLinked, onChat, onMove }: {
  kind: BoardKind
  card: Card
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
  return (
    <article
      className={`bm-card${dragging ? ' bm-card--dragging' : ''}`}
      data-card={card.id}
      data-tone={view.sla?.tone ?? 'neutral'}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen() }}
      tabIndex={0}
      role="button"
      aria-label={`#${card.id} ${title}`}
      title={`В статусе «${card.status}» ${view.age}. Перетащите карточку, чтобы сменить статус`}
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
        {view.sla ? <span className="bm-sla" data-tone={view.sla.tone} title={view.sla.tone === 'danger' ? 'Просрочено по норме статуса' : 'Подходит к сроку статуса'}>{view.sla.label}</span> : null}
        <CardMenu
          statuses={statuses}
          current={card.status}
          extra={[{ id: 'open', label: 'Открыть карточку' }, { id: 'chat', label: 'Открыть чат заявки', icon: <IconChat size={16} /> }]}
          onExtra={(id) => (id === 'chat' ? onChat() : onOpen())}
          onSelect={onMove}
        />
      </div>
      <div className="bm-card-title">{title}</div>
      {view.stage || link || view.hasHtml ? (
        <div className="bm-card-foot">
          {view.stage ? <span className="bm-card-stage" data-mine={view.stage.mine ? '' : undefined} title={view.stage.mine ? 'Ход за вами' : 'Стадия документа в портале'}>{view.stage.text}</span> : <span className="bm-spacer" />}
          {link?.kind === 'bft' ? (
            <button type="button" className="bm-chip bm-chip--bft" title="Открыть проработку на «Доске БФТ»" onClick={(e) => { e.stopPropagation(); onOpenLinked('bft', link.id) }}>
              <IconDoc size={12} />{link.text}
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
