// Меню портала у администратора стоит справа — список раскрывается влево, не за край экрана.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { menuAlign } from '../lib/model.js'

test('администратор — меню раскрывается от правого края, заказчик — от левого', () => {
  assert.equal(menuAlign('admin'), 'end')
  assert.equal(menuAlign(undefined), 'start')
  assert.equal(menuAlign('customer'), 'start')
})

test('кнопка «Меню» берёт сторону раскрытия из роли портала', () => {
  const src = readFileSync(new URL('../src/client/BftPage.tsx', import.meta.url), 'utf8')
  assert.match(src, /setAlign\(menuAlign\(document\.documentElement\.dataset\['portalRole'\]\)\)/)
})
