// Вкладка «БФТ» без сгенерированной БФТ ведёт в обычный диалог DeepSeek:
// есть сессия заявки — в неё (src-… из воронки DSH заводит под тем же id), не было — новая сессия.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dialogHref } from '../lib/dialog.js'
import { dialogTarget, NEW_SESSION_PATH } from '../lib/model.js'

/** Поддельная служба сессий dsh: каталог с подпиской и журнал вызовов create (возвращает id). */
function harness(state, onCreate) {
  const listeners = new Set()
  const created = []
  const sessions = {
    list: { getSnapshot: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) } },
    create: async (opts) => { created.push(opts); return onCreate ? onCreate(opts) : opts.sessionId },
  }
  return { sessions, created, settle: () => { state.phase = 'ready'; for (const fn of listeners) fn() } }
}

test('адрес диалога: сессия заявки — её чат; без сессии или сессия MCP — новая', () => {
  assert.deepEqual(dialogTarget('session-abc'), { kind: 'session', sessionId: 'session-abc', href: './?session=session-abc' })
  assert.deepEqual(dialogTarget('src-e994ea80e11e'), { kind: 'session', sessionId: 'src-e994ea80e11e', href: './?session=src-e994ea80e11e' })
  assert.deepEqual(dialogTarget(undefined), { kind: 'new', href: NEW_SESSION_PATH })
  // Заявку ведёт внешний агент через MCP (ADR-0023) — чат портала для неё не заводим.
  assert.deepEqual(dialogTarget('mcp-1a2b'), { kind: 'new', href: '/' })
})

test('новая сессия — без справки о каталоге и без создания', async () => {
  let asked = 0
  const get = () => ({ list: { getSnapshot: () => { asked++; return { phase: 'ready', byId: {} } }, subscribe: () => () => {} }, create: async () => { throw new Error('не нужен') } })
  assert.equal(await dialogHref(get, undefined), '/')
  assert.equal(asked, 0)
})

test('сессия заявки есть в DSH — ведём в неё, ничего не заводим', async () => {
  const h = harness({ phase: 'ready', byId: { 'session-abc': {} } })
  assert.equal(await dialogHref(() => h.sessions, 'session-abc'), './?session=session-abc')
  assert.deepEqual(h.created, [])
})

test('сессии src-… в DSH не было — заводим под тем же идентификатором и ведём в неё', async () => {
  const h = harness({ phase: 'ready', byId: {} })
  assert.equal(await dialogHref(() => h.sessions, 'src-e994ea80e11e'), './?session=src-e994ea80e11e')
  assert.deepEqual(h.created, [{ sessionId: 'src-e994ea80e11e' }])
})

test('каталог ещё догружается — ждём готовности и существующую сессию не дублируем', async () => {
  const state = { phase: 'pending', byId: {} }
  const h = harness(state)
  const pending = dialogHref(() => h.sessions, 'session-abc')
  state.byId = { 'session-abc': {} }
  h.settle()
  assert.equal(await pending, './?session=session-abc')
  assert.deepEqual(h.created, [])
})

test('DSH отказал завести сессию или завёл под другим id — ошибка, с доски не уходим', async () => {
  const refused = harness({ phase: 'ready', byId: {} }, async () => { throw new Error('нет места') })
  await assert.rejects(dialogHref(() => refused.sessions, 'src-1'), /DSH не смог завести чат заявки: нет места/)
  const renamed = harness({ phase: 'ready', byId: {} }, async () => 'other')
  await assert.rejects(dialogHref(() => renamed.sessions, 'src-1'), /другим идентификатором/)
})
