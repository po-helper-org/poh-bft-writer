import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('MCP принимает только доступную заявку с согласованной версией, указывает плательщика и ссылку DSH', async t => {
  process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'mcp-generation-'))
  t.after(() => rm(process.env.DSH_HOME, { recursive: true, force: true }))
  const { clientGenerationActivities } = await import('../lib-test/mcp-client-build.js')
  const { bftMcp } = await import('../lib-test/mcp-bft.js')
  const { FAST_ROOT, fastFiles, fastSlug, approveFast } = await import('../lib-test/bft-fast.js')
  const { Lifecycle } = await import('../lib-test/lifecycle.js')
  const ownersDir = join(process.env.DSH_HOME, 'customer-form')
  await mkdir(ownersDir)
  await writeFile(join(ownersDir, 'mcp-requests.json'), JSON.stringify({ 'mcp-x': { user: 'owner' } }))
  const backlog = {
    async find(id) { return id === 'mcp-x' ? { taskId: 18 } : id === 'native' ? { taskId: 29 } : undefined },
    async sessionIds() { return ['mcp-x', 'native'] },
  }
  let accepted
  const generation = {
    async startGeneration(input) { accepted = input; return { mode: input.mode, key: input.key, stage: 'queued' } },
    async generationStatus() { return { key: accepted.key, mode: 'client', stage: 'awaiting_client' } },
  }
  const tools = bftMcp({ backlog, generation, targetSource: async ticket => 'Исходная заявка ' + ticket.taskId }).tools
  const invoke = (name, args, user = 'owner') => tools.find(t => t.name === name).call(args, { user })
  const args = { request_id: '18' }
  const autonomous = JSON.parse(await invoke('bft_generate', args))
  assert.match(autonomous.key, /^target-/)
  assert.match(autonomous.document_url, /targetBft/)
  assert.equal(JSON.parse(await invoke('bft_generate', args)).key, autonomous.key)
  const { acceptTarget, readTarget, targetRevision } = await import('../lib-test/target-draft.js')
  const revision = targetRevision(autonomous.key)
  assert.equal((await acceptTarget(18, revision, 'короткий текст')).stage, 'awaiting_client')
  assert.equal(await readTarget(18, revision), undefined)
  const { CANON_SECTIONS } = await import('../lib-test/bft-deep.js')
  const sampleDraft = '# БФТ по заявке 18\n' + [...CANON_SECTIONS, 'Критерии приёмки', 'Открытые вопросы'].map(h => '## ' + h.replace(/\*$/, '') + '\nФТ-1. Покупатель находит свой билет в личном кабинете Ticketland.').join('\n')
  assert.equal((await acceptTarget(18,revision,sampleDraft)).stage,'ready')
  assert.equal(await invoke('bft_read_target', { ...args, key: autonomous.key }), sampleDraft+'\n')
  await assert.rejects(invoke('bft_read_target', { ...args, key: autonomous.key }, 'stranger'), /недоступна/)
  const next = JSON.parse(await invoke('bft_generate', { ...args, previous_key:autonomous.key, feedback:'Покупатель открывает билет' }))
  assert.notEqual(next.key, autonomous.key)
  assert.equal(await readTarget(18, revision), sampleDraft+'\n')
  accepted = undefined
  const skillsPath = fileURLToPath(new URL('../../skills', import.meta.url))
  const { goldenCanon } = await import('../lib-test/bft-deep.js')
  const sample = await readFile(join(skillsPath, 'bft-deep-swarm/examples/golden_deep_document.md'), 'utf8')
  const brief = sample.slice(0, sample.indexOf('## Проблема которую решаем'))
  const setup = async id => {
    const files = fastFiles(FAST_ROOT, fastSlug(id))
    await mkdir(files.dir, { recursive: true })
    await writeFile(files.md, brief)
    await approveFast(files)
    return files
  }
  const fast = await setup(18)
  await setup(29)
  await assert.rejects(invoke('bft_generate', { request_id: '29' }), /недоступна/)
  await assert.rejects(invoke('bft_generation_status', args, 'stranger'), /недоступна/)
  await assert.rejects(invoke('bft_submit_generated', args, 'stranger'), /недоступна/)
  assert.equal(accepted, undefined)
  const first = JSON.parse(await invoke('bft_generate', args))
  assert.equal(first.mode, 'portal')
  assert.equal(accepted.taskId, 18)
  assert.match(first.document_url, /mcp-x/)
  assert.equal(JSON.parse(await invoke('bft_generate', { request_id: 'mcp-x' })).key, first.key)
  await assert.rejects(invoke('bft_generate', { ...args, mode: 'unknown' }), /режимы/)
  await assert.rejects(invoke('bft_generate', { ...args, request_key: '../../x' }), /request_key/)
  process.env.BFT_MCP_OPERATOR_USERS = 'po'
  await invoke('bft_generate', { request_id: '29' }, 'po')
  assert.equal(accepted.sessionId, 'native')
  const client = JSON.parse(await invoke('bft_generate', { ...args, mode: 'client' }))
  assert.notEqual(first.key, client.key)
  assert.equal(client.mode, 'client')
  await assert.rejects(new Lifecycle('').startGeneration(accepted), /Temporal/)

  const job = { ...accepted, startedAt: new Date().toISOString() }
  let preparations = 0, reports = 0
  const activities = clientGenerationActivities(backlog, {
    async reportDeep() { reports++ },
    async deepInput() {
      preparations++
      return { input: { fast, slug: job.slug, skillsPath, request: 'заявка 18', context: 'P24' }, sourcesPath: '' }
    },
  })
  const prompt = await activities.prepareMcpClient(job)
  assert.match(prompt, /bft_submit_generated/)
  assert.equal(await activities.prepareMcpClient(job), prompt)
  assert.equal(preparations, 1)
  const bad = 'Неполный документ. '.repeat(60)
  const rejected = await activities.validateMcpClient(job, bad)
  assert.equal(rejected.stage, 'awaiting_client')
  assert.deepEqual(await activities.validateMcpClient(job, bad), rejected)
  await writeFile(fast.md, 'Новая версия брифа')
  await assert.rejects(activities.validateMcpClient(job, bad + 'новая попытка'), /согласование/)
  await writeFile(fast.md, brief)
  const canon = goldenCanon(sample)
  const result = await activities.validateMcpClient(job, canon)
  assert.equal(result.stage, 'ready', result.detail)
  assert.match(await readFile(join(fast.dir, job.slug + '.html'), 'utf8'), /<html/)
  assert.match(await readFile(join(fast.dir, job.slug + '.md'), 'utf8'), /Бизнес-Требования/)
  assert.deepEqual(await activities.validateMcpClient(job, canon), result)
  assert.equal(reports, 1)
})
