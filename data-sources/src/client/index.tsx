/**
 * data-sources · браузерная половина.
 *
 * Своего раздела «Настроек» у плагина больше нет: состояние шлюза источников и пробный поиск —
 * часть «Настройки → Интеграции → Чтение Jira и Confluence» (плагин customer-form). Маршруты
 * узла те же: /api/data-sources.status и /api/data-sources.search. Клиент оставлен пустым, чтобы
 * не менять сборку и подключение плагина.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'

// Имена СЛУЖБ cordis, не пакетов.
export const inject: string[] = []

export function apply(_ctx: ClientContext): void {
  /* раздел — в customer-form («Интеграции») */
}
