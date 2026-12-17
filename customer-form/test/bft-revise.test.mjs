// ИИ-агент правок полного БФТ (ADR-0021, ADR-0024): замечание → правка раздела «найти → заменить» → проверки → страница, откат.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFile, mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applyEdits, applyScoped, canUndo, dshModel, mdSections, mergeResults, newErrors, newRevision, normalizeRemarks, parseEdits, planQueue, queueRemarks, reviewDue, reviewPrompt, revisePrompt, reviseDeep, revisionsContext, scopeFor, sinceReview, undoRevision } from '../lib-test/bft-revise.js'
import { withAgent } from '../lib-test/agent-page.js'
import { ProviderHealth } from '../lib-test/provider-health.js'
import { check, checkContext } from '../lib-test/canon-check.js'

const SKILLS = resolve(import.meta.dirname, '../../skills')
const GOLDEN = join(SKILLS, 'bft-deep-swarm/examples/golden_deep_document.md')
const RISK_ROW = '| Состав технических развилок реализации блока не определён, оценка и слот разработки не подтверждены | Средняя | Высокое | Иван Орлов собирает развилки и даёт оценку до старта спринта; подтверждено PO на созвоне 08.07.2026 |'
const NEW_RISK = '| Фичефриз перед новым годом сдвигает выпуск | [УТОЧНИТЬ у PO: оценка вероятности?] | [УТОЧНИТЬ у PO: оценка влияния?] | [УТОЧНИТЬ у PO: план до фичефриза?] |'

test('замечания: обрезка, пустые мимо, лимиты', () => {
  assert.deepEqual(normalizeRemarks([{ section: ' Риски ', quote: ' «x» ', text: ' добавь риск ' }, { text: '  ' }]), [{ section: 'Риски', quote: '«x»', text: 'добавь риск' }])
  assert.equal(normalizeRemarks([]), 'нет замечаний')
  assert.match(normalizeRemarks(Array.from({ length: 31 }, () => ({ text: 'a' }))), /не больше 30/)
  assert.match(normalizeRemarks([{ text: 'x'.repeat(2001) }]), /длиннее/)
  assert.deepEqual(normalizeRemarks([{ text: 'без раздела' }]), [{ section: 'Документ', text: 'без раздела' }])
})

test('ответ модели → правки и отчёт; правка — только по уникальному фрагменту', () => {
  const answer = ['Вот правки.', '@@@ ПРАВКА', '<<<', 'строка А', '===', 'строка А2', '>>>', '@@@ ПРАВКА', '<<<', 'дубль', '===', '', '>>>',
    '@@@ ПРАВКА', '<<<', 'нет такой', '===', 'x', '>>>', '@@@ ОТЧЁТ', '```json', '[{"n":1,"status":"applied","note":"заменил"},{"n":2,"status":"bogus"}]', '```'].join('\n')
  const { edits, results } = parseEdits(answer)
  assert.equal(edits.length, 3)
  assert.deepEqual(edits[1], { find: 'дубль', replace: '' })
  assert.deepEqual(results, [{ n: 1, status: 'applied', note: 'заменил' }])
  const applied = applyEdits('строка А\nдубль\nдубль\n', edits)
  assert.equal(applied.doc, 'строка А2\nдубль\nдубль\n')
  assert.equal(applied.applied, 1)
  assert.deepEqual(applied.failed.map((f) => f.split(':')[0]), ['встречается не один раз', 'не найден'])
})

test('итог по замечаниям — последний круг главнее; без отчёта — «не отчитался»', () => {
  const merged = mergeResults(3, [[{ n: 1, status: 'skipped', note: 'не нашёл' }, { n: 2, status: 'applied', note: 'ok' }], [{ n: 1, status: 'applied', note: 'со второго раза' }]])
  assert.deepEqual(merged.map((r) => r.status), ['applied', 'applied', 'skipped'])
  assert.match(merged[2].note, /не отчитался/)
})

test('новые ошибки — только те, которых не было до правки', () => {
  const before = [{ code: 'CN001', level: 'ERROR', message: 'старое' }, { code: 'W1', level: 'WARN', message: 'w' }]
  const after = [{ code: 'CN001', level: 'ERROR', message: 'старое' }, { code: 'CT002', level: 'ERROR', message: 'новое' }, { code: 'W2', level: 'WARN', message: 'w2' }]
  assert.deepEqual(newErrors(before, after).map((f) => f.code), ['CT002'])
})

test('промт: замечания с номерами, документ без frontmatter, повтор — с причинами', () => {
  const p = revisePrompt('---\na: 1\n---\n# Док\n', [{ section: 'Риски', quote: 'фрагмент', text: 'добавь' }], { failed: ['не найден: «x»'], errors: ['ERROR CT002 y'] })
  assert.match(p.user, /1\. \[Риски\] \(по фрагменту: «фрагмент»\) добавь/)
  assert.ok(!p.user.includes('a: 1'))
  assert.match(p.user, /ДОПОЛНИТЕЛЬНЫЕ правки[\s\S]*не найден: «x»[\s\S]*ERROR CT002/)
  assert.match(p.system, /@@@ ПРАВКА/)
})

test('правки PO уходят в контекст полной пересборки', () => {
  const r = { ...newRevision([{ section: 'Риски', text: 'фичефриз' }], 'Алексей'), stage: 'ready', results: [{ n: 1, status: 'applied', note: 'строка в Рисках' }] }
  const failed = { ...newRevision([{ section: 'X', text: 'не вошло' }]), stage: 'failed' }
  const ctx = revisionsContext([r, failed])
  assert.match(ctx, /^Правки PO к прошлой версии/)
  assert.match(ctx, /\[Риски\] фичефриз → строка в Рисках \(Алексей\)/)
  assert.ok(!ctx.includes('не вошло'))
  assert.equal(revisionsContext([failed]), '')
})

