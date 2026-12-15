/**
 * Пункты портала в левом меню dsh (у администратора; заказчику сайдбар не виден —
 * у него своя кнопка «Меню»). Вместо «Плагинов» и «Ещё» (выключены в профиле):
 * «Управление БФТ» и «Доступ для ИИ-агентов». «Новая сессия» переименована
 * в «Новая заявка» словарём портала (customer-form).
 *
 * Строка sidebar.panellist выбирает главную панель с тем же id. Здесь панель —
 * запуск действия: список требований открывается справа, и главная
 * колонка сразу возвращается к беседе; «Доступ» — страница портала.
 */
import { useEffect, type ReactElement } from 'react'
import { ACCESS_PATH, ASSISTANT_PATH } from '../model.js'
import { IconBoard, IconLink } from './icons.js'

export const NAV_BOARD = 'bft-board'
export const NAV_ACCESS = 'bft-access'

export interface LayoutLike { selectPanel(panelId: string | null): void }

/** Задаёт клиент при старте: службу layout для возврата к беседе. */
export const navHost: { layout?: LayoutLike } = {}

export function BoardIcon({ size }: { size: number }): ReactElement {
  return <IconBoard size={size} />
}

export function AccessIcon({ size }: { size: number }): ReactElement {
  return <IconLink size={size} />
}

export function BoardLauncher(): null {
  useEffect(() => {
    window.dispatchEvent(new Event('bft-manager:requirements'))
    navHost.layout?.selectPanel(null)
  }, [])
  return null
}

export function AccessLauncher(): null {
  useEffect(() => {
    navHost.layout?.selectPanel(null)
    location.assign(new URL(ACCESS_PATH, document.baseURI).toString())
  }, [])
  return null
}

export function AssistantLauncher(): null {
  useEffect(() => {
    navHost.layout?.selectPanel(null)
    location.assign(new URL(ASSISTANT_PATH, document.baseURI).toString())
  }, [])
  return null
}
