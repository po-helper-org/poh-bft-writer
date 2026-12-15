import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { approveFast, fastFiles } from '../lib-test/bft-fast.js'
import { transferDocuments } from '../lib-test/bft-transfer.js'
import { bftMcp } from '../lib-test/mcp-bft.js'

test('перенос сохраняет существующие черновики, версии и исходный текст, повтор безопасен', async t => {
  const root = await mkdtemp(join(tmpdir(), 'transfer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const files = fastFiles(root, 'zayavka-16'), dst = fastFiles(root, 'zayavka-32')
  await mkdir(join(files.dir,'revisions'), {recursive:true})
  await mkdir(join(dst.dir,'target-drafts'), {recursive:true})
  await writeFile(join(dst.dir,'target-drafts','existing'),'черновик')
  await writeFile(files.md,'бриф')
  await approveFast(files)
  for (const [name, data] of Object.entries({'zayavka-16.md':'полный БФТ', 'zayavka-16.html':'<h1>БФТ</h1>', 'deep.json':'{"stage":"ready"}', 'revisions/v1.md':'история'}))
    await writeFile(join(files.dir,name),data)
  const check = await transferDocuments(16,32,false,root)
  assert.deepEqual(await readdir(dst.dir),['target-drafts'])
  assert.deepEqual(await transferDocuments(16,32,true,root),check)
  assert.deepEqual(await transferDocuments(16,32,true,root),check)
  assert.equal(await readFile(join(dst.dir,'zayavka-32.md'),'utf8'),'полный БФТ')
  assert.equal(await readFile(join(dst.dir,'target-drafts','existing'),'utf8'),'черновик')
  await writeFile(join(dst.dir,'zayavka-32.md'),'новая редакция')
  await assert.rejects(transferDocuments(16,32,true,root),/другая версия/)
  await assert.rejects(transferDocuments(16,33,true,root),/другой получатель/)
  assert.equal(await readFile(join(dst.dir,'zayavka-32.md'),'utf8'),'новая редакция')
})

test('перенос доступен только оператору и отклоняет совпадающие номера', async () => {
  const tool = bftMcp({}).tools.find(t => t.name === 'bft_transfer_reviewed')
  const args = { source: 16, destination: 32, action: 'apply' }
  await assert.rejects(tool.call(args, {user: ''}), /оператор/)
  const previous = process.env.BFT_MCP_OPERATOR_USERS
  try {
    process.env.BFT_MCP_OPERATOR_USERS = 'test-op'
    await assert.rejects(tool.call({...args, destination:16},{user:'test-op'}), /разных заявок/)
  } finally {
    if (previous === undefined) delete process.env.BFT_MCP_OPERATOR_USERS
    else process.env.BFT_MCP_OPERATOR_USERS = previous
  }
})
