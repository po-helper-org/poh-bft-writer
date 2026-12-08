// Целевые макеты «Управления БФТ»: воронки меню ☰ и вкладки детальной страницы в адресе.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultSection, FUNNELS, funnelLabel, parseRoute, routeHash } from '../lib/model.js'

test('меню ☰: три воронки по порядку работы («Сбор идей» убран), название раздела — в шапке', () => {
  assert.deepEqual(FUNNELS.map((f) => f.label), ['Классификация', 'Проработка БФТ', 'Квартальный план'])
  assert.equal(funnelLabel('classify'), 'Классификация')
  assert.equal(funnelLabel('board'), 'Проработка БФТ')
  assert.deepEqual(parseRoute('#bft/quarter'), { tab: 'quarter' })
  assert.equal(routeHash({ tab: 'quarter' }), '#bft/quarter')
})

test('вкладка детальной — в адресе; старые адреса карточки открывают вкладку по умолчанию', () => {
  assert.deepEqual(parseRoute('#bft/board/40/bpx'), { tab: 'board', taskId: 40, section: 'bpx' })
  assert.deepEqual(parseRoute('#bft/requests/12/blueprint'), { tab: 'requests', taskId: 12, section: 'blueprint' })
  assert.equal(routeHash({ tab: 'board', taskId: 40, section: 'plan' }), '#bft/board/40/plan')
  assert.deepEqual(parseRoute('#bft/board/40'), { tab: 'board', taskId: 40 })
  assert.equal(parseRoute('#bft/board/40/zzz'), null, 'неизвестная вкладка — не наш адрес')
  assert.equal(defaultSection('bft'), 'bft')
  assert.equal(defaultSection('requests'), 'request')
})
