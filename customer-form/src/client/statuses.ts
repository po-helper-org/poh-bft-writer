/**
 * Статусы заявки в карточке «Обращение» вкладки «Информация»: запрос и его БФТ с доски
 * «Управление БФТ» (bft-manager.overview), роли заявки и состояние документов.
 * Чистые функции — без React, проверяются тестом.
 *
 * Тексты документов (docStates) — те же, что у детальной страницы доски (bft-manager/src/model.ts,
 * docStates): тест bft-manager/test/info-parity.test.mjs сверяет обе стороны на одних данных.
 */

/** Статусы заявки и её БФТ с доски «Управление БФТ» (bft-manager.overview). */
export interface TicketStatuses {
  request: { id: number; status: string; options: string[] }
  bft: { id: number; title: string; status: string; options: string[] } | null
  /** Назначенные роли заявки (ADR-0032), имена; не назначен — null. */
  roles: { po: string | null; techlead: string | null; analyst: string | null }
}
export type StatusMove = { ok: true } | { ok: false; error: string }

/** Нет проработки БФТ у запроса — одна фраза и в «Информации», и на доске. */
export const NO_BFT_NOTE = 'проработки БФТ ещё нет — появится при «Ожидает PO»'

interface PersonLike { name: string }
interface OverviewLike {
  requests: { columns: { title: string; cards: { id: number; status: string; links: { id: number; title: string; status?: string }[]; assignee?: PersonLike | null; roles?: { po?: PersonLike | null; techlead?: PersonLike | null } }[] }[] }
  bft: { columns: { title: string; cards: { id: number; title: string; status: string }[] }[] }
}
/** Из ответа bft-manager.overview — статус запроса, его БФТ, варианты (колонки досок) и роли. */
export function statusesOf(overview: OverviewLike, taskId: number): TicketStatuses | undefined {
  const card = overview.requests.columns.flatMap((c) => c.cards).find((c) => c.id === taskId)
  if (!card) return undefined
  const link = card.links[0]
  const bftCard = link ? overview.bft.columns.flatMap((c) => c.cards).find((c) => c.id === link.id) : undefined
  return {
    request: { id: card.id, status: card.status, options: overview.requests.columns.map((c) => c.title) },
    bft: link ? { id: link.id, title: bftCard?.title ?? link.title, status: bftCard?.status ?? link.status ?? '', options: overview.bft.columns.map((c) => c.title) } : null,
    roles: { po: card.roles?.po?.name ?? null, techlead: card.roles?.techlead?.name ?? null, analyst: card.assignee?.name ?? null },
  }
}

// ── Документы заявки: статус словом и цветом ───────────────────────────────

export type DocTone = 'ok' | 'wait' | 'progress' | 'error' | 'idle'
export interface DocState { tone: DocTone; label: string; note?: string }
export interface DocStates { demo: DocState; fast: DocState; deep: DocState; confluence: DocState; form: DocState }

/** Поля sessionInfo, от которых зависят статусы документов. */
export interface DocInfoLike {
  demo?: { title: string; approved: boolean } | null
  bftFast?: { approvedAt: string | null; building: boolean } | null
  bftDeep?: { stage: 'building' | 'ready' | 'failed'; finishedAt: string | null } | null
  confluence?: { title: string | null; publishedAt: string | null } | null
  form?: { state: 'none' | 'draft' | 'sent' | 'revoked'; link: string | null } | null
}

/** Состояние формы запросов — и в разделе «Форма запросов», и в docStates. */
export const FORM_STATE: Record<'none' | 'draft' | 'sent' | 'revoked', DocState> = {
  sent: { tone: 'ok', label: 'Отправлена' },
  draft: { tone: 'wait', label: 'Не отправлена' },
  revoked: { tone: 'error', label: 'Ссылка отозвана' },
  none: { tone: 'idle', label: 'Вопросов нет' },
}

export const shortWhen = (iso: string): string => {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : iso
}

export function docStates(info: DocInfoLike, when: (iso: string) => string = shortWhen): DocStates {
  const { demo, bftFast: f, bftDeep: d, confluence: c, form } = info
  return {
    demo: demo
      ? { tone: demo.approved ? 'ok' : 'wait', label: demo.approved ? 'Согласован' : 'На согласовании', ...(demo.title ? { note: `«${demo.title}»` } : {}) }
      : { tone: 'idle', label: 'Не составлен' },
    fast: f
      ? f.building ? { tone: 'progress', label: 'Собирается' }
        : f.approvedAt ? { tone: 'ok', label: 'Согласован', note: when(f.approvedAt) } : { tone: 'wait', label: 'На согласовании' }
      : { tone: 'idle', label: 'Не собрана', note: 'Соберётся в чате после подтверждения заявки.' },
    deep: d
      ? d.stage === 'building' ? { tone: 'progress', label: 'Собирается' }
        : d.stage === 'failed' ? { tone: 'error', label: 'Не собран', note: 'Откройте документ, чтобы собрать заново.' }
          : { tone: 'ok', label: 'Готов', ...(d.finishedAt ? { note: `собран ${when(d.finishedAt)}` } : {}) }
      : { tone: 'idle', label: 'Не собран', note: 'Соберётся после «Да, согласен» на первичных требованиях.' },
    confluence: c
      ? { tone: 'ok', label: 'Опубликован', note: `${c.title ? `«${c.title}»` : 'Страница БФТ'}${c.publishedAt ? ` · ${when(c.publishedAt)}` : ''}` }
      : { tone: 'idle', label: 'Не опубликован' },
    form: FORM_STATE[form && form.state !== 'none' ? (form.link ? 'sent' : form.state) : 'none'],
  }
}
