/**
 * Каркас «Управления БФТ» по целевым макетам (декабрь 2026): бесшовная шапка
 * (☰ + название воронки + «ИИ-агент»), меню ☰ «Управление БФТ» с воронками и
 * пустые состояния разделов, у которых ещё нет данных в портале
 * («Квартальный план», BPX, полная карта Blueprint).
 */
import { useEffect, type ReactElement, type ReactNode } from 'react'
import { FUNNELS, type Tab } from '../model.js'
import { IconBack, IconBoard, IconChat, IconDoc, IconExternal } from './icons.js'

/** Звёздочка ИИ-агента — та же, что у кнопки агента на странице полного БФТ (agent-page.ts). */
export const Spark = (): ReactElement => (
  <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 1l1.6 4.4L14 7l-4.4 1.6L8 13l-1.6-4.4L2 7l4.4-1.6z" /></svg>
)

/** Самолётик «Отправить» — отгрузка БФТ в Confluence и JIRA (панель страницы документа). */
export const IconSend = (): ReactElement => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d="M14.5 1.5L1.5 6.8l4.7 2L8.2 14.5l2.2-4.2zM6.2 8.8l8.3-7.3" /></svg>
)

export function AgentButton({ onClick, active, title }: { onClick(): void; active?: boolean; title?: string }): ReactElement {
  return (
    <button type="button" className="bm-hbtn" data-agent aria-label="ИИ-агент" aria-pressed={active ?? undefined} onClick={onClick} title={title ?? 'ИИ-агент'}>
      <span className="bm-spark"><Spark /></span><span className="bm-hbtn-label">ИИ-агент</span>
    </button>
  )
}

/** Квадратная кнопка шапки с иконкой; бейдж — число (например, открытых вопросов). */
export function IconButton({ label, onClick, active, badge, disabled, children }: { label: string; onClick?(): void; active?: boolean; badge?: number | undefined; disabled?: boolean; children: ReactNode }): ReactElement {
  return (
    <button type="button" className="bm-hbtn bm-hbtn--icon" aria-label={label} title={label} aria-pressed={active ?? undefined} disabled={disabled} onClick={onClick}>
      {children}
      {badge ? <span className="bm-badge">{badge}</span> : null}
    </button>
  )
}

const FUNNEL_ICON: Record<Tab, string> = { requests: '✦', classify: '⊞', board: '▤', quarter: '◷' }

/** Меню ☰ «Управление БФТ»: воронки, внизу — «Новая заявка» и возврат на портал. */
export function FunnelDrawer({ current, counts, onClose, onOpen, onNewRequest, onPortal }: {
  current: Tab
  counts: Partial<Record<Tab, number>>
  onClose(): void
  onOpen(tab: Tab): void
  onNewRequest(): void
  onPortal(): void
}): ReactElement {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="bm-drawer-wrap">
      <div className="bm-scrim" onClick={onClose} aria-hidden />
      <aside className="bm-drawer" role="dialog" aria-modal="true" aria-label="Управление БФТ">
        <div className="bm-drawer-head">
          <h2>Управление БФТ</h2>
          <button type="button" className="bm-x" onClick={onClose} aria-label="Закрыть">✕</button>
        </div>
        <nav className="bm-funnels" aria-label="Воронки">
          {FUNNELS.map((f) => (
            <button key={f.tab} type="button" className="bm-funnel-row" aria-current={f.tab === current ? 'page' : undefined} onClick={() => onOpen(f.tab)}>
              <span className="bm-funnel-ico" aria-hidden>{FUNNEL_ICON[f.tab]}</span>
              <span>{f.label}</span>
              {counts[f.tab] ? <span className="bm-funnel-n">{counts[f.tab]}</span> : null}
            </button>
          ))}
        </nav>
        <div className="bm-drawer-foot">
          <button type="button" className="bm-bigbtn" onClick={onNewRequest}><IconChat size={16} />Новая заявка</button>
          <button type="button" className="bm-bigbtn bm-bigbtn--outline" onClick={onPortal}><IconBack size={16} />Вернуться на портал</button>
        </div>
      </aside>
    </div>
  )
}

function Placeholder({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }): ReactElement {
  return (
    <div className="bm-placeholder">
      <span className="bm-placeholder-ico" aria-hidden>{icon}</span>
      <b>{title}</b>
      <span>{children}</span>
    </div>
  )
}

/** «Квартальный план» — воронка уже в меню, данных у портала пока нет. */
export function QuarterPlan(): ReactElement {
  return (
    <Placeholder icon={<IconBoard size={22} />} title="Квартальный план — данных пока нет">
      Здесь появятся БФТ, взятые в квартал: оценка, команды и сроки. Пока план ведётся вне портала.
    </Placeholder>
  )
}

/** Вкладка BPX: диаграмма историй и «Как это работает» из Blueprint — пока Blueprint не собран. */
export function BpxEmpty({ onOpenFull }: { onOpenFull(): void }): ReactElement {
  return (
    <Placeholder icon={<IconDoc size={22} />} title="Blueprint по заявке ещё не собран">
      Здесь будет карта инициативы: истории «Что делаем», подзадачи по зонам и слои «Как это работает».
      Полная методология — на <button type="button" className="bm-linkbtn" onClick={onOpenFull}>странице Blueprint <IconExternal size={12} /></button>.
    </Placeholder>
  )
}

/** /bft/blueprint — полная карта и методология; данных Blueprint у портала пока нет. */
export function BlueprintPage({ title }: { title: string }): ReactElement {
  const stages = ['История', 'Карта', 'Стыки', 'ADR и системные требования', 'Риски', 'Roadmap', 'План релиза']
  return (
    <div className="bm-blueprint">
      <nav className="bm-seg" aria-label="Этапы Blueprint">
        {stages.map((s, i) => <span key={s} className="bm-seg-item" aria-current={i === 1 ? 'page' : undefined}>{s}</span>)}
      </nav>
      <Placeholder icon={<IconDoc size={22} />} title={`Blueprint «${title}» ещё не собран`}>
        Карта инициативы, стыки, ADR, риски, roadmap и план релиза появятся здесь, когда по заявке соберут Blueprint.
      </Placeholder>
    </div>
  )
}
