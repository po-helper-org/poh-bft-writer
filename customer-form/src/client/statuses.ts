/**
 * Статусы заявки в карточке «Обращение» вкладки «Информация»: запрос и его БФТ с доски
 * «Управление БФТ» (bft-manager.overview). Чистая функция — без React, проверяется тестом.
 */

/** Статусы заявки и её БФТ с доски «Управление БФТ» (bft-manager.overview). */
export interface TicketStatuses {
  request: { id: number; status: string; options: string[] }
  bft: { id: number; title: string; status: string; options: string[] } | null
}
export type StatusMove = { ok: true } | { ok: false; error: string }

interface OverviewLike {
  requests: { columns: { title: string; cards: { id: number; status: string; links: { id: number; title: string; status?: string }[] }[] }[] }
  bft: { columns: { title: string; cards: { id: number; title: string; status: string }[] }[] }
}
/** Из ответа bft-manager.overview — статус запроса, его БФТ и варианты (колонки досок). */
export function statusesOf(overview: OverviewLike, taskId: number): TicketStatuses | undefined {
  const card = overview.requests.columns.flatMap((c) => c.cards).find((c) => c.id === taskId)
  if (!card) return undefined
  const link = card.links[0]
  const bftCard = link ? overview.bft.columns.flatMap((c) => c.cards).find((c) => c.id === link.id) : undefined
  return {
    request: { id: card.id, status: card.status, options: overview.requests.columns.map((c) => c.title) },
    bft: link ? { id: link.id, title: bftCard?.title ?? link.title, status: bftCard?.status ?? link.status ?? '', options: overview.bft.columns.map((c) => c.title) } : null,
  }
}
