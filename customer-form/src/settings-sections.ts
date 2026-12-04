/**
 * Разделы «Настроек» портала — только администратору (ADR-0012). Четыре своих раздела вместо
 * семи: «Модели ИИ», «Интеграции» (чтение Jira/Confluence, запись в Confluence, публикация в
 * JIRA), «Источники инициатив», «Ключи». Здесь — только раскладка интерфейса: хранилища, имена
 * ключей и маршруты те же, что и раньше.
 *
 * Модуль без React и DOM: его читает клиент (регистрация разделов, ссылки ?settings=) и тесты.
 */

export type SettingsSectionId = 'models' | 'integrations' | 'initiatives' | 'keys'

export interface SettingsSection {
  id: SettingsSectionId
  /** id в слоте `settings.section` dsh. */
  slotId: string
  order: number
  label: string
}

/** Порядок — уникальный и по возрастанию (штатный раздел dsh «Модели» — выше своих). */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: 'models', slotId: 'customer-form-portal', order: 15, label: 'Модели ИИ' },
  { id: 'integrations', slotId: 'customer-form-integrations', order: 16, label: 'Интеграции' },
  { id: 'initiatives', slotId: 'customer-form-initiatives', order: 19, label: 'Источники инициатив' },
  { id: 'keys', slotId: 'customer-form-keys', order: 20, label: 'Ключи' },
]

/**
 * Значение ?settings= (и &section= входа администратора) → раздел. Старые ссылки (portal,
 * confluence, jira, data-sources) ведут туда, куда переехало их содержимое.
 */
export const SETTINGS_LINKS: Readonly<Record<string, SettingsSectionId>> = {
  models: 'models',
  portal: 'models',
  integrations: 'integrations',
  confluence: 'integrations',
  jira: 'integrations',
  'data-sources': 'integrations',
  initiatives: 'initiatives',
  keys: 'keys',
}

export const sectionOfLink = (value: string | null | undefined): SettingsSection | undefined => {
  const id = value ? SETTINGS_LINKS[value] : undefined
  return id ? SETTINGS_SECTIONS.find((s) => s.id === id) : undefined
}

/**
 * Ключи из реестра `KEY_SPECS` (keys.ts) по местам в интерфейсе. Каждый редактируемый ключ —
 * ровно в одном месте; `hidden` — те, что задаются не в настройках портала (ключи моделей —
 * штатный раздел dsh «Модели», пароли — harness/.env, ключ агента — «Модели ИИ»).
 */
export const KEY_PLACES = {
  /** «Интеграции → Чтение Jira и Confluence»: шлюз источников (окружение сервера, проверка связи). */
  read: ['DATA_SOURCES_URL_ATLASSIAN', 'DATA_SOURCES_TOKEN_ATLASSIAN'],
  /** «Интеграции → Запись в Confluence». */
  confluence: ['CONFLUENCE_PUBLISH_URL', 'CONFLUENCE_PUBLISH_USER', 'CONFLUENCE_PUBLISH_TOKEN'],
  /** «Интеграции → Публикация в JIRA». */
  jira: ['JIRA_MCP_TOKEN'],
  /** «Интеграции → Публикация в JIRA → Дополнительно». */
  jiraAdvanced: ['JIRA_MCP_URL'],
  /** «Ключи». */
  keys: ['GOOGLE_DRIVE_API_KEY'],
  /** Не показываются: задаются не здесь, изменить из настроек их нельзя. */
  hidden: ['ANTHROPIC_API_KEY', 'ZAI_CODING_API_KEY', 'REQUESTY_API_KEY', 'TRACKER_PASSWORD', 'BFT_REVIEW_AGENT_KEY', 'ADMIN_PASSWORD'],
} as const satisfies Record<string, readonly string[]>

export type KeyPlace = keyof typeof KEY_PLACES
