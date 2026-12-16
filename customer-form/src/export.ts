/** Export the same document view that the portal displays. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export type ExportFormat = 'md' | 'docx' | 'pdf'
export const EXPORT_TYPES: Record<ExportFormat, string> = {
  md: 'text/markdown; charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
}
const run = promisify(execFile)

export async function exportDocument(mdPath: string, format: ExportFormat, sessionId: string, doc: 'fast' | 'deep'): Promise<string> {
  const portal = process.env.BFT_PORTAL_INTERNAL_URL || `http://127.0.0.1:${process.env.DSH_PORT || 3080}`
  const url = new URL('/api/customer-form.bftFast', portal)
  url.search = new URLSearchParams({ session: sessionId, view: doc, snapshot: doc, embed: '1' }).toString()
  const res = await fetch(url, { headers: { host: '127.0.0.1:' + (process.env.DSH_PORT || 3080) }, signal: AbortSignal.timeout(30000), redirect: 'error' })
  if (!res.ok || res.headers.get('x-bft-document') !== doc) throw new Error('HTML выбранной версии БФТ ещё не готов')
  const page = await res.text()
  const main = /<main\b[^>]*>[\s\S]*?<\/main>/i.exec(page)?.[0]
  if (!main || !/<h1\b/i.test(main)) throw new Error('В HTML нет документа БФТ')
  const css = [...(page.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(match => match[1]).join('\n')
  const snapshot = JSON.stringify({ main, css, doc })
  const revision = createHash('sha256').update(snapshot).digest('hex')
  const dir = dirname(mdPath)
  const out = join(dir, `${basename(mdPath, '.md')}.export-v4-${revision}.${format}`)
  if (await access(out).then(() => true, () => false)) return out
  const temp = await mkdtemp(join(dir, '.export-'))
  try {
    const input = join(temp, 'snapshot.json')
    const result = join(temp, `document.${format}`)
    await writeFile(input, snapshot, { mode: 0o600 })
    await run(process.execPath, [fileURLToPath(new URL('../scripts/export-document.mjs', import.meta.url)), input, result], { timeout: 90000, maxBuffer: 1 << 20 })
    await rename(result, out)
    return out
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
