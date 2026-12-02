// «Информация» вкладкой правой панели: dsh передаёт телу вкладки только useTabInfo —
// свой inject у sidebar.right.pane.tab не доходит, и вкладка висела на «Загружаю…».
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
const panels = readFileSync(new URL('../src/client/panels.tsx', import.meta.url), 'utf8')

test('вкладка «Информация» в панели — InfoTab без inject', () => {
  const reg = /name: 'sidebar\.right\.pane\.tab',\s*key: INFO_TAB,\s*\}, (\w+) as/.exec(index)
  assert.ok(reg, 'регистрация вкладки без inject')
  assert.equal(reg[1], 'InfoTab')
})

test('InfoTab берёт сессию чата на экране и загрузчик клиента', () => {
  assert.match(panels, /export function InfoTab\(\): ReactElement \{\s*const sessionId = useScreenSession\(\)/)
  assert.match(panels, /setScreenSession\(sessionId\)/, 'наблюдатель чата ставит сессию')
  assert.match(index, /bftWatch\.openAcceptance = openAcceptance/)
})