/** Папка заявки с полным БФТ (эталон навыка) и страницей ревью. */
async function request() {
  const dir = await mkdtemp(join(tmpdir(), 'revise-'))
  const fast = { dir, md: join(dir, 'golden-fast.md'), html: join(dir, 'golden-fast.html'), personas: '', requirements: '', approval: join(dir, 'approval.json'), primary: join(dir, 'primary.json'), contextMap: '' }
  await copyFile(GOLDEN, fast.md)
  await copyFile(GOLDEN, join(dir, 'golden.md'))
  await writeFile(join(dir, 'golden.html'), '<html>старая</html>')
  await writeFile(join(dir, 'deep.json'), JSON.stringify({ stage: 'ready', startedAt: '2026-11-20T10:00:00Z', finishedAt: '2026-11-20T10:10:00Z' }))
  return fast
}
const fakeLlm = (answers) => {
  const calls = []
  return {
    calls,
    prepareCall: async () => ({
      config: {},
      stream: (opts) => (async function* () {
        calls.push(opts.messages[0].content[0].text)
        const text = answers[Math.min(calls.length - 1, answers.length - 1)]
        for (let i = 0; i < text.length; i += 500) yield { type: 'text-delta', text: text.slice(i, i + 500) }
        yield { type: 'finish', reason: 'stop' }
      })(),
    }),
  }
}
const edit = (find, replace) => `@@@ ПРАВКА\n<<<\n${find}\n===\n${replace}\n>>>`

test('правка документа: строка риска внесена, копия прежней версии, страница пересобрана, откат возвращает', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const revision = newRevision([{ section: 'Риски', text: 'добавь фичефриз перед новым годом' }], 'Алексей')
  const llm = fakeLlm([`${edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"строка в Рисках"}]`])
  const progress = []
  const done = await reviseDeep({ model: dshModel(llm, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision, onProgress: async (u) => { progress.push(u) } })
  assert.equal(done.stage, 'ready', done.error)
  assert.equal(done.edits, 1)
  assert.deepEqual(done.results.map((r) => r.status), ['applied'])
  assert.equal(done.scope, 'Риски')
  assert.deepEqual(done.changes, [{ find: RISK_ROW, replace: `${RISK_ROW}\n${NEW_RISK}` }])
  const md = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  assert.ok(md.includes(NEW_RISK))
  assert.ok(!(await readFile(join(fast.dir, 'golden.html'), 'utf8')).includes('старая'), 'страница ревью пересобрана')
  assert.ok((await readdir(join(fast.dir, 'revisions'))).includes(`${revision.id}.md`), 'копия прежней версии')
  const deep = JSON.parse(await readFile(join(fast.dir, 'deep.json'), 'utf8'))
  assert.notEqual(deep.finishedAt, '2026-11-20T10:10:00Z')
  assert.ok(Array.isArray(deep.questions))
  assert.ok(progress.some((p) => p.stage === 'checking'))
  assert.match(llm.calls[0], /1\. \[Риски\] добавь фичефриз/)
  assert.ok(!llm.calls[0].includes('## Проблема которую решаем'), 'модель видит только свой раздел')
  assert.match(llm.calls[0], /Разделы документа:[\s\S]*- Проблема которую решаем/)
  await undoRevision(SKILLS, fast, 'golden', [done], done.id)
  assert.ok(!(await readFile(join(fast.dir, 'golden.md'), 'utf8')).includes(NEW_RISK), 'откат вернул прежнюю версию')
})

test('ненайденный фрагмент — второй круг; правка, ломающая шаблон, — документ не тронут', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const before = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  // 1-й круг: фрагмента нет → 2-й круг добирает.
  const two = fakeLlm([`${edit('нет такого фрагмента', 'x')}\n@@@ ОТЧЁТ\n[]`, `${edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"со второго круга"}]`])
  const ok = await reviseDeep({ model: dshModel(two, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'фичефриз' }]), onProgress: async () => {} })
  assert.equal(ok.stage, 'ready', ok.error)
  assert.equal(two.calls.length, 2)
  assert.match(two.calls[1], /не найден: «нет такого фрагмента»/)
  // Удалить раздел целиком — шаблон ломается в обоих кругах → ошибка, документ прежний.
  const after = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  const breaking = fakeLlm([`${edit('## Риски', '## Что-то другое')}\n@@@ ОТЧЁТ\n[]`])
  await assert.rejects(reviseDeep({ model: dshModel(breaking, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'переименуй' }]), onProgress: async () => {} }), /не прошли проверку шаблона/)
  assert.equal(await readFile(join(fast.dir, 'golden.md'), 'utf8'), after)
  assert.notEqual(after, before)
})

test('проза без блоков и отчёта — второй круг требует формат, правка вносится', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const two = fakeLlm(['Посмотрел раздел: замечание уже учтено, менять ничего не нужно.', `${edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"со второго круга"}]`])
  const ok = await reviseDeep({ model: dshModel(two, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'фичефриз' }]), onProgress: async () => {} })
  assert.equal(ok.stage, 'ready', ok.error)
  assert.equal(ok.edits, 1)
  assert.equal(two.calls.length, 2)
  assert.match(two.calls[1], /не содержал ни одного блока/)
})

test('проза оба круга — честная ошибка «не в формате», документ не тронут', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const before = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  const prose = fakeLlm(['Посмотрел документ: замечание уже учтено, менять ничего не нужно.'])
  await assert.rejects(reviseDeep({ model: dshModel(prose, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'фичефриз' }]), onProgress: async () => {} }), /не в формате правок/)
  assert.equal(await readFile(join(fast.dir, 'golden.md'), 'utf8'), before)
})

// ── Правка без отчёта (заявка #32, 17:03: правка легла, отчёта не было — колонка сказала «не отчитался») ──

