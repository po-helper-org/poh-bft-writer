// Целевые макеты «Управления БФТ»: воронки меню ☰ и вкладки детальной страницы в адресе.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FUNNELS, funnelLabel, parseRoute, routeHash } from '../lib/model.js'

test('меню ☰: три воронки по порядку работы («Сбор идей» убран), название раздела — в шапке', () => {
  assert.deepEqual(FUNNELS.map((f) => f.label), ['Классификация', 'Проработка БФТ', 'Квартальный план'])
  assert.equal(funnelLabel('classify'), 'Классификация')
  assert.equal(funnelLabel('board'), 'Проработка БФТ')
  assert.deepEqual(parseRoute('#bft/quarter'), { tab: 'quarter' })
  assert.equal(routeHash({ tab: 'quarter' }), '#bft/quarter')
})

test('вкладка детальной — в адресе; старые адреса карточки открывают БФТ', () => {
  assert.deepEqual(parseRoute('#bft/board/40/bpx'), { tab: 'board', taskId: 40, section: 'bpx' })
  assert.deepEqual(parseRoute('#bft/requests/12/blueprint'), { tab: 'requests', taskId: 12, section: 'blueprint' })
  assert.equal(routeHash({ tab: 'board', taskId: 40, section: 'plan' }), '#bft/board/40/plan')
  assert.deepEqual(parseRoute('#bft/board/40'), { tab: 'board', taskId: 40 })
  assert.equal(parseRoute('#bft/board/40/zzz'), null, 'неизвестная вкладка — не наш адрес')
  // Вкладки «Заявка» нет: её сайдбар — «Информация» во вкладке «БФТ», старый адрес открывает БФТ.
  assert.deepEqual(parseRoute('#bft/requests/12/request'), { tab: 'requests', taskId: 12, section: 'bft' })
  assert.deepEqual(parseRoute('#bft/board/40/request'), { tab: 'board', taskId: 40, section: 'bft' })
})

test('вкладок три — БФТ, BPX, Планирование', () => {
  const detail = readFileSync(new URL('../src/client/Detail.tsx', import.meta.url), 'utf8')
  const tabs = /const SECTION_TABS[^=]*= \[([\s\S]*?)\]/.exec(detail)
  assert.ok(tabs, 'SECTION_TABS в Detail.tsx')
  assert.deepEqual([...tabs[1].matchAll(/label: '([^']+)'/g)].map((m) => m[1]), ['БФТ', 'BPX', 'Планирование'])
})
