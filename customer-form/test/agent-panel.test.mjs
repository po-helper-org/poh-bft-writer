// Колонка «ИИ-агент» на странице полного БФТ: сама не открывается, «Комментарии» внутри,
// запасная модель — жёлтой точкой слева от замечания.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withAgent } from '../lib-test/agent-page.js'

const CFG = { sessionId: 's1', store: 'bft-comments-zayavka-1', reviseUrl: 'r', statusUrl: 's', undoUrl: 'u', sectionUrl: 'x', reviewUrl: 'v', deepAt: null }
const page = withAgent('<html><body><main>док</main></body></html>', CFG)
const js = /<script id="bft-agent">([\s\S]*?)<\/script>/.exec(page)[1]

test('скрипт колонки синтаксически цел', () => {
  assert.doesNotThrow(() => new Function(js))
})

test('отправка замечания и ревью не открывают колонку', () => {
  // Открывают её только кнопка «ИИ-агент» и восстановление после перезагрузки (была открыта).
  const opens = js.match(/setOpen\(true\)/g) || []
  assert.equal(opens.length, 1, 'только восстановление состояния')
  assert.match(js, /if\(sessionStorage\.getItem\(OPEN_KEY\)\) setOpen\(true\)/)
  assert.ok(!/sessionStorage\.setItem\(OPEN_KEY, "1"\); sessionStorage\.setItem\("bft-agent-scroll"/.test(js), 'перезагрузка не открывает закрытую колонку')
})

test('«Комментарии» — раздел колонки, пилюля в углу скрыта', () => {
  assert.match(page, /<section class="ag-comments" id="agComments" hidden>/)
  assert.match(page, /id="agSendPanel">Отправить ИИ-агенту</)
  assert.match(page, /\.promptbox > #panelToggle,\.promptbox > #panel\{display:none!important\}/)
  assert.match(js, /\$\("agCBox"\)\.appendChild\(list\)/)
  assert.match(page, /id="agCount"/)
})

test('запасная модель — жёлтая точка слева, не строка под замечанием', () => {
  assert.ok(!page.includes('ag-note'))
  assert.match(js, /class="ag-warn" title="/)
  assert.match(page, /#bftAgent \.ag-warn\{position:absolute;left:-11px/)
})

test('записи компактны по умолчанию и раскрываются по клику', () => {
  assert.match(page, /#bftAgent \.ag-rev:not\(\.open\) \.ag-main\{display:-webkit-box;-webkit-line-clamp:2/)
  assert.match(page, /#bftAgent \.ag-rev:not\(\.open\) \.ag-txt small,#bftAgent \.ag-rev:not\(\.open\) \.ag-model,#bftAgent \.ag-rev:not\(\.open\) \.ag-link\{display:none\}/)
  assert.match(js, /openRevs\[id\] = !openRevs\[id\]/)
  assert.match(js, /data-rev="' \+ esc\(r\.id\)/)
})