test('правка без отчёта — второй круг требует отчёт; отчёт пришёл — applied со словом модели', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const two = fakeLlm([
    edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`),
    '@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"строка риска добавлена"}]',
  ])
  const ok = await reviseDeep({ model: dshModel(two, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'добавь риск фичефриза перед новым годом' }]), onProgress: async () => {} })
  assert.equal(ok.stage, 'ready', ok.error)
  assert.equal(ok.edits, 1)
  assert.equal(two.calls.length, 2, 'без отчёта — второй круг')
  assert.match(two.calls[1], /не было блока «@@@ ОТЧЁТ»/)
  assert.equal(ok.results[0].status, 'applied')
  assert.match(ok.results[0].note, /строка риска добавлена/)
})

test('правка без отчёта оба круга — итог по факту документа: applied с пометкой, а не «не отчитался»', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const two = fakeLlm([
    edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`),
    edit('нет такого фрагмента', 'x'),
  ])
  const ok = await reviseDeep({ model: dshModel(two, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'добавь риск фичефриза перед новым годом' }]), onProgress: async () => {} })
  assert.equal(ok.stage, 'ready', ok.error)
  assert.equal(ok.edits, 1)
  assert.equal(ok.results[0].status, 'applied', 'документ изменён по замечанию — не placeholder')
  assert.match(ok.results[0].note, /внесено 1 правка по замечанию; модель не дала отчёта — проверьте результат/)
  assert.ok((await readFile(join(fast.dir, 'golden.md'), 'utf8')).includes(NEW_RISK))
})

test('отчёт с переводом строки и незэкейпленной кавычкой в note; маркер без Ё и строчной — объекты извлекаются', () => {
  const answer = ['@@@ ОТЧЕТ', '[{"n":1,"status":"applied","note":"заменил на', '«фразу "точно" целиком»"},', '{"n":2,"status":"skipped","note":"не трогал"}]'].join('\n')
  const { results } = parseEdits(answer)
  assert.deepEqual(results, [
    { n: 1, status: 'applied', note: 'заменил на\n«фразу ' },
    { n: 2, status: 'skipped', note: 'не трогал' },
  ])
  const lower = parseEdits('@@@ отчет\n[{"n":1,"status":"already","note":"ок"}]')
  assert.deepEqual(lower.results, [{ n: 1, status: 'already', note: 'ок' }])
})

test('колонка агента: перед </body>, адреса и ключ замечаний, конфиг не ломает скрипт', () => {
  const page = withAgent('<html><body><main>док</main></body></html>', { sessionId: 's</script><b>', store: 'bft-comments-zayavka-1', reviseUrl: 'customer-form.bftRevise', statusUrl: 'customer-form.bftReviseStatus', undoUrl: 'customer-form.bftReviseUndo', sectionUrl: 'customer-form.bftReviseSection', reviewUrl: 'customer-form.bftReview', settingsUrl: 'customer-form.admin?to=settings', deepAt: null })
  assert.ok(page.indexOf('id="bftAgentBtn"') < page.indexOf('</body>'))
  assert.match(page, /"store":"bft-comments-zayavka-1"/)
  assert.ok(!page.includes('s</script><b>'))
  assert.match(page, /Отправить ИИ-агенту/)
  assert.match(page, /Проведите полное ревью требований для согласованности/)
  assert.match(page, /"sectionUrl":"customer-form.bftReviseSection"/)
  assert.match(page, /id="agSettings"[^>]*>Настройки</)
  assert.match(page, /"settingsUrl":"customer-form.admin\?to=settings"/)
  assert.ok(!/Укажите имя|Ваше имя|замечаний со страницы|Выделите текст в документе/.test(page), 'без имени и пояснений')
})

const DOC = ['---', 'a: 1', '---', '# Док', 'вступление', '## Проблема которую решаем', 'текст про витрину', '## Функциональные требования', '| ФТ-1 | витрина | x |', '| ФТ-2 | отчёт | y |', '```', '## не заголовок', '```', '## Риски', '| r | — | — | — |', ''].join('\n')

test('разделы: ## вне ```, раздел замечания — по заголовку, строке или цитате; «Документ» без цитаты — весь', () => {
  assert.deepEqual(mdSections(DOC).map((s) => s.title), ['', 'Проблема которую решаем', 'Функциональные требования', 'Риски'])
  const title = (r) => scopeFor(DOC, r).map((s) => s.title)
  assert.deepEqual(title({ section: 'Риски', text: 'x' }), ['Риски'])
  assert.deepEqual(title({ section: 'Функциональные требования* · ФТ-2', text: 'x' }), ['Функциональные требования'])
  assert.deepEqual(title({ section: 'Документ', quote: 'про витрину', text: 'x' }), ['Проблема которую решаем'])
  assert.deepEqual(title({ section: 'Документ', text: 'x' }), [])
  assert.deepEqual(title({ section: 'Документ', text: 'В разделе «Риски» добавь риск' }), ['Риски'])
  assert.deepEqual(title({ section: 'Нет такого', text: 'x' }), [])
})

test('правка в пределах раздела: уникальность — в разделе, чужой раздел не трогается', () => {
  const doc = DOC.replace('| r | — | — | — |', '| r | — | — | — |\n| ФТ-2 | отчёт | y |')
  const risks = scopeFor(doc, { section: 'Риски', text: 'x' })
  const out = applyScoped(doc, risks, [{ find: '| ФТ-2 | отчёт | y |', replace: '| ФТ-2 | отчёт | z |' }, { find: 'текст про витрину', replace: 'чужое' }])
  assert.equal(out.applied, 1)
  assert.match(out.failed[0], /не найден/)
  assert.ok(out.doc.includes('| ФТ-2 | отчёт | y |\n```'), 'строка в ФТ не тронута')
  assert.ok(out.doc.endsWith('| ФТ-2 | отчёт | z |\n'))
  assert.deepEqual(out.changes, [{ find: '| ФТ-2 | отчёт | y |', replace: '| ФТ-2 | отчёт | z |' }])
  // Весь документ: frontmatter не правится.
  assert.equal(applyScoped(doc, [], [{ find: 'a: 1', replace: 'a: 2' }]).applied, 0)
})

