// Одно и то же замечание не уходит ИИ-агенту по кругу (revise-guard.ts, agent-page.ts). Запуск: npm test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { screenRemarks, exhaustedMessage, REMARK_FAIL_LIMIT } from '../lib-test/revise-guard.js'
import { withAgent } from '../lib-test/agent-page.js'

const remark = { section: 'Функциональные требования', text: 'убери пункт', ref: '1700000000000' }
const rev = (id, stage, ref = remark.ref, error) => ({ id, kind: 'revise', at: '2026-01-01T00:00:00.000Z', remarks: [{ ...remark, ref }], stage, ...(error ? { error } : {}) })

test('новое замечание — новая правка; без ref — всегда новая', () => {
  const s = screenRemarks([rev('a', 'failed', 'other')], [remark, { section: 'Документ', text: 'из поля' }], false)
  assert.equal(s.fresh.length, 2)
  assert.deepEqual(s.known, [])
})

test('в очереди или уже внесено — не заводим вторую, отвечаем id', () => {
  assert.deepEqual(screenRemarks([rev('q', 'queued')], [remark], false).known, ['q'])
  assert.deepEqual(screenRemarks([rev('r', 'ready')], [remark], false).known, ['r'])
  assert.equal(screenRemarks([rev('q', 'queued')], [remark], false).fresh.length, 0)
})

test('«writing» — в работе, только пока агент идёт; после рестарта — можно отправить снова', () => {
  assert.deepEqual(screenRemarks([rev('w', 'writing')], [remark], true).known, ['w'])
  assert.equal(screenRemarks([rev('w', 'writing')], [remark], false).fresh.length, 1)
})

test(`не вышло ${REMARK_FAIL_LIMIT} раза — отказ с последней ошибкой, меньше — пробуем ещё`, () => {
  const fails = (n) => Array.from({ length: n }, (_, i) => rev(`f${i}`, 'failed', remark.ref, `правки не прошли проверку шаблона:\n132: ERROR TR001 ссылка на ФТ-${i}`))
  assert.equal(screenRemarks(fails(REMARK_FAIL_LIMIT - 1), [remark], false).fresh.length, 1)
  const s = screenRemarks(fails(REMARK_FAIL_LIMIT), [remark], false)
  assert.equal(s.fresh.length, 0)
  assert.equal(s.exhausted[0].failures, REMARK_FAIL_LIMIT)
  assert.match(s.exhausted[0].error, new RegExp(`ФТ-${REMARK_FAIL_LIMIT - 1}`))
  assert.match(exhaustedMessage(s.exhausted), /не смог внести.*переформулируйте/)
})

test('страница: автоотправка один раз на замечание (общая метка для вкладок), повтор — только кнопкой', () => {
  const CFG = { sessionId: 's1', store: 'bft-comments-zayavka-1', reviseUrl: 'r', statusUrl: 's', undoUrl: 'u', sectionUrl: 'x', reviewUrl: 'v', deepAt: null }
  const js = /<script id="bft-agent">([\s\S]*?)<\/script>/.exec(withAgent('<html><body><main>док</main></body></html>', CFG))[1]
  assert.doesNotThrow(() => new Function(js))
  assert.match(js, /TRIED_KEY = CFG\.store \+ "-agent-tried"/)
  assert.match(js, /put\(TRIED_KEY, JSON\.stringify\(triedSet\(\)\.concat\(ts\)/, 'отправленное помечается для всех вкладок')
  assert.match(js, /baseline\.indexOf\(c\.ts\) < 0 && tried\.indexOf\(c\.ts\) < 0/, 'автоотправка пропускает уже отправлявшиеся')
  assert.match(js, /\$\("agSendPanel"\)\.addEventListener\("click", function\(\)\{ if\(pending\(\)\.length\) sendComments\(\)/, 'кнопка отправляет всё, что ждёт')
  assert.match(js, /if\(v && v\.refused\)\{ btn\.classList\.add\("fail"\); message\(v\.refused\); \}/)
})
