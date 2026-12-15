/**
 * bft-manager · браузерная половина (ADR-0009).
 *
 * Одна запись в слое оверлеев оболочки (`shell.overlay`, как страницы
 * poh-bft-plugin): кнопка-меню заказчика и полноэкранная страница «Управление
 * БФТ» поверх главной. Администратору те же пункты — строками левого меню dsh
 * (nav.tsx) вместо «Плагинов» и «Ещё».
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import { BftManager, type Call } from './BftPage.js'
import { AssistantLauncher, AccessIcon, AccessLauncher, BoardIcon, BoardLauncher, type LayoutLike, NAV_ACCESS, NAV_BOARD, navHost } from './nav.js'
import type { ChatSessions } from './SessionChat.js'
import { CSS } from './styles.js'

// Имена СЛУЖБ cordis, не пакетов (грабля «pending» — ADR-0007 rev3).
export const inject = ['slots', 'connection', 'layout']

interface SlotsLike {
  inject(name: string, register: () => () => void): void
  register(options: Record<string, unknown>, component: ComponentType<never>): () => void
}

interface HostRpcLike {
  rpc: { call: (channel: string, endpoint: string, payload?: unknown) => Promise<{ ok: boolean; value?: unknown; error?: { message?: string } }> }
}

export function apply(ctx: ClientContext): void {
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'bft-manager')
  style.textContent = CSS
  document.head.appendChild(style)
  ctx.effect(() => () => style.remove(), 'bft-manager: стили')

  const host = ctx.get('connection') as unknown as HostRpcLike
  const call: Call = async <T,>(endpoint: string, payload?: unknown) => {
    try {
      const res = await host.rpc.call('/api', endpoint, payload ?? {})
      return res.ok ? { ok: true as const, value: res.value as T } : { ok: false as const, message: res.error?.message ?? 'ошибка узла' }
    } catch (e) {
      return { ok: false as const, message: e instanceof Error ? e.message : String(e) }
    }
  }

  const getSessions = () => ctx.get('sessions') as unknown as ChatSessions
  const slots = ctx.get('slots') as SlotsLike
  slots.inject('shell.overlay', () => slots.register(
    { name: 'shell.overlay', id: 'bft-manager', inject: () => ({ call, getSessions }) },
    BftManager as ComponentType<never>,
  ))

  // Левое меню администратора: строка выбирает главную панель с тем же id, панель запускает действие.
  navHost.layout = ctx.get('layout') as unknown as LayoutLike
  const NAV = [
    { id: NAV_BOARD, order: 10, label: 'Управление требованиями', icon: BoardIcon, launcher: BoardLauncher },
    { id: 'bft-assistant', order: 15, label: 'Помощник по БФТ', icon: BoardIcon, launcher: AssistantLauncher },
    { id: NAV_ACCESS, order: 20, label: 'Доступ для ИИ-агентов', icon: AccessIcon, launcher: AccessLauncher },
  ]
  for (const item of NAV) {
    slots.inject('sidebar.panellist', () => slots.register(
      { name: 'sidebar.panellist', id: item.id, order: item.order, label: () => item.label },
      item.icon as ComponentType<never>,
    ))
    slots.inject('main', () => slots.register({ name: 'main', key: item.id }, item.launcher as ComponentType<never>))
  }
}
