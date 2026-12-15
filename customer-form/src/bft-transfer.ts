// Перенос готового документа. Архив исходной заявки сохраняется, файлы назначения
// публикуются без перезаписи. Повтор после сбоя сверяет уже перенесённые байты.
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, link, lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fastFiles, fastSlug, fastState, FAST_ROOT } from './bft-fast.js'
import { DUPLICATE_FILE } from './duplicates.js'
import { deepFiles, readDeepState } from './bft-deep.js'

const hash = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex')
const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'

async function existingHash(path: string) {
  try {
    if (!(await lstat(path)).isFile()) throw new Error('Вместо файла найден другой объект: ' + path)
    return await hash(path)
  } catch (err) { if (!missing(err)) throw err }
}

export async function transferDocuments(from: number, to: number, apply: boolean, root = FAST_ROOT) {
  if (![from,to].every(n => Number.isSafeInteger(n) && n > 0) || from === to) throw new Error('Нужны две разные заявки')
  const source = fastSlug(from), target = fastSlug(to)
  const src = fastFiles(root, source), dst = fastFiles(root, target)
  const deep = await readDeepState(deepFiles(src, source))
  if (deep?.stage !== 'ready' || !(await fastState(src))?.approvedAt) throw new Error('У исходной заявки нет готового полного БФТ с согласованным брифом')
  const marker = 'transfer-to.json'
  const reservation = join(src.dir, marker)
  const checkReservation = async () => {
    try {
      const saved = JSON.parse(await readFile(reservation,'utf8'))
      if (saved.destination !== to) throw new Error('У этой заявки уже выбран другой получатель')
    } catch (err) { if (!missing(err)) throw err }
  }
  await checkReservation()
  const plan: { src: string; dst: string; digest: string }[] = []
  async function walk(dir: string, dest: string) {
    try {
      if (!(await lstat(dest)).isDirectory()) throw new Error('Конфликт каталога ' + dest)
    } catch (err) { if (!missing(err)) throw err }
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (dir === src.dir && entry.name === marker) continue
      const input = join(dir, entry.name)
      if (dir === src.dir && [DUPLICATE_FILE, 'assistant-merge-pending.json'].includes(entry.name)) {
        const mark = JSON.parse(await readFile(input,'utf8'))
        if (mark.of !== to) throw new Error('У источника уже есть другой оригинал')
        continue
      }
      const name = entry.name.replace(new RegExp('^' + source + '(?=[.-])'), target)
      // Квитанции запусков ссылаются на workflow исходной заявки.
      const history = dir === src.dir && /^(?:mcp-deep-|confluence-publish\.json$)/.test(name)
      const output = history ? join(dest, 'transfer-history', source, name) : join(dest, name)
      if (entry.isDirectory()) { await walk(input, output); continue }
      if (!entry.isFile()) throw new Error('Неподдерживаемый тип файла: ' + entry.name)
      if (dir === src.dir && name === 'form.json') throw new Error('У источника есть связанная форма или другой перенос: ' + name)
      const digest = await hash(input)
      const current = await existingHash(output)
      if (current !== undefined && current !== digest) throw new Error('У получателя уже есть другая версия файла ' + name)
      plan.push({ src: input, dst: output, digest })
    }
  }
  await walk(src.dir, dst.dir)
  const md = plan.find(f => f.dst === deepFiles(dst, target).md)
  if (!md || !plan.some(f => f.dst === deepFiles(dst, target).html)) throw new Error('Не найдены текст или страница полного БФТ')
  if (apply) {
    const receipt = reservation + '.' + randomUUID()
    try {
      await writeFile(receipt, JSON.stringify({ destination: to }), { flag: 'wx' })
      try { await link(receipt,reservation) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err }
      await checkReservation()
    } finally { await unlink(receipt).catch(() => {}) }

    // Состояние ready становится доступно, когда все составляющие уже опубликованы.
    plan.sort((a,b) => Number(a.dst === deepFiles(dst,target).state) - Number(b.dst === deepFiles(dst,target).state))
    for (const f of plan) {
      if (await existingHash(f.dst) === f.digest) continue
      await mkdir(dirname(f.dst), { recursive: true })
      const tmp = f.dst + '.transfer-' + randomUUID()
      try {
        await copyFile(f.src, tmp)
        if (await hash(tmp) !== f.digest) throw new Error('Исходная версия изменилась в ходе переноса')
        try { await link(tmp, f.dst) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err }
        if (await existingHash(f.dst) !== f.digest) throw new Error('Конфликт записи: ' + f.dst)
      } finally { await unlink(tmp).catch(() => {}) }
    }
  }
  return { files: plan.length, markdown_sha256: md.digest, revisions: plan.filter(f => f.src.startsWith(join(src.dir,'revisions') + '/') && f.src.endsWith('.md') && dirname(f.src) === join(src.dir,'revisions')).length }
}
