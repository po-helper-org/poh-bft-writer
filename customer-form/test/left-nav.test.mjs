// Левое меню портала: «Новая сессия» — «Новая заявка»; «Плагины» и «Ещё» выключены профилем.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')

test('«Новая сессия» в словаре портала — «Новая заявка»', () => {
  const index = read('../src/client/index.ts')
  assert.match(index, /'session\.new\.label': 'Новая заявка'/)
  assert.match(index, /sidebar: opsWorkspace \? \{\} : RU_SIDEBAR/)
})

// Профиль лежит в harness/ — в образе стадия customer-form его не видит, там проверка пропускается.
const PROFILE = new URL('../../harness/profile/customer.patch.yml', import.meta.url)
test('«Плагины» и «Ещё» выключены в профиле', { skip: !existsSync(PROFILE) }, () => {
  const profile = readFileSync(PROFILE, 'utf8')
  assert.match(profile, /- id: ui-plugin-manager\n  disabled: true/)
  assert.match(profile, /- id: entry-customization\n  disabled: true/)
})
