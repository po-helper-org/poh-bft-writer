// Чат заявки на детальной странице: сессии src-… (воронка инициатив, ADR-0033) в DSH не было —
// портал заводит её сам под тем же идентификатором, вместо «Связанная сессия недоступна в DSH».
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const chat = readFileSync(new URL('../src/client/SessionChat.tsx', import.meta.url), 'utf8')

test('ChatSessions умеет создавать сессию: create({ sessionId })', () => {
  assert.match(chat, /create\(opts\?: \{ sessionId\?: string \}\)/)
})

test('нет сессии в готовом каталоге — заводим её под тем же идентификатором, не просто ошибка', () => {
  const missing = chat.indexOf("if (!catalog.byId[sessionId])")
  const ensure = chat.indexOf('ensureSession()')
  const refuse = chat.indexOf('Связанная сессия недоступна в DSH')
  assert.ok(missing > 0, 'есть ветка отсутствующей сессии')
  assert.ok(chat.indexOf('const ensureSession = () =>') > 0, 'есть создатель сессии')
  assert.ok(ensure > missing, 'отсутствующая сессия уходит в ensureSession')
  assert.ok(refuse > 0, 'текст недоступности остаётся на случай отказа DSH')
  assert.match(chat, /sessions\.create\(\{ sessionId \}\)/)
})

test('создание однократно за подключение и требуется тот же идентификатор', () => {
  assert.match(chat, /if \(ensured\) return/)
  assert.match(chat, /ensured = false/)
  assert.match(chat, /result\.value\?\.sessionId !== sessionId/)
})

test('заявку MCP (ADR-0023) внешний агент ведёт — чат портала для неё не создается', () => {
  assert.match(chat, /sessionId\.startsWith\('mcp-'\)/)
  assert.match(chat, /Заявку ведёт внешний агент через MCP/)
})

test('служебные инъекции (runtime-context) не показываются сообщением заказчика', () => {
  assert.match(chat, /event\.data\.source\?\.kind !== undefined && event\.data\.source\.kind !== 'user'/)
  assert.match(chat, /Портальные[\s\S]*📌[\s\S]*kind: 'user', portal-note\.ts/)
})
