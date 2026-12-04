// Левое меню dsh у администратора: «Управление БФТ» и «Доступ для ИИ-агентов» вместо «Плагинов» и «Ещё».
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')
const index = read('../src/client/index.ts')
const nav = read('../src/client/nav.tsx')
const styles = read('../src/client/styles.ts')
const profile = read('../../harness/profile/customer.patch.yml')
const customer = read('../../customer-form/src/client/index.ts')

test('строки левого меню и их главные панели', () => {
  assert.match(index, /label: 'Управление БФТ'/)
  assert.match(index, /label: 'Доступ для ИИ-агентов'/)
  assert.match(index, /name: 'sidebar\.panellist', id: item\.id/)
  assert.match(index, /name: 'main', key: item\.id/)
  assert.match(index, /export const inject = \['slots', 'connection', 'layout'\]/)
})

test('панель запускает действие и возвращает беседу', () => {
  assert.match(nav, /routeHash\(\{ tab: 'requests' \}\)/)
  assert.match(nav, /selectPanel\(null\)/g)
  assert.match(nav, /location\.assign\(new URL\(ACCESS_PATH, document\.baseURI\)/)
})

test('«Плагины» и «Ещё» выключены, «Новая сессия» — «Новая заявка», плавающее «Меню» у администратора скрыто', () => {
  assert.match(profile, /- id: ui-plugin-manager\n  disabled: true/)
  assert.match(profile, /- id: entry-customization\n  disabled: true/)
  assert.match(customer, /'session\.new\.label': 'Новая заявка'/)
  assert.match(customer, /sidebar: RU_SIDEBAR/)
  assert.match(styles, /html\[data-portal-role="admin"\] \.bm-trigger \{ display: none; \}/)
})
