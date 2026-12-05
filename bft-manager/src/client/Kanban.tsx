/**
 * Канбан воронки: колонки = статусы (`lanesOf`), пустые и финальные свёрнуты
 * в узкую полосу (`laneCollapsed`). Перенос карточки — перетаскиванием или
 * меню «⋯»; клик — детальная страница задачи.
 */
import { useState, type DragEvent, type ReactElement } from 'react'
import { BFT_STATUSES, bftChipOf, laneCollapsed, lanesOf, REQUEST_STATUSES, roleSpec, slaTone, type Board, type BoardKind, type Card, type PortalItem } from '../model.js'
import { IconChat, IconDoc } from './icons.js'
import { Avatar, CardMenu, SlaBadge, statusTone } from './parts.js'

const DRAG_TYPE = 'text/bft-card'

function storedChoice(kind: BoardKind): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(`bft-manager.lanes.${kind}`) ?? '{}') as Record<string, boolean> } catch { return {} }
}

export function Kanban({ kind, board, match, portal, onOpen, onChat, onMove }: {
  kind: BoardKind
  board: Board
  match(card: Card): boolean
  portal: ReadonlyMap<number, PortalItem>
  onOpen(card: Card): void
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
      {lanes.map((lane) => {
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
              data-tone={tone}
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
                  onChat={() => onChat(card)}
                  onMove={(status) => onMove(card, status)}
                />
              ))}
              {lane.cards.length === 0 ? <div className="bm-lane-empty">{lane.total ? 'Нет совпадений' : 'Пусто'}</div> : null}
            </div>
          </section>
        )
      })}
    </div>
  )
}

/** «Анна Петрова» → «Анна П.»: в карточке хватает имени и инициала. */
function shortName(name: string): string {
  const [first, second] = name.split(/\s+/)
  return second ? `${first} ${second[0]}.` : name
}

function KanbanCard({ kind, card, portal, statuses, dragging, onDragStart, onDragEnd, onOpen, onChat, onMove }: {
  kind: BoardKind
  card: Card
  portal: PortalItem | undefined
  statuses: readonly string[]
  dragging: boolean
  onDragStart(e: DragEvent): void
  onDragEnd(): void
  onOpen(): void
  onChat(): void
  onMove(status: string): void
}): ReactElement {
  const title = card.title.replace(/^Проработка БФТ:\s*/, '')
  const chip = bftChipOf(kind === 'requests' ? card.links[0] : undefined, portal?.docs)
  return (
    <article
      className={`bm-card${dragging ? ' bm-card--dragging' : ''}`}
      data-card={card.id}
      data-tone={slaTone(card.status, card.since)}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen() }}
      tabIndex={0}
      role="button"
      aria-label={`#${card.id} ${title}`}
    >
      <div className="bm-card-top">
        <span className="bm-card-id">#{card.id}</span>
        <SlaBadge card={card} />
        <span className="bm-spacer" />
        <CardMenu
          statuses={statuses}
          current={card.status}
          extra={[{ id: 'open', label: 'Открыть карточку' }, { id: 'chat', label: 'Открыть чат заявки', icon: <IconChat size={16} /> }]}
          onExtra={(id) => (id === 'chat' ? onChat() : onOpen())}
          onSelect={onMove}
        />
      </div>
      <div className="bm-card-title">{title}</div>
      {portal?.stageLabel ? <div className="bm-card-stage" title="Стадия документа в портале">{portal.stageLabel}</div> : null}
      {card.roles.po || card.roles.techlead ? (
        <div className="bm-card-roles">
          {(['po', 'techlead'] as const).map((key) => {
            const person = card.roles[key]
            const spec = roleSpec(key)
            return person
              ? <span key={key} className="bm-role" data-role={key} title={`${spec.label}: ${person.name}`}><i>{spec.short}</i><Avatar person={person} size={18} /></span>
              : null
          })}
        </div>
      ) : null}
      <div className="bm-card-foot">
        {card.assignee
          ? <span className="bm-owner" title={`Аналитик БФТ: ${card.assignee.name}`}><Avatar person={card.assignee} /><span>{shortName(card.assignee.name)}</span></span>
          : <Avatar person={null} />}
        <span className="bm-spacer" />
        {kind === 'requests'
          ? chip.kind === 'none'
            ? <span className="bm-chip bm-chip--none" title={chip.title}>{chip.text}</span>
            // Задача проработки или (без неё) сам документ — «без БФТ» при готовом БФТ не пишем.
            : <span className="bm-chip bm-chip--bft" data-bft-chip={chip.kind} title={chip.title}><IconDoc size={12} />{chip.text}</span>
          : (
            <>
              {card.links.length ? <span className="bm-chip" title={card.links.map((l) => `#${l.id} ${l.title}`).join('\n')}>Запросов: {card.links.length}</span> : null}
              {card.hasHtml ? <span className="bm-chip bm-chip--bft" title="Приложен .html-шаблон БФТ"><IconDoc size={12} />.html</span> : null}
            </>
          )}
      </div>
    </article>
  )
}
