// Что видит PO: карточка доски, фильтры, сведения и история детальной страницы (model.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bftDocLabel, cardFilter, cardView, docStates, historyOf, ownerLabel, sessionInfoOf, unassigned, waitingLabel } from '../lib/model.js'

const NOW = Date.parse('2026-12-04T12:00:00+03:00')
const ago = (days) => new Date(NOW - days * 86400_000).toISOString()
const anna = { id: 1, username: 'anna', name: 'Анна Петрова' }
const ivan = { id: 2, username: 'ivan', name: 'Иван Смирнов' }
const card = (extra = {}) => ({
  id: 9, title: 'Блок ссылок', status: 'Проработка БФТ', bucketId: 0, since: ago(1), sinceExact: true, created: ago(10),
  assignee: null, roles: { po: null, techlead: null }, roleLog: [], attachments: [], links: [], hasHtml: false, url: '', ...extra,
})

test('карточка: SLA — только при внимании или просрочке, возраст — всегда в подсказке', () => {
  const fresh = cardView('requests', card(), undefined, NOW)
  assert.equal(fresh.sla, undefined)
  assert.equal(fresh.age, '1 дн')
  assert.deepEqual(cardView('requests', card({ since: ago(9) }), undefined, NOW).sla, { tone: 'warning', label: '9 дн' })
  assert.deepEqual(cardView('requests', card({ since: ago(20), sinceExact: false }), undefined, NOW).sla, { tone: 'danger', label: '≥ 20 дн' })
})

test('карточка: роли — только назначенные, в порядке PO → техлид → аналитик', () => {
  assert.deepEqual(cardView('requests', card(), undefined, NOW).roles, [])
  const roles = cardView('requests', card({ assignee: ivan, roles: { po: anna, techlead: null } }), undefined, NOW).roles
  assert.deepEqual(roles.map((r) => [r.role.short, r.person.name]), [['PO', 'Анна Петрова'], ['АН', 'Иван Смирнов']])
})

test('карточка: «без БФТ» — только когда проработка уже должна быть', () => {
  assert.equal(cardView('requests', card({ status: 'Создан' }), undefined, NOW).link, undefined)
  assert.equal(cardView('requests', card({ status: 'Проработка БФТ' }), undefined, NOW).link, undefined)
  assert.deepEqual(cardView('requests', card({ status: 'Оценка' }), undefined, NOW).link, { kind: 'missing', text: 'без БФТ' })
  assert.deepEqual(cardView('requests', card({ links: [{ id: 40, title: 'x', status: 'Backlog' }] }), undefined, NOW).link, { kind: 'bft', id: 40, text: 'БФТ #40 · Backlog' })
  assert.deepEqual(cardView('bft', card({ links: [{ id: 1, title: 'a' }, { id: 2, title: 'b' }] }), undefined, NOW).link, { kind: 'requests', text: 'Запросов: 2' })
})

test('карточка: стадия документа; «ждём PO» — действие за владельцем доски', () => {
  const portal = { stageLabel: 'Согласование — ждём PO', lifecycle: { stage: 'x', waitingFor: ['po'], round: 1 } }
  assert.deepEqual(cardView('requests', card(), portal, NOW).stage, { text: 'Согласование — ждём PO', mine: true })
  assert.equal(cardView('requests', card(), { stageLabel: 'Диалог' }, NOW).stage.mine, false)
})

test('фильтр «Участник» ищет человека в любой из трёх ролей; «никто не назначен» — ни одной роли', () => {
  const po = card({ roles: { po: anna, techlead: null } })
  const analyst = card({ assignee: anna })
  const nobody = card()
  const byAnna = cardFilter('', '1', 'all', NOW)
  assert.equal(byAnna(po), true)
  assert.equal(byAnna(analyst), true)
  assert.equal(byAnna(nobody), false)
  assert.equal(cardFilter('', 'none', 'all', NOW)(po), false)
  assert.equal(cardFilter('', 'none', 'all', NOW)(nobody), true)
  assert.equal(unassigned(nobody), true)
  assert.equal(ownerLabel('1', [anna]), 'Анна Петрова')
  assert.equal(ownerLabel('none', []), 'Никто не назначен')
})

