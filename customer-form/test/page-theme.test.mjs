// Единый стиль страницы полного БФТ (ADR-0029).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withPageTheme } from '../lib-test/page-theme.js'

test('слой стиля — в конце страницы, скрипт синтаксически цел', () => {
  const page = withPageTheme('<html><body><main>БФТ</main><script>x()</script></body></html>')
  assert.ok(page.indexOf('id="bft-page-theme"') > page.indexOf('x()'), 'после остальных слоёв')
  assert.ok(page.trim().endsWith('</body></html>'))
  const js = /<script id="bft-page-theme-js">([\s\S]*?)<\/script>/.exec(page)[1]
  assert.doesNotThrow(() => new Function(js))
  assert.match(page, /nav\.cs-rail \.cs-rail-tab\{/, 'вкладки рейки перекрывают свои цвета слоёв (в т.ч. «В Confluence»)')
  assert.ok(!page.includes('#agList:empty'), 'пустая колонка агента — без пояснений (решение владельца)')
})

test('режим фрейма доски (?embed=1): рейка и кнопка агента скрыты, панели — по сообщениям шапки доски', () => {
  const page = withPageTheme('<html><body><main>БФТ</main></body></html>')
  assert.match(page, /id="bft-page-embed"/)
  assert.match(page, /html\.cs-embed nav\.cs-rail, html\.cs-embed #bftAgentBtn, html\.cs-embed \.cs-cf-btn\{ display:none/)
  // Включается только во фрейме и только с embed=1; сообщения — только своего источника.
  assert.match(page, /embed=1\(&\|\$\)\/\.test\(location\.search\)\|\|window\.parent===window\) return/)
  assert.match(page, /e\.origin!==location\.origin\|\|e\.source!==window\.parent/)
  assert.match(page, /type:"bft-embed-state"/)
  assert.ok(page.indexOf('bft-page-embed-js') < page.indexOf('</body>'), 'слой — до </body>')
})

test('фрейм доски: панель «Отгрузить в прод» открывается сообщением ship той же кнопкой страницы', () => {
  const page = withPageTheme('<html><body><main>БФТ</main></body></html>')
  const js = /<script id="bft-page-embed-js">([\s\S]*?)<\/script>/.exec(page)[1]
  assert.doesNotThrow(() => new Function(js))
  assert.match(js, /d\.panel==="ship"/)
  assert.match(js, /querySelector\("\[data-cs-cf\]"\)/, 'открывает штатной кнопкой отгрузки, логики отгрузки во фрейме нет')
  assert.match(js, /getElementById\("csCfX"\)/, 'закрывает штатным крестиком')
  assert.match(js, /shipOpen\(\)\?"ship"/, 'состояние ship уходит на доску')
  assert.match(page, /html\.cs-embed \.cs-cf-btn/, 'запасная кнопка под «Скачать» во фрейме скрыта')
})
