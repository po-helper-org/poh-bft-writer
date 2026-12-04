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

/**
 * «Статус БФТ» без задачи проработки на доске БФТ: фактическое состояние документа и публикаций
 * (связанные документы, src/request-docs.ts), а не обещание «появится, когда запрос перейдёт дальше» —
 * документ мог давно быть готов и опубликован. Тот же текст — на детальной странице доски.
 */
export function bftDocLabel(docs: { bft: { label: string; hasDocument: boolean } } | null | undefined): string {
  if (!docs) return 'задачи проработки на доске БФТ нет'
  return docs.bft.hasDocument ? `${docs.bft.label} (задачи на доске БФТ нет)` : `${docs.bft.label} · задачи на доске БФТ нет`
}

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

/** Строка документа связанных документов заявки (src/request-docs.ts): слово и тон считает портал. */
interface DocRowLike { tone: DocTone; label: string; at?: string }
/** Связанные документы заявки (src/request-docs.ts) — то, что нужно статусам. */
export interface RequestDocsLike {
  scenario: DocRowLike & { title?: string }
  fast: DocRowLike
  deep: DocRowLike & { stage: 'none' | 'building' | 'rebuilding' | 'ready' | 'failed' }
  confluence: { title: string | null; publishedAt: string | null } | null
  form: { state: 'draft' | 'sent' | 'revoked'; url: string | null } | null
}

/** Поля sessionInfo, от которых зависят статусы документов. */
export interface DocInfoLike {
  /** Связанные документы заявки — есть у нового портала; тогда статусы берутся из них. */
  docs?: RequestDocsLike | null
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

const FAST_IDLE_NOTE = 'Соберётся в чате после подтверждения заявки.'
const DEEP_IDLE_NOTE = 'Соберётся после «Да, согласен» на первичных требованиях.'
const DEEP_FAILED_NOTE = 'Откройте документ, чтобы собрать заново.'

const confluenceState = (c: DocInfoLike['confluence'], when: (iso: string) => string): DocState => c
  ? { tone: 'ok', label: 'Опубликован', note: `${c.title ? `«${c.title}»` : 'Страница БФТ'}${c.publishedAt ? ` · ${when(c.publishedAt)}` : ''}` }
  : { tone: 'idle', label: 'Не опубликован' }

/**
 * Статусы документов заявки. Новый портал отдаёт связанные документы (`docs`): слово и тон —
 * оттуда, здесь только пометки со временем. Старый портал — по полям sessionInfo, как раньше.
 * Форма — по сводке «Формы запросов» (`form` sessionInfo), если она есть: там же и черновик.
 */
export function docStates(info: DocInfoLike, when: (iso: string) => string = shortWhen): DocStates {
  const formState = (): DocState => {
    const f = info.form ?? info.docs?.form
    if (!f || f.state === 'none') return FORM_STATE.none
    const link = 'link' in f ? f.link : f.url
    return FORM_STATE[link ? 'sent' : f.state]
  }
  const docs = info.docs
  if (docs) {
    const { scenario, fast, deep } = docs
    const deepNote = deep.stage === 'none' ? DEEP_IDLE_NOTE
      : deep.stage === 'failed' ? DEEP_FAILED_NOTE
        : deep.stage === 'ready' ? (deep.at ? `собран ${when(deep.at)}` : undefined)
          : [deep.at ? `сборка с ${when(deep.at)}` : '', deep.stage === 'rebuilding' ? 'скачать можно готовую версию' : ''].filter(Boolean).join(' · ') || undefined
    const fastNote = fast.tone === 'idle' ? FAST_IDLE_NOTE : fast.at ? when(fast.at) : undefined
    return {
      demo: { tone: scenario.tone, label: scenario.label, ...(scenario.title ? { note: `«${scenario.title}»` } : {}) },
      fast: { tone: fast.tone, label: fast.label, ...(fastNote ? { note: fastNote } : {}) },
      deep: { tone: deep.tone, label: deep.label, ...(deepNote ? { note: deepNote } : {}) },
      confluence: confluenceState(docs.confluence, when),
      form: formState(),
    }
  }
  const { demo, bftFast: f, bftDeep: d, confluence: c } = info
  return {
    demo: demo
      ? { tone: demo.approved ? 'ok' : 'wait', label: demo.approved ? 'Согласован' : 'На согласовании', ...(demo.title ? { note: `«${demo.title}»` } : {}) }
      : { tone: 'idle', label: 'Не составлен' },
    fast: f
      ? f.building ? { tone: 'progress', label: 'Собирается' }
        : f.approvedAt ? { tone: 'ok', label: 'Согласован', note: when(f.approvedAt) } : { tone: 'wait', label: 'На согласовании' }
      : { tone: 'idle', label: 'Не собрана', note: FAST_IDLE_NOTE },
    deep: d
      ? d.stage === 'building' ? { tone: 'progress', label: 'Собирается' }
        : d.stage === 'failed' ? { tone: 'error', label: 'Не собран', note: DEEP_FAILED_NOTE }
          : { tone: 'ok', label: 'Готов', ...(d.finishedAt ? { note: `собран ${when(d.finishedAt)}` } : {}) }
      : { tone: 'idle', label: 'Не собран', note: DEEP_IDLE_NOTE },
    confluence: confluenceState(c, when),
    form: formState(),
  }
}
