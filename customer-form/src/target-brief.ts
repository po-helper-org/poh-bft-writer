// Первичные требования для ревью из зафиксированной редакции заявки.
import { link, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { buildFast, fastFiles, fastSlug, fastState, FAST_ROOT, SKILLS_PATH, type FastRequirement } from './bft-fast.js'
import { latestTarget, readTarget, targetUrl } from './target-draft.js'

function section(md: string, title: string): string[] {
  const block = md.split(/^##\s+/m).slice(1).find(part => part.split('\n', 1)[0]?.trim().replace(/\*$/, '').toLowerCase() === title.toLowerCase())
  return (block?.slice(block.indexOf('\n') + 1) ?? '').split('\n').map(line => line.trim()).filter(Boolean)
}
const stripList = (s: string) => s.replace(/^(?:[-*]|\d+[.)])\s+/, '')

export function briefFromTarget(md: string) {
  const title = (md.match(/^#\s+(.+)$/m)?.[1] ?? '').replace(/^\[БФТ\]\s*№\s*\d+\s*[·:—-]?\s*/i, '').trim()
  const requirements: FastRequirement[] = []
  const groups = [['БТ', 'Бизнес-Требования'], ['ПТ', 'Пользовательские требования'], ['ИТ', 'Требования к интерфейсам'], ['ФТ', 'Функциональные требования'], ['НФТ', 'Нефункциональные требования']] as const
  for (const [prefix, heading] of groups) {
    const lines = section(md, heading)
    const used = new Set<number>()
    const rowId = new RegExp('^(?:' + (prefix === 'ПТ' ? 'П[ТР]' : prefix) + ')[-‑–](\\d+)')
    const entries = lines.filter((line, i) => !line.startsWith('|') || (!/^\|[\s:|-]+$/.test(line) && !/^\|[\s:|-]+$/.test(lines[i + 1] ?? '')))
      .map(line => stripList(line).replace(/\*\*/g, '').replace(/^\|\s*|\s*\|$/g, ''))
    const reserved = new Set(entries.map(line => Number(rowId.exec(line)?.[1])).filter(Boolean))
    let next = 1
    for (const entry of entries) {
      const explicit = rowId.exec(entry)
      let number = Number(explicit?.[1])
      if (!number || used.has(number)) {
        while (used.has(next) || reserved.has(next)) next++
        number = next++
      }
      used.add(number)
      const value = entry.slice(explicit?.[0].length ?? 0).replace(/^\s*[.|:—–-]\s*/, '').replace(/\s*\|\s*/g, ' — ').trim()
      if (value) requirements.push({ id: prefix + '-' + number, tobe: value, source: 'Раздел «' + heading + '», «' + entry + '»' })
    }
  }
  const steps = section(md, 'План демонстрации').map(stripList)
  const boundaries = section(md, 'Проблема которую решаем').filter(line => /^(?:[-*]\s*)?(?:Границ|В рамках|Вне рамок)/i.test(line))
  const purpose = requirements.find(row => row.id.startsWith('БТ-'))?.tobe ?? title
  return { input: { title, smart: { s: purpose }, requirements, personas: [], boundaries }, steps }
}

const preparing = new Map<number, Promise<void>>()
export function prepareTargetBrief(taskId: number, revision: string): Promise<void> {
  const active = preparing.get(taskId)
  if (active) return active
  const job = prepare(taskId, revision).finally(() => preparing.delete(taskId))
  preparing.set(taskId, job)
  return job
}
async function prepare(taskId: number, revision: string) {
  const slug = fastSlug(taskId)
  const files = fastFiles(FAST_ROOT, slug)
  if (await fastState(files)) return
  if ((await latestTarget(taskId))?.revision !== revision) throw new Error('Редакция изменилась. Обновите заявку.')
  const md = await readTarget(taskId, revision)
  if (!md) throw new Error('Редакция пока недоступна.')
  const { input, steps } = briefFromTarget(md)
  const url = targetUrl(taskId, revision)
  const staging = await mkdtemp(join(FAST_ROOT, '.brief-'))
  try {
    const built = await buildFast({ ...input, documentation: ['[Исходная редакция БФТ](' + url + ')'] }, {
      slug, skillsPath: SKILLS_PATH, howToDemo: steps, source: url, draftSource: true,
    }, staging)
    if (!built.ok) throw new Error(built.errors)
    if (await fastState(files)) return
    await mkdir(files.dir, { recursive: true })
    // Готовность определяется наличием markdown. Публикуем его последним.
    for (const name of ['html', 'requirements', 'personas', 'md'] as const) {
      try { await link(built.files[name], files[name]) }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
    }
  } finally { await rm(staging, { recursive: true, force: true }) }
}
