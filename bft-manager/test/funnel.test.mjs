import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildFunnel, moveChoices } from '../lib/funnel.js'
import { portalItemsOf } from '../lib/model.js'
import { readFileSync } from 'node:fs'

const card = (id, status, links = []) => ({ id, title: String(id), created: '2026-10-01', status, links })
const board = (...cards) => ({ columns: [{ cards }] })
const docs = JSON.parse(readFileSync(new URL('./fixtures/request-docs-published.json', import.meta.url)))
const state = (changes, mark) => {
  const request = { ...card(9, 'Оценка'), funnelMark: mark }
  const portal = portalItemsOf({ items: [{ taskId: 9, sessionId: 's 9', docs: { ...docs, ...changes } }] })
  return buildFunnel({ requests: board(request), bft: board() }, portal).byId.get(9)
}

test('шесть колонок и одна карточка на заявку, включая связи многие-ко-многим и самостоятельный БФТ', () => {
  const requests = board(card(1, 'Создан', [{ id: 4 }]), card(2, 'Оценка'), card(3, 'Отменено'))
  const bft = board(card(4, 'Первичный БФТ', [{ id: 1 }, { id: 2 }]), card(5, 'Backlog', [{ id: 1 }]), card(6, 'Ожидает согласования'))
  const funnel = buildFunnel({ requests, bft }, new Map())
  assert.deepEqual(funnel.columns.map((c) => c.title), ['BACKLOG', 'REQUEST_DONE', 'DEEP_DONE', 'REVIEW_DONE', 'PUBLISHED', 'CANCELED'])
  assert.deepEqual(funnel.columns.map((c) => c.cards.map((r) => r.id)), [[], [1, 2], [6], [], [], [3]])
  assert.equal(funnel.total, 4)
  assert.equal(funnel.byId.get(4).id, 1)
  assert.equal(funnel.byId.get(5).id, 1)
  assert.equal(funnel.byId.get(6).source, 'bft')
})

test('сборка, готовый документ, ревью, полная и частичная публикация', () => {
  const deep = { ...docs.deep, stage: 'building', downloads: [] }
  const incomplete = { deep, bft: { ...docs.bft, state: 'building' }, confluence: null }
  assert.equal(state({ ...incomplete, fast: { tone: 'progress', label: 'Собирается' } }).status, 'BACKLOG')
  assert.equal(state(incomplete).status, 'REQUEST_DONE')
  assert.equal(state({}).status, 'DEEP_DONE')
  assert.equal(state({ reviewedAt: docs.deep.at }).status, 'REVIEW_DONE')
  const jira = { key: 'PROJ-1', url: 'https://jira.example/browse/PROJ-1' }
  assert.equal(state({ jira }).status, 'DEEP_DONE')
  jira.shippedAt = docs.confluence.publishedAt
  assert.equal(state({ jira, confluence: null }).status, 'DEEP_DONE')
  assert.equal(state({ jira }).status, 'PUBLISHED')
  assert.equal(state({ jira, deep: { ...docs.deep, at: '2026-12-14' } }).status, 'DEEP_DONE')
})

test('перенос фиксирует ручное ревью, новая сборка требует нового ревью', () => {
  const review = { stage: 'REVIEW_DONE', at: '2026-12-12' }
  const row = state({}, review)
  assert.equal(row.status, 'REVIEW_DONE')
  assert.deepEqual(moveChoices(row), ['BACKLOG', 'REQUEST_DONE', 'DEEP_DONE', 'REVIEW_DONE', 'PUBLISHED', 'CANCELED'])
  for (const stage of moveChoices(row)) assert.equal(state({}, { stage, at: '2026-12-20' }).status, stage)
  assert.equal(state({ deep: { ...docs.deep, at: '2026-12-14' } }, review).status, 'DEEP_DONE')
})

test('отмена сохраняется после сборки и публикации до ручного возврата', () => {
  const changes = { jira: { shippedAt: docs.confluence.publishedAt, url: 'https://jira.example/PO-1', key: 'PO-1' } }
  const canceled = { stage: 'CANCELED', at: '2026-10-01', reason: 'Дубль #2' }
  assert.equal(state(changes, canceled).documentStage, 'PUBLISHED')
  assert.equal(state(changes, canceled).status, 'CANCELED')
  assert.equal(state(changes, canceled).stageSince, canceled.at)
  assert.equal(state(changes, { stage: 'BACKLOG', at: '2026-12-20' }).status, 'BACKLOG')
})