test('быстрые фильтры сводки и поиск по названию или #номеру', () => {
  const overdue = card({ status: 'Создан', since: ago(6) })
  const warn = card({ since: ago(8) })
  assert.equal(cardFilter('', 'all', 'overdue', NOW)(overdue), true)
  assert.equal(cardFilter('', 'all', 'overdue', NOW)(warn), false)
  assert.equal(cardFilter('', 'all', 'warning', NOW)(warn), true)
  assert.equal(cardFilter('#9', 'all', 'all', NOW)(card()), true)
  assert.equal(cardFilter('ссылок', 'all', 'all', NOW)(card()), true)
  assert.equal(cardFilter('отчёт', 'all', 'all', NOW)(card()), false)
})

test('сведения заявки: разбор sessionInfo с документами и формой; мусор мимо', () => {
  const info = sessionInfoOf({
    files: [], confluence: null, jira: null,
    demo: { title: 'Сценарий', approved: false }, bftFast: { approvedAt: null, building: true }, bftDeep: { stage: 'weird' },
    form: { state: 'sent', link: 'https://portal.example/form?id=1', publishedAt: ago(1), to: ['заказчик'], total: 4, answered: 3, unknown: 1, requiredOpen: [{}],
      inbox: { items: [{ id: 'a', at: ago(0.5), author: 'Ольга', addressees: ['заказчик'], saved: 3, unknown: 0, rebuild: { state: 'skipped', label: 'Пересборка не понадобилась' } }, { bad: true }] } },
  })
  assert.deepEqual(info.demo, { title: 'Сценарий', approved: false })
  assert.equal(info.bftDeep, null, 'неизвестная стадия — как «не собран»')
  assert.equal(info.form.requiredOpen, 1)
  assert.deepEqual(info.form.inbox.map((i) => i.rebuild.label), ['Пересборка не понадобилась'])
  assert.equal(sessionInfoOf({ form: { state: 'sent', link: 'javascript:alert(1)' } }).form.link, null)
  assert.equal('demo' in sessionInfoOf({}), false, 'старый портал: поля нет — не выдумываем «не составлен»')
})

test('документы — словами «Информации»; ждём — по-человечески', () => {
  const st = docStates({ demo: null, bftFast: null, bftDeep: { stage: 'building', finishedAt: null }, confluence: null, form: null })
  assert.deepEqual([st.demo.label, st.fast.label, st.deep.label, st.confluence.label, st.form.label], ['Не составлен', 'Не собрана', 'Собирается', 'Не опубликован', 'Вопросов нет'])
  assert.equal(waitingLabel(['customer', 'po', 'team:SEO']), 'заказчика, PO, SEO')
  assert.equal(bftDocLabel(undefined), 'задачи проработки на доске БФТ нет')
})

test('история: хроника портала и отметки ролей — новые сверху; без хроники — создание и статус', () => {
  const when = (iso) => iso.slice(0, 10)
  const c = card({ roleLog: [{ role: 'po', person: anna, at: ago(3) }] })
  const rows = historyOf(c, [{ at: ago(5), actor: 'customer', summary: 'Заявка заведена' }, { at: ago(1), actor: 'system', summary: 'Полный БФТ готов' }], when)
  assert.deepEqual(rows.map((r) => r.text), ['Полный БФТ готов', 'PO: Анна Петрова', 'Заявка заведена'])
  assert.match(rows[0].sub, /Портал$/)
  const bare = historyOf(c, undefined, when)
  assert.deepEqual(bare.map((r) => r.text), ['В статусе «Проработка БФТ»', 'PO: Анна Петрова', 'Задача заведена'])
  assert.equal(bare[0].now, true)
})
