import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatOkrPlan, okrHandoffArgs, parseOkrHandoff, quarterOptions, type OkrHandoff,
} from '../src/okr-handoff.js'

const FORM = {
  confluence: 'https://confluence.example.com/pages/viewpage.action?pageId=1',
  epic: 'https://jira.example.com/browse/PROJ-1',
  quarter: '2026-Q4',
  stages: {
    research: { sprint: null, resources: '' },
    analyze: { sprint: 2, resources: 'SA' },
    dev: { sprint: 3, resources: 'BE' },
    qa: { sprint: 4, resources: '' },
    release: { sprint: null, resources: 'RM' },
  },
  teams: 'TeamA/Платформа',
  techLeads: '',
  executors: 'Иванов',
  comment: 'Ждём команду Б',
}

function parsed(body: unknown): OkrHandoff {
  const result = parseOkrHandoff(body)
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  return result.ok ? result.value : (undefined as never)
}

test('форма разбирается: строки обрезаются, план и комментарий как есть', () => {
  const value = parsed({ ...FORM, teams: '  TeamA/Платформа ', comment: ' Ждём команду Б ' })
  assert.equal(value.teams, 'TeamA/Платформа')
  assert.equal(value.comment, 'Ждём команду Б')
  assert.deepEqual(value.stages.analyze, { sprint: 2, resources: 'SA' })
})

test('без ссылок и квартала в OKR не передаётся — причина словами', () => {
  const cases: Array<[unknown, RegExp]> = [
    [null, /форма/],
    [{ ...FORM, confluence: '' }, /Confluence/],
    [{ ...FORM, epic: 'PROJ-1' }, /эпик/],
    [{ ...FORM, quarter: 'Q4 2026' }, /2026-Q3/],
    [{ ...FORM, stages: { ...FORM.stages, dev: { sprint: 6, resources: '' } } }, /dev/],
  ]
  for (const [body, reason] of cases) {
    const result = parseOkrHandoff(body)
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, reason)
  }
})

test('план и стадии необязательны: пустая форма со ссылками и кварталом проходит', () => {
  const value = parsed({ confluence: FORM.confluence, epic: FORM.epic, quarter: '2027-Q1' })
  assert.deepEqual(value.stages.research, { sprint: null, resources: '' })
  assert.equal(value.comment, '')
  assert.equal(formatOkrPlan(value), 'quarter: 2027-Q1')
})

test('блок плана — формат карточки KR плагина OKR плюс квартал; пустые фазы не пишутся', () => {
  assert.equal(formatOkrPlan(parsed(FORM)), [
    'quarter: 2026-Q4',
    'analyze: спринт 3 / SA',
    'dev: спринт 4 / BE',
    'qa: спринт 5',
    'release: — / RM',
    'teams: TeamA/Платформа',
    'executors: Иванов',
  ].join('\n'))
})

test('одна команда task edit: стадия, план, комментарий к заметкам и только недостающие ссылки', () => {
  const args = okrHandoffArgs('PO-140', parsed(FORM), ['bft/documentation/po-140/po-140.html', FORM.epic.toUpperCase()])
  assert.deepEqual(args, [
    'task', 'edit', 'PO-140', '-s', 'OKR-ADDED',
    '--plan', formatOkrPlan(parsed(FORM)),
    '--append-notes', 'OKR: Ждём команду Б',
    '--add-ref', FORM.confluence,
    '--plain',
  ])
})

test('без комментария заметки не трогаются', () => {
  const args = okrHandoffArgs('PO-1', parsed({ ...FORM, comment: '' }), [])
  assert.equal(args.includes('--append-notes'), false)
})

test('кварталы на выбор — текущий и следующие, через границу года', () => {
  assert.deepEqual(quarterOptions(new Date('2026-09-15T12:00:00Z'), 3), ['2026-Q3', '2026-Q4', '2027-Q1'])
  assert.deepEqual(quarterOptions(new Date('2026-01-02T12:00:00Z'), 2), ['2026-Q1', '2026-Q2'])
})

test('missingRefs: регистр и пробелы не различают, запятая — не ссылка для доски', async () => {
  const { missingRefs } = await import('../src/refs.js')
  assert.deepEqual(
    missingRefs([' https://jira.example.com/browse/X-1 '], ['https://jira.example.com/browse/x-1', 'https://wiki/a', 'https://wiki/b,c', undefined, 'https://wiki/a']),
    ['https://wiki/a'],
  )
})