test('очередь: одно замечание — одна задача; точка ревью — после локальных правок; откат — последней по копии, иначе обратной заменой', () => {
  const tasks = queueRemarks([{ section: 'Риски', text: 'a' }, { section: 'ФТ', text: 'b' }], 'PO')
  assert.equal(tasks.length, 2)
  assert.deepEqual(tasks.map((t) => [t.kind, t.stage, t.remarks.length]), [['revise', 'queued', 1], ['revise', 'queued', 1]])
  const ready = (r, extra) => ({ ...r, stage: 'ready', edits: 1, backup: `${r.id}.md`, ...extra })
  const a = ready(tasks[0], { changes: [{ find: 'x', replace: 'x2' }] })
  const b = ready(tasks[1], { changes: [{ find: 'y', replace: '' }] })
  assert.equal(reviewDue([a, b]), true)
  assert.deepEqual(sinceReview([a, b]).map((r) => r.id), [a.id, b.id])
  assert.equal(canUndo([a, b], b.id), true, 'последняя — по копии')
  assert.equal(canUndo([a, b], a.id), true, 'из середины — обратной заменой')
  const c = ready(newRevision([{ section: 'X', text: 'c' }]), { changes: [{ find: 'z', replace: '' }] })
  assert.equal(canUndo([c, a], c.id), false, 'удаление из середины обратной заменой не найти')
  const review = { ...newRevision([], 'PO', 'review'), stage: 'ready', edits: 0 }
  assert.equal(reviewDue([a, b, review]), false)
  const undo = { ...newRevision([], 'PO', 'undo'), stage: 'ready', undoOf: b.id }
  assert.equal(canUndo([a, b, undo], b.id), false, 'откаченное второй раз не откатить')
  assert.match(reviewPrompt('# Док\n', [a]).user, /Локальные правки с прошлого ревью:\n- \[Риски\] a/)
})

test('правки подряд: вторая знает изменённые разделы страницы; откат первой из середины — обратной заменой', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const first = newRevision([{ section: 'Риски', text: 'фичефриз' }])
  const one = await reviseDeep({ model: dshModel(fakeLlm([`${edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ok"}]`]), { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: first, onProgress: async () => {} })
  assert.equal(one.stage, 'ready', one.error)
  assert.equal(one.sections, undefined, 'прежней страницы не было — перезагрузка целиком')
  const SECOND = '| Второй риск от PO | [УТОЧНИТЬ у PO: вероятность?] | [УТОЧНИТЬ у PO: влияние?] | [УТОЧНИТЬ у PO: митигация?] |'
  const two = await reviseDeep({ model: dshModel(fakeLlm([`${edit(NEW_RISK, `${NEW_RISK}\n${SECOND}`)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ok"}]`]), { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'второй риск от PO' }]), onProgress: async () => {} })
  assert.equal(two.stage, 'ready', two.error)
  assert.equal(two.sections?.length, 1, 'изменился один раздел')
  const html = await readFile(join(fast.dir, 'golden.html'), 'utf8')
  assert.match(html, new RegExp(`<h2 id="${two.sections[0]}">[^<]*Риски`))
  // Откат первой: её вставка (строка NEW_RISK) с тех пор не менялась — вернуть RISK_ROW без неё.
  const res = await undoRevision(SKILLS, fast, 'golden', [one, two], one.id)
  const md = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  assert.ok(!md.includes(NEW_RISK), 'первая правка отменена')
  assert.ok(md.includes(SECOND), 'вторая правка осталась')
  assert.deepEqual(res.sections, two.sections)
})

test('замечание к строке SMART: модель видит выбранную строку и меняет только её', async () => {
  const fast = await request()
  const path = join(fast.dir, 'golden.md')
  const before = await readFile(path, 'utf8')
  const quote = 'Обновления на сайте — в течение суток'
  const text = 'Обновления на сайте — в течение часа'
  const revision = newRevision([{ section: 'Документ', quote, text, ref: 'inline-smart' }])
  const llm = fakeLlm([edit(quote, text) + '\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"Срок уточнён"}]'])
  const result = await reviseDeep({ model: dshModel(llm, { provider: 'zai-coding', model: 'glm-5.3-flash' }), skillsPath: SKILLS, fast, slug: 'golden', revision, onProgress: async () => {} })
  assert.equal(result.edits, 1)
  assert.match(llm.calls[0], /M \(Measurable\)/)
  assert.doesNotMatch(llm.calls[0], /S \(Specific\)/)
  const undated = md => md.replace(/^synced: .*$/m, '')
  assert.equal(undated(await readFile(path, 'utf8')), undated(before.replace(quote, text)))
})

// ── Цитата-якорь запер скоуп в одну строку (заявка #32: «перемести покупателя…», а цитата — строка «Акторов») ──

