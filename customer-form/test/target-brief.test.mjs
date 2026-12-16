import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = await mkdtemp(join(tmpdir(), 'prepare-brief-'))
process.env.DSH_HOME = root
process.env.BFT_SKILLS_PATH = fileURLToPath(new URL('../../skills', import.meta.url))
const { prepareTargetBrief } = await import('../lib-test/target-brief.js')
const { fastFiles, fastState, FAST_ROOT } = await import('../lib-test/bft-fast.js')
const { approveFastRequest, portalHooks } = await import('../lib-test/fast-approval.js')
test.after(() => rm(root, { recursive: true, force: true }))

test('редакция → бриф для проверки → явное согласование запускает сборку', async () => {
  const files = fastFiles(FAST_ROOT, 'zayavka-10')
  const revision = 'target-' + 'a'.repeat(32)
  const dir = join(files.dir, 'target-drafts', revision)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'document.md'), [
    '# Кинобилеты', '## Бизнес-Требования', '- БТ-1. Доступ к билету.', '## План демонстрации', '1. Открыть билет.',
    '## Функциональные требования', '| ID | Требование |', '|---|---|', '| ФТ-4 | Скачать билет. |',
  ].join('\n'))
  await assert.rejects(prepareTargetBrief(10, 'target-' + 'b'.repeat(32)), /Редакция изменилась/)
  await Promise.all([prepareTargetBrief(10, revision), prepareTargetBrief(10, revision)])
  const pending = await fastState(files)
  assert.ok(pending.rev)
  assert.equal(pending.approvedAt, undefined)
  assert.match(await readFile(files.md, 'utf8'), /ФТ-4 \|.*Скачать билет/)
  const jobs = []
  portalHooks.startDeep = async (ticket, session) => { jobs.push([ticket.taskId, session]); return true }
  await approveFastRequest({ async comment() {}, async attach() {} }, { taskId: 10 }, 'test-session')
  await prepareTargetBrief(10, revision)
  assert.ok((await fastState(files)).approvedAt)
  assert.deepEqual(jobs, [[10, 'test-session']])
  await (await import('../lib-test/workspace-mirror.js')).mirrorRequest(10, 'test-session')
  delete portalHooks.startDeep
})
