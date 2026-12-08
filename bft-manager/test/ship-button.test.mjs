// Самолётик «Отправить» во вкладке «БФТ»: открывает панель отгрузки страницы документа через мост фрейма.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const detail = readFileSync(new URL('../src/client/Detail.tsx', import.meta.url), 'utf8')

test('кнопка стоит в шапке БФТ между «?» и «ИИ-агент» и шлёт панель ship', () => {
  assert.match(detail, /panel: 'questions' \| 'agent' \| 'ship' \| null/)
  assert.match(detail, /d\.panel === 'ship'/)
  assert.match(detail, /bridge\.toggle\('ship'\)/)
  const q = detail.indexOf('bm-qmark'), s = detail.indexOf("bridge.toggle('ship')"), a = detail.indexOf('<AgentButton')
  assert.ok(q > 0 && q < s && s < a, '«?» → самолётик → «ИИ-агент»')
})

test('кнопка только при показанном документе', () => {
  const at = detail.indexOf("bridge.toggle('ship')")
  assert.match(detail.slice(Math.max(0, at - 250), at), /\{showDoc \? \(/)
})
