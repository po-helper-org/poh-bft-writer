/**
 * Общие элементы вкладки «Информация»: прокрутка, разделы, строки, статусы, кнопки.
 *
 * Цвета — от темы портала: текст `inherit`, фон и рамки — полупрозрачный серый, смысл статуса —
 * цветная точка (читается и в тёмной, и в светлой теме) и всегда словом, не только цветом.
 */
import { type CSSProperties, type ReactElement, type ReactNode } from 'react'

export type Tone = 'ok' | 'progress' | 'wait' | 'error' | 'idle'

const DOT: Record<Tone, string> = { ok: '#34a853', progress: '#4c8df6', wait: '#e0a100', error: '#e5484d', idle: 'rgba(127,127,127,.7)' }

export const muted: CSSProperties = { opacity: 0.65, fontSize: 13 }
export const errorText: CSSProperties = { fontSize: 13, color: '#e5484d', marginTop: 4 }

const btnBase: CSSProperties = {
  cursor: 'pointer', borderRadius: 8, padding: '3px 10px', minHeight: 28, font: 'inherit', fontSize: 13, lineHeight: '20px',
  color: 'inherit', border: '1px solid rgba(127,127,127,.35)', background: 'transparent', whiteSpace: 'nowrap',
}
/** Кнопка: обычная — контур; primary — заливка; link — без рамки. */
export function btn(kind: 'default' | 'primary' | 'link' = 'default', disabled = false): CSSProperties {
  const style: CSSProperties = kind === 'primary'
    ? { ...btnBase, background: 'rgba(127,127,127,.2)', border: '1px solid rgba(127,127,127,.2)', fontWeight: 600 }
    : kind === 'link'
      ? { ...btnBase, border: 0, padding: '3px 4px', fontWeight: 600, textDecoration: 'underline', textUnderlineOffset: 3 }
      : btnBase
  return disabled ? { ...style, opacity: 0.5, cursor: 'not-allowed' } : style
}

export const field: CSSProperties = {
  font: 'inherit', fontSize: 13, padding: '3px 8px', minHeight: 28, boxSizing: 'border-box', borderRadius: 8,
  border: '1px solid rgba(127,127,127,.35)', background: 'transparent', color: 'inherit', maxWidth: '100%',
}

export const linkStyle: CSSProperties = { color: 'inherit', fontWeight: 600, textUnderlineOffset: 3 }

/** Статус: точка + слово. */
export function Pill({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }): ReactElement {
  return (
    <span data-tone={tone} title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, lineHeight: '18px', padding: '1px 8px', borderRadius: 999, background: 'rgba(127,127,127,.14)', whiteSpace: 'nowrap', maxWidth: '100%' }}>
      <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: '50%', background: DOT[tone], flex: 'none' }} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{children}</span>
    </span>
  )
}

/** Прокрутка вкладки: родитель (тело вкладки dsh) высоту задаёт, но сам не прокручивает. */
export function Scroll({ children, ...rest }: { children: ReactNode } & Record<`data-${string}`, string>): ReactElement {
  return (
    <div {...rest} style={{ height: '100%', maxHeight: '100%', overflowY: 'auto', overscrollBehavior: 'contain', boxSizing: 'border-box' }}>
      <div style={{ padding: '16px 20px 32px', maxWidth: 760, margin: '0 auto', lineHeight: 1.45, fontSize: 14 }}>{children}</div>
    </div>
  )
}

/** Раздел: подпись над карточкой, справа — счётчик или действие. */
export function Section({ title, aside, children, ...rest }: { title: string; aside?: ReactNode; children: ReactNode } & Record<`data-${string}`, string>): ReactElement {
  return (
    <section {...rest} style={{ margin: '0 0 18px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, margin: '0 2px 6px' }}>
        <h3 style={{ margin: 0, fontSize: 12, fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', opacity: 0.6 }}>{title}</h3>
        {aside ? <span style={muted}>{aside}</span> : null}
      </div>
      <div style={{ border: '1px solid rgba(127,127,127,.25)', borderRadius: 12, overflow: 'hidden' }}>{children}</div>
    </section>
  )
}

/**
 * Строка раздела: слева название и статус, под ними — пояснение; справа — действия.
 * Узкая панель — действия переносятся под название.
 */
export function Row({ title, status, note, actions, children, first, ...rest }: {
  title: ReactNode; status?: ReactNode; note?: ReactNode; actions?: ReactNode; children?: ReactNode; first?: boolean
} & Record<`data-${string}`, string>): ReactElement {
  return (
    <div {...rest} style={{ padding: '10px 14px', borderTop: first ? 0 : '1px solid rgba(127,127,127,.18)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px' }}>
        <div style={{ flex: '1 1 200px', minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px' }}>
          <span style={{ fontWeight: 600 }}>{title}</span>
          {status}
        </div>
        {actions ? <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>{actions}</div> : null}
      </div>
      {note ? <div style={{ ...muted, marginTop: 2 }}>{note}</div> : null}
      {children}
    </div>
  )
}

/** Сворачиваемый блок внутри строки: «Обязательные без ответа · 3», «Входящие · 2». */
export function Fold({ summary, open, children, ...rest }: { summary: ReactNode; open?: boolean; children: ReactNode } & Record<`data-${string}`, string>): ReactElement {
  return (
    <details {...rest} open={open} style={{ marginTop: 8 }}>
      <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, userSelect: 'none' }}>{summary}</summary>
      <div style={{ marginTop: 6 }}>{children}</div>
    </details>
  )
}

/** Полоса прогресса: доля и подпись словами. */
export function Progress({ value, total, label }: { value: number; total: number; label: string }): ReactElement {
  const pct = total ? Math.round((value / total) * 100) : 0
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={value} style={{ height: 6, borderRadius: 3, background: 'rgba(127,127,127,.22)', overflow: 'hidden' }}>
      <div style={{ width: `${pct}%`, height: '100%', background: DOT.ok, borderRadius: 3 }} />
    </div>
  )
}
