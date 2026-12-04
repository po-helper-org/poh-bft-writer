/**
 * Общие мелкие части страницы «Управление БФТ»: аватар, SLA, тон статуса,
 * меню смены статуса и выбор ответственного.
 */
import { useState, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { Button, Menu, Tag, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { ageLabel, slaTone, STATUS_NEEDS_ASSIGNEE, type Card, type Person } from '../model.js'
import { IconMore, IconUser } from './icons.js'

export function initials(name: string): string {
  return name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
}

/** Цвет аватара — от имени: один человек везде одного цвета. */
function hue(name: string): number {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

export function Avatar({ person, size = 20 }: { person: Person | null; size?: number }): ReactElement {
  if (!person) return <span className="bm-avatar bm-avatar--none" style={{ width: size, height: size }} title="Без ответственного" aria-label="Без ответственного" />
  return (
    <span className="bm-avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.42), ['--bm-hue' as string]: String(hue(person.name)) }} title={person.name} aria-label={person.name}>
      {initials(person.name)}
    </span>
  )
}

export function PersonLabel({ person }: { person: Person | null }): ReactElement {
  return person
    ? <span className="bm-person" title={person.name}><Avatar person={person} /><span>{person.name}</span></span>
    : <span className="bm-person bm-none"><Avatar person={null} /><span>Без ответственного</span></span>
}

/** Сколько висит в статусе: тон по SLA, «≥» — если точного момента нет. */
export function SlaBadge({ card }: { card: Card }): ReactElement {
  const tone = slaTone(card.status, card.since)
  const age = `${card.sinceExact ? '' : '≥ '}${ageLabel(card.since)}`
  return (
    <span className="bm-sla" data-tone={tone} title={`В статусе «${card.status}» с ${new Date(card.since).toLocaleString('ru-RU')}${card.sinceExact ? '' : ' (не позже)'}`}>
      {age}
    </span>
  )
}

export type StatusTone = 'neutral' | 'info' | 'success' | 'danger' | 'warning'

export function statusTone(status: string): StatusTone {
  if (status.startsWith('Отмен')) return 'danger'
  if (status.startsWith('В работу') || status === 'Утвержден заказчиком') return 'success'
  if (status === 'Создан' || status === 'Backlog') return 'neutral'
  if (status === STATUS_NEEDS_ASSIGNEE || status === 'Ожидает согласования') return 'warning'
  return 'info'
}

export function StatusTag({ status }: { status: string }): ReactElement {
  return <Tag tone={statusTone(status)}>{status}</Tag>
}

/** Меню карточки: открыть, чат, перевести в статус. */
export function CardMenu({ statuses, current, extra = [], onSelect, onExtra, anchor }: {
  statuses: readonly string[]
  current: string
  extra?: MenuEntry[]
  onSelect(status: string): void
  onExtra?(id: string): void
  anchor?(toggle: () => void): ReactNode
}): ReactElement {
  const [open, setOpen] = useState(false)
  const toggle = () => setOpen((v) => !v)
  const items: MenuEntry[] = [
    ...extra,
    ...(extra.length ? [{ type: 'separator' as const, id: 'sep' }] : []),
    { type: 'label', id: 'h', text: 'Перевести в статус' },
    ...statuses.map((s) => ({ id: `status:${s}`, label: s, disabled: s === current })),
  ]
  return (
    <span className="bm-menu" onClick={(e: MouseEvent) => e.stopPropagation()} onMouseDown={(e: MouseEvent) => e.stopPropagation()}>
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        align="end"
        items={items}
        selectedId={`status:${current}`}
        selection="check"
        onSelect={(id) => {
          setOpen(false)
          if (id.startsWith('status:')) onSelect(id.slice(7))
          else onExtra?.(id)
        }}
        anchor={anchor ? anchor(toggle) : <Button variant="ghost" size="sm" icon={<IconMore size={16} />} aria-label="Действия" title="Действия" onClick={toggle} />}
      />
    </span>
  )
}

/**
 * Выбор человека (роли детальной страницы, окно «Ожидает PO»). current — кого показать,
 * если его нет среди людей проекта (ушёл из проекта, а отметка роли осталась); onClear — пункт «Снять».
 */
export function PersonPicker({ people, value, current, onChange, onClear, placeholder = 'Выберите ответственного', className }: {
  people: Person[]
  value: number | undefined
  current?: Person | null
  onChange(id: number): void
  onClear?(): void
  placeholder?: string
  className?: string
}): ReactElement {
  const [open, setOpen] = useState(false)
  const person = people.find((p) => p.id === value) ?? current ?? undefined
  const items: MenuEntry[] = [
    ...people.map((p) => ({ id: String(p.id), label: p.name, icon: <Avatar person={p} /> })),
    ...(onClear && person ? [{ type: 'separator' as const, id: 'sep' }, { id: 'clear', label: 'Снять' }] : []),
  ]
  return (
    <Menu
      open={open}
      onClose={() => setOpen(false)}
      align="start"
      items={items}
      selectedId={value ? String(value) : undefined}
      selection="check"
      onSelect={(id) => { setOpen(false); if (id === 'clear') onClear?.(); else onChange(Number(id)) }}
      anchor={(
        <Button variant="outline" size="sm" className={className} icon={person ? <Avatar person={person} size={18} /> : <IconUser size={14} />} onClick={() => setOpen((v) => !v)}>
          {person?.name ?? placeholder}
        </Button>
      )}
    />
  )
}