test('цитата-строка, а правка в другом месте раздела: круг 2 видит весь раздел, якорь снят', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const revision = newRevision([{ section: 'План демонстрации', quote: 'Посетитель сайта', text: 'перемести посетителя в крайнюю левую часть, с него начинается действие', ref: 'c-1' }])
  // Круг 1: модель видит только строку «Акторов» и честно отказывается — plantuml не показан.
  // Круг 2: весь раздел «План демонстрации» — посетитель объявлен первым участником.
  const two = fakeLlm([
    '@@@ ОТЧЁТ\n[{"n":1,"status":"skipped","note":"правка — позиция участника на диаграмме plantuml, а показана только строка таблицы акторов"}]',
    `${edit('actor "Контент-менеджер" as CM\nparticipant "Карточка в Direct" as Direct\nparticipant "Страница на сайте" as Site\nactor "Посетитель сайта" as Visitor', 'actor "Посетитель сайта" as Visitor\nactor "Контент-менеджер" as CM\nparticipant "Карточка в Direct" as Direct\nparticipant "Страница на сайте" as Site')}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"Посетитель объявлен первым слева"}]`,
  ])
  const done = await reviseDeep({ model: dshModel(two, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision, onProgress: async () => {} })
  assert.equal(done.stage, 'ready', done.error)
  assert.equal(two.calls.length, 2, 'первый круг без правок — второй с полного раздела')
  assert.ok(!two.calls[0].includes('@startuml'), 'круг 1 — только строка таблицы с цитатой')
  assert.match(two.calls[1], /@startuml/, 'круг 2 — весь раздел, plantuml показан')
  assert.equal(done.results[0].status, 'applied')
  assert.ok((done.edits ?? 0) >= 1)
  const md = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  assert.ok(md.includes('actor "Посетитель сайта" as Visitor\nactor "Контент-менеджер" as CM'), 'посетитель — первый участник слева')
})

test('модель не ответила — правит запасная', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const broken = { label: 'haiku', complete: async () => { throw new Error('нет ключа') } }
  const spare = dshModel(fakeLlm([`${edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ok"}]`]), { provider: 'deep', model: 'm' })
  const done = await reviseDeep({ model: broken, fallback: spare, skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'фичефриз' }]), onProgress: async () => {} })
  assert.equal(done.stage, 'ready', done.error)
  assert.equal(done.model, 'deep · m')
})

test('закончился баланс — правит запасная, пометка в колонке, провайдер пропускается до сброса', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const health = new ProviderHealth()
  let calls = 0
  const broke = { label: 'requesty · haiku', provider: 'requesty', complete: async () => { calls++; throw Object.assign(new Error('Insufficient balance'), { statusCode: 402 }) } }
  const reply = `${edit(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ok"}]`
  const spare = () => dshModel(fakeLlm([reply]), { provider: 'zai', model: 'glm' })
  const one = await reviseDeep({ model: broke, fallback: spare(), health, skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'фичефриз' }]), onProgress: async () => {} })
  assert.equal(one.stage, 'ready', one.error)
  assert.equal(one.model, 'zai · glm')
  assert.match(one.notice, /У requesty закончился баланс — правила запасная модель zai · glm/)
  assert.ok(health.isExhausted('requesty'))
  // Следующая правка — сразу на запасную, к пустому провайдеру не идём.
  const fast2 = await request()
  const two = await reviseDeep({ model: broke, fallback: spare(), health, skillsPath: SKILLS, fast: fast2, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'фичефриз' }]), onProgress: async () => {} })
  assert.equal(two.stage, 'ready', two.error)
  assert.equal(calls, 1, 'второй раз не звонили')
  assert.equal(health.list()[0].provider, 'requesty')
})

