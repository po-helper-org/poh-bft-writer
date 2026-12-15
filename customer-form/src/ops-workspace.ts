import { join } from 'node:path'
import type { BftCard } from './bft-list.js'

export const opsWorkspaceTitle = 'Работа с БФТ'
export const opsWorkspacePath = () => join(process.env.DSH_HOME ?? '/data', 'BFT-operations')

type AgentScope = { session?: { header?: { cwd?: string } } }
export function isOpsAgent(scope?: AgentScope): boolean {
  return scope?.session?.header?.cwd === opsWorkspacePath()
}

export const opsPrompt = 'Ты помогаешь работать с существующими БФТ. Отвечай на вопрос пользователя в обычном диалоге. Для статусов, ссылок и классификации запрашивай данные реестра инструментом bft_registry. Если операция недоступна, сообщи об этом. Не начинай приём новой заявки.'

export const opsRegistry: { cards?: () => Promise<BftCard[] | undefined> } = {}

export async function registryLookup({ query = '', offset = 0 }: { query?: string; offset?: number }) {
  const cards = await opsRegistry.cards?.()
  if (!cards) throw new Error('Реестр временно недоступен.')
  const term = query.trim().toLowerCase()
  const number = /^[№#]?(\d+)$/.exec(term)
  const rows = cards.filter(c => number ? c.taskId === Number(number[1]) :
    [c.title, c.status, c.stageLabel].join(' ').toLowerCase().includes(term))
  const start = Math.max(0, Math.trunc(offset))
  return JSON.stringify({ total: rows.length, next: start + 20 < rows.length ? start + 20 : null,
    items: rows.slice(start, start + 20).map(c => ({ id: c.taskId, title: c.title, status: c.status,
      stage: c.stageLabel, chat: c.chatUrl, ...(number ? { artifacts: c.artifacts } : {}) })) })
}
