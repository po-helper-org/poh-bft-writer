import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requirementGroups } from '../lib/requirements.js'

test('одна строка на заявку, скрытые исключены, стадии основаны на артефактах', () => {
  const make = (taskId, status) => ({ key: String(taskId), title: 'Заявка ' + taskId, manual: { taskId }, status })
  const funnel = { items: ['new','queued','queued','queued','queued','queued','queued','rejected'].map((s,i) => make(i+1,s)) }
  const cards = funnel.items.map(i => ({ id: i.manual.taskId, title: i.title, links: [] }))
  const boards = { requests: { columns: [{cards}] }, bft: { columns: [{ cards: [{id:20, links:[cards[4]]}] }] } }
  const docs = (fast, deep = [], shipped = false) => ({fast:{tone:fast}, deep:{downloads:deep}, ...(shipped ? {jira:{shippedAt:'now'},confluence:{url:'link'}} : {})})
  const items = new Map([[3,{docs:docs('wait')}],[4,{docs:docs('ok')}],[5,{docs:docs('ok',['md'])}],[6,{reviewed:true,docs:docs('ok',['md'])}],[7,{docs:docs('ok',['md'],true)}],[8,{docs:docs('ok')}]])
  for (const item of items.values()) item.artifacts = []
  assert.deepEqual([...requirementGroups(funnel,boards,items)].map(([s,rows]) => [s,rows.map(r=>r.taskId)]),
    [['NEW',[1]],['TO_WORK',[2]],['REQUEST_DONE',[3]],['FAST_DONE',[4]],['DEEP_DONE',[5]],['REVIEW_DONE',[6]],['PUBLISHED',[7]]])
})