test('баланс кончился и у запасной — понятная ошибка, документ не тронут', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const before = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  const empty = (provider) => ({ label: provider, provider, complete: async () => { throw new Error(`HTTP 402: {"error":"payment required"}`) } })
  await assert.rejects(
    reviseDeep({ model: empty('requesty'), fallback: empty('zai'), health: new ProviderHealth(), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Риски', text: 'фичефриз' }]), onProgress: async () => {} }),
    /У провайдера zai закончился баланс.*Настройки → Модели ИИ/,
  )
  assert.equal(await readFile(join(fast.dir, 'golden.md'), 'utf8'), before)
})

test('риск, названный PO, — законная строка «Рисков» (RK003); без замечания PO — нет', { skip: !existsSync(GOLDEN) }, async () => {
  const golden = await readFile(GOLDEN, 'utf8')
  const doc = golden.replace(RISK_ROW, `${RISK_ROW}\n${NEW_RISK}`)
  const rk = (po) => check(doc, checkContext({ fastMd: golden, primary: { args: {} }, ...(po ? { po } : {}) })).errors.filter((f) => f.code === 'RK003' && /Фичефриз/.test(f.message))
  assert.equal(rk().length, 1, 'без слов PO строка риска без источника')
  assert.equal(rk(['Открытый риск: фичефриз перед новым годом сдвигает выпуск']).length, 0)
})

// ── Удаление требования (заявка #15: «убери ФТ-5» >30 раз «не прошли проверку шаблона») ──

const FT3 = '| ФТ-3 | Поведение блока при удалении/архивации карточки | Средний (предварительно) | Судьба блока «Вопрос-ответ» при удалении или архивации карточки события, площадки, персоны не обсуждалась | `[УТОЧНИТЬ у Ивана Орлова: блок удаляется вместе с карточкой или остаётся в архиве?]` | БТ-1, ИТ-1 |'
const FT4 = '| ФТ-4 | Конкурентное редактирование блока | Низкий (предварительно) | Поведение при одновременном редактировании блока несколькими пользователями Direct не обсуждалось на встрече | `[УТОЧНИТЬ у Ивана Орлова: что видит второй редактор при одновременной правке?]` | БТ-1, ПТ-1 |'
const REMOVE_FT3 = { section: 'Функциональные требования* · ФТ-3', text: 'Судьба карточки — не про этот БФТ, убери ФТ-3' }
const lint = async (path) => {
  const { lintDoc } = await import('../lib-test/bft-deep.js')
  return (await lintDoc(join(SKILLS, 'bft-writer/scripts/bft-lint.py'), path)).findings
}

test('каскад удаления: строка о требовании — целиком, ссылки — из ячеек и прозы, номера не сдвигаются', async () => {
  const { cascadeRemoval, definedIds, remapIds, renumbering } = await import('../lib-test/bft-revise.js')
  const doc = ['---', 'a: ФТ-2', '---', '## Бизнес-Требования', '| ID | Наим | Связанные |', '|---|---|---|', '| БТ-1 | x | ПТ-1, ФТ-1, ФТ-2, ФТ-3 |', '| БТ-2 | y | ФТ-2 |',
    '## Функциональные требования', '| ID | Наим | Связанные |', '|---|---|---|', '| ФТ-1 | один | БТ-1 |', '| ФТ-3 | три | БТ-1 |', 'Модерация живёт в ФТ-1 и ФТ-2.', 'Пробел закрыт (см. ФТ-2).',
    '## Якоря истины', '| Утверждение | Источник |', '|---|---|', '| Два (ФТ-2) | не подтверждено |', '| Один (ФТ-1) | заказчик |', ''].join('\n')
  const out = cascadeRemoval(doc, new Set(['ФТ-2']))
  assert.ok(out.doc.startsWith('---\na: ФТ-2\n---\n'), 'frontmatter не трогаем')
  assert.ok(out.doc.includes('| БТ-1 | x | ПТ-1, ФТ-1, ФТ-3 |'))
  assert.ok(out.doc.includes('| БТ-2 | y | — |'), 'пустая ячейка — «—», колонок столько же')
  assert.ok(out.doc.includes('Модерация живёт в ФТ-1.'))
  assert.ok(out.doc.includes('Пробел закрыт.'))
  assert.ok(!out.doc.includes('| Два (ФТ-2)'), 'якорь удалённого требования — целиком')
  assert.ok(out.doc.includes('| Один (ФТ-1) | заказчик |'))
  assert.ok(out.changes.some((c) => c.replace === '' && c.find.startsWith('| Два (ФТ-2)')))
  assert.deepEqual([...definedIds(doc)], ['БТ-1', 'БТ-2', 'ФТ-1', 'ФТ-3'])
  // Модель удалила ФТ-2 и перенумеровала ФТ-3 → ФТ-2: отображение назад.
  const renum = renumbering(doc, doc.replace('| ФТ-3 | три |', '| ФТ-2 | три |'))
  assert.deepEqual([...renum], [['ФТ-2', 'ФТ-3']])
  assert.equal(remapIds('ФТ-2, ФТ-3, ФТ-20', new Map([['ФТ-2', 'ФТ-3'], ['ФТ-3', 'ФТ-4']])), 'ФТ-3, ФТ-4, ФТ-20')
})

test('удаление строки таблицы не оставляет пустую строку — следующие строки остаются в таблице', () => {
  const doc = '## ФТ\n| ID | Наим |\n|---|---|\n| ФТ-1 | a |\n| ФТ-2 | b |\n| ФТ-3 | c |\n'
  const out = applyScoped(doc, [], [{ find: '| ФТ-2 | b |', replace: '' }])
  assert.equal(out.doc, '## ФТ\n| ID | Наим |\n|---|---|\n| ФТ-1 | a |\n| ФТ-3 | c |\n')
  assert.deepEqual(out.changes, [{ find: '| ФТ-2 | b |\n', replace: '' }])
  assert.equal(applyScoped(doc, [], [{ find: 'b', replace: '' }]).doc.includes('| ФТ-2 |  |'), true, 'часть строки — как раньше')
})

test('что просит убрать замечание: ID после глагола, «убери это требование» — строка раздела; итог — по документу', async () => {
  const { removalRequest, settleResult } = await import('../lib-test/bft-revise.js')
  assert.deepEqual(removalRequest({ section: 'Функциональные требования* · ФТ-5', text: 'Доставка билета никак не связана с этим БФТ, убери ФТ-5' }), ['ФТ-5'])
  assert.deepEqual(removalRequest({ section: 'Документ', text: 'удали ФТ-5 и ФТ-7, а в ПТ-1 поправь формулировку' }), ['ФТ-5', 'ФТ-7'])
  assert.deepEqual(removalRequest({ section: 'Функциональные требования* · ФТ-5', text: 'убери это требование' }), ['ФТ-5'])
  assert.deepEqual(removalRequest({ section: 'Функциональные требования* · ФТ-5', text: 'Механизм отправки не входит в зону БФТ' }), [])
  const applied = { n: 1, status: 'applied', note: 'ФТ-5 удалён' }
  const none = { changed: true, failed: [], stillThere: [], cascaded: [], opened: [] }
  assert.equal(settleResult(applied, { ...none, changed: false, failed: ['не найден: «x»'] }).status, 'skipped', 'ложного «внесено» без правок нет')
  assert.match(settleResult(applied, { ...none, changed: false, failed: ['не найден: «x»'] }).note, /документ не изменился \(не найден/)
  const left = settleResult({ n: 1, status: 'already', note: '' }, { ...none, changed: false, stillThere: ['ФТ-5'] })
  assert.deepEqual([left.status, left.note], ['skipped', 'ФТ-5 остался в документе — правка не внесена'])
  const opened = settleResult(applied, { ...none, cascaded: ['ФТ-5'], opened: ['Бронирование не проходит'] })
  assert.equal(opened.status, 'question')
  assert.match(opened.note, /ссылки на ФТ-5 в других разделах убраны; открыто: ветка «Бронирование не проходит»/)
})

test('«убери ФТ-3»: модель правит только свой раздел — ссылки в БТ-1 и «что если» убираются каскадом, TR001 нет', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const llm = fakeLlm([`${edit(FT3, '')}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ФТ-3 удалён"}]`])
  const done = await reviseDeep({ model: dshModel(llm, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([REMOVE_FT3]), onProgress: async () => {} })
  assert.equal(done.stage, 'ready', done.error)
  assert.equal(llm.calls.length, 1, 'с первого круга')
  assert.equal(done.scope, 'Функциональные требования*')
  assert.equal(done.results[0].status, 'applied')
  assert.match(done.results[0].note, /ссылки на ФТ-3 в других разделах убраны/)
  const md = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  assert.ok(!/ФТ-3(?!\d)/.test(md), 'ни строки, ни ссылок')
  assert.ok(md.includes(FT4), 'ФТ-4 остался ФТ-4')
  assert.ok(md.includes('(см. ФТ-4)'))
  assert.ok(md.includes('| ПТ-1, ПТ-2, ФТ-1, ФТ-2, ФТ-4 |'), 'БТ-1 «Связанные» без ФТ-3')
  assert.deepEqual((await lint(join(fast.dir, 'golden.md'))).filter((f) => f.code === 'TR001'), [])
})

test('«убери ФТ-3» с перенумерацией ФТ-4 → ФТ-3: номер возвращается, ссылки на ФТ-4 целы', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const llm = fakeLlm([`${edit(`${FT3}\n${FT4}`, FT4.replace('| ФТ-4 |', '| ФТ-3 |'))}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"удалён, номера сдвинуты"}]`])
  const done = await reviseDeep({ model: dshModel(llm, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([REMOVE_FT3]), onProgress: async () => {} })
  assert.equal(done.stage, 'ready', done.error)
  const md = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  assert.ok(md.includes(FT4))
  assert.ok(!md.includes(FT3))
  assert.ok(md.includes('(см. ФТ-4)'))
  assert.deepEqual((await lint(join(fast.dir, 'golden.md'))).filter((f) => f.code === 'TR001'), [])
})

test('модель удалила лишнее требование — круг повторяется, ссылки на лишнее не тронуты', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const llm = fakeLlm([
    `${edit(`${FT3}\n${FT4}`, '')}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"удалил ФТ-3 и ФТ-4"}]`,
    `${edit('| ФТ-2 |', '| ФТ-2 |')}\n@@@ ОТЧЁТ\n[]`,
  ])
  await assert.rejects(reviseDeep({ model: dshModel(llm, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([REMOVE_FT3]), onProgress: async () => {} }), /удалены ФТ-4 — замечание о них не говорит/)
  assert.match(llm.calls[1], /удалены ФТ-4 — замечание о них не говорит: верни их строки/)
  assert.ok((await readFile(join(fast.dir, 'golden.md'), 'utf8')).includes(FT3), 'документ не тронут')
})

test('ложного «без правок ✓» нет: агент отчитался «внесено», а фрагмент не лёг — «не внесено» с причиной', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await request()
  const llm = fakeLlm([`${edit('| ФТ-3 | нет такой строки |', '')}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ФТ-3 удалён"}]`])
  const done = await reviseDeep({ model: dshModel(llm, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([REMOVE_FT3]), onProgress: async () => {} })
  assert.equal(done.stage, 'ready')
  assert.equal(done.edits, 0)
  assert.equal(done.results[0].status, 'skipped')
  assert.match(done.results[0].note, /^ФТ-3 остался в документе — правка не внесена \(не найден/)
})

// ── Удаление требования из скелета «Критичных требований» (заявка #32: «удали ПТ-2» — SK001 возвращал строку) ──

const PT2 = '| ПТ-2 | Просмотр вопросов на сайте | **Когда** я (посетитель сайта) открываю страницу события, площадки или персоны **Я хочу** видеть опубликованные вопросы и не видеть скрытые **Чтобы** получить ответ на вопрос сразу на странице | Если вопросов нет — блока на странице нет, остальное работает как обычно (Summary) | БТ-1 |'
/** Скелет «Критичных требований» в fast-копии — как в брифе bft-fast (заявка #32). */
async function requestWithSkeleton() {
  const fast = await request()
  const skeleton = ['### Критичные требования (скелет на цитатах)', '', '| ID | ASIS (сейчас) | TOBE (после) | Связанные | Источник (цитата) |', '|---|---|---|---|---|',
    '| БТ-1 | [ASIS не озвучен] | Контент-менеджер управляет вопросами без релиза |  | Заказчик: «добавлять, редактировать, переставлять порядок и скрыть вопрос» |',
    '| ПТ-2 | [ASIS не озвучен] | Посетитель сайта видит опубликованные вопросы на странице события | БТ-1 | Заказчик: «видеть опубликованные вопросы» |', ''].join('\n')
  await writeFile(fast.md, `${(await readFile(fast.md, 'utf8')).trimEnd()}\n\n${skeleton}`)
  return fast
}

test('«удали ПТ-2» из скелета «Критичных требований»: SK001 не валяет круг, удаление устоит, note — про скелет', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await requestWithSkeleton()
  const llm = fakeLlm([`${edit(PT2, '')}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ПТ-2 удалён"}]`])
  const done = await reviseDeep({ model: dshModel(llm, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Пользовательские требования* · ПТ-2', text: 'удали ПТ-2 требования' }]), onProgress: async () => {} })
  assert.equal(done.stage, 'ready', done.error)
  assert.equal(llm.calls.length, 1, 'SK001 не гоняет второй круг — ID назван в замечании')
  assert.equal(done.results[0].status, 'applied')
  assert.ok((done.edits ?? 0) >= 1)
  assert.match(done.results[0].note, /скелет «Критичных требований», удалён по распоряжению PO/)
  const md = await readFile(join(fast.dir, 'golden.md'), 'utf8')
  assert.ok(!/ПТ-2(?!\d)/.test(md), 'ни строки, ни ссылок')
  assert.ok(md.includes('| ПТ-1, ФТ-1, ФТ-2, ФТ-3, ФТ-4 |'), 'БТ-1 «Связанные» без ПТ-2')
})

test('замечание называет ПТ-2, но удаления не просит: SK001 охраняет скелет как раньше', { skip: !existsSync(GOLDEN) }, async () => {
  const fast = await requestWithSkeleton()
  const PT1 = '| ПТ-1 | Управление вопросами на карточке | **Когда** я (контент-менеджер Direct) работаю с карточкой события, площадки или персоны **Я хочу** добавить, отредактировать, переставить порядок и скрыть вопрос **Чтобы** публиковать актуальные ответы без обращения к разработке | Изменение применяется на сайте в течение суток (НФТ-1) | БТ-1 |'
  const two = fakeLlm([
    `${edit(`${PT1}\n${PT2}`, PT1)}\n@@@ ОТЧЁТ\n[{"n":1,"status":"applied","note":"ПТ-2 удалён"}]`,
    `${edit(PT1, PT1)}\n@@@ ОТЧЁТ\n[]`,
  ])
  await assert.rejects(
    reviseDeep({ model: dshModel(two, { provider: 'x', model: 'y' }), skillsPath: SKILLS, fast, slug: 'golden', revision: newRevision([{ section: 'Пользовательские требования* · ПТ-2', text: 'ПТ-2 сформулируй иначе' }]), onProgress: async () => {} }),
    /правки не прошли проверку шаблона[\s\S]*SK001/,
  )
  assert.match(two.calls[1], /SK001/, 'второй круг требует вернуть скелетный ID')
  assert.ok((await readFile(join(fast.dir, 'golden.md'), 'utf8')).includes(PT2), 'документ не тронут')
})

test('очередь: то же замечание не ставится второй раз; дважды не вышедшее на этой версии — отказ с причиной', async () => {
  const remark = { section: 'Функциональные требования* · ФТ-5', text: 'убери ФТ-5' }
  const same = { ...remark, text: '  Убери  ФТ-5 ' }
  const [a] = queueRemarks([remark])
  const first = planQueue([], [a, ...queueRemarks([same])])
  assert.equal(first.add.length, 1, 'дубль в одном запросе схлопнут')
  assert.deepEqual(first.ids, [a.id, a.id])
  const again = planQueue([{ ...a, stage: 'writing' }], queueRemarks([same]))
  assert.deepEqual([again.add.length, again.ids], [0, [a.id]], 'в работе — его id, новой задачи нет')
  const [inline] = queueRemarks([{ ...remark, ref: 'point-1' }])
  assert.deepEqual(planQueue([{ ...inline, stage: 'ready' }], [inline]).ids, [inline.id])
  assert.equal(planQueue([inline], queueRemarks([{ ...remark, ref: 'point-2' }])).add.length, 1)
  const fail = (at) => ({ ...newRevision([remark]), stage: 'failed', error: 'правки не прошли проверку шаблона:\n142: ERROR TR001 x', finishedAt: at })
  const list = [fail('2026-12-04T10:00:00Z'), fail('2026-12-04T10:01:00Z')]
  const refused = planQueue(list, queueRemarks([remark]), '2026-12-04T09:00:00Z')
  assert.equal(refused.add.length, 0)
  assert.match(refused.refused[0], /уже 2 раза не прошло на этой версии документа: правки не прошли проверку шаблона:; 142: ERROR TR001 x/)
  assert.equal(planQueue(list, queueRemarks([remark]), '2026-12-04T11:00:00Z').add.length, 1, 'после выкладки — можно снова')
  const changed = { ...newRevision([{ section: 'Риски', text: 'x' }]), stage: 'ready', edits: 1, finishedAt: '2026-12-04T10:05:00Z' }
  assert.equal(planQueue([...list, changed], queueRemarks([remark])).add.length, 1, 'документ изменился — можно снова')
  assert.equal(planQueue(list, queueRemarks([{ section: 'Риски', text: 'другое' }]), '').add.length, 1)
})

test('колонка: не вышедшее замечание само не уходит снова (ни из этой вкладки, ни из соседней)', () => {
  const page = withAgent('<html><body></body></html>', { sessionId: 's', store: 'k', reviseUrl: 'r', statusUrl: 's', undoUrl: 'u', sectionUrl: 'x', reviewUrl: 'v', settingsUrl: '', deepAt: null })
  assert.match(page, /FAIL_KEY = CFG\.store \+ "-agent-failed"/)
  assert.match(page, /function pending\(\)\{[^\n]*failed\.indexOf\(c\.ts\) < 0/, 'автоотправка не берёт не вышедшие')
  assert.match(page, /if\(again\.length\)\{ markFailed\(again\)/)
  assert.ok(!/sentSet\(\)\.filter\(function\(ts\)\{ return !retry/.test(page), 'неудача больше не снимает отметку «отправлено»')
  assert.match(page, /list \|\| pending\(\)\.concat\(retryable\(\)\)/, 'кнопка — с не вышедшими')
})

test('замечание можно передать большой модели после двух неудач быстрой', () => {
  const remarks = [{ section: 'Документ', text: 'Согласуй противоречия' }]
  const [fast] = queueRemarks(remarks)
  const [deep] = queueRemarks(remarks, 'PO', 'deep')
  const failed = { ...fast, stage: 'failed', finishedAt: new Date().toISOString() }
  assert.equal(planQueue([failed, failed], [fast]).add.length, 0)
  assert.deepEqual(planQueue([failed, failed], [deep]).add, [deep])
  assert.deepEqual(planQueue([fast], [deep]).add, [deep])
  assert.equal(planQueue([deep], [deep]).add.length, 0)
})

test('для вдумчивой правки GLM получает high и увеличенный бюджет ответа', async () => {
  let options
  const llm = { prepareCall: async config => {
    options = config
    return { config, stream: async function* () { yield { type: 'text-delta', text: 'OK' } } }
  } }
  const model = dshModel(llm, { provider: 'zai-coding', model: 'glm-5.3' }, 32_000, 'high')
  await model.complete({ system: 'Проверь разделы', user: 'Устрани повторы' }, new AbortController().signal, () => {})
  assert.deepEqual(options, { provider: 'zai-coding', model: 'glm-5.3', reasoningEffort: 'high', maxTokens: 32_000 })
})
