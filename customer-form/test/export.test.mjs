import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { exportDocument } from '../lib-test/export.js'

test('Выгрузка берёт выбранную HTML-редакцию и учитывает правки страницы при неизменном Markdown', async () => {
  let main = '<main><h1>БФТ №1</h1><p>Первая редакция</p></main>', edition = 'deep'
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    assert.equal(url.pathname, '/api/customer-form.bftFast')
    assert.equal(url.searchParams.get('session'), 'test-1')
    assert.equal(url.searchParams.get('view'), 'deep')
    assert.equal(url.searchParams.get('embed'), '1')
    res.writeHead(200, { 'x-bft-document': edition })
    res.end('<html><head><style>p{color:black}</style></head><body>' + main + '</body></html>')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const original = process.env.BFT_PORTAL_INTERNAL_URL
  const dir = await mkdtemp(join(tmpdir(), 'bft-export-test-'))
  process.env.BFT_PORTAL_INTERNAL_URL = 'http://127.0.0.1:' + server.address().port
  try {
    for (const paragraph of ['Первая редакция', 'Редакция после правки']) {
      main = '<main><h1>БФТ №1</h1><p>' + paragraph + '</p></main>'
      const revision = createHash('sha256').update(JSON.stringify({ main, css: 'p{color:black}', doc: 'deep' })).digest('hex')
      const cached = join(dir, 'bft.export-v4-' + revision + '.md')
      await writeFile(cached, paragraph)
      assert.equal(await exportDocument(join(dir, 'bft.md'), 'md', 'test-1', 'deep'), cached)
    }
    edition = 'fast'
    await assert.rejects(exportDocument(join(dir, 'bft.md'), 'md', 'test-1', 'deep'), /HTML выбранной версии/)
  } finally {
    server.close()
    if (original === undefined) delete process.env.BFT_PORTAL_INTERNAL_URL
    else process.env.BFT_PORTAL_INTERNAL_URL = original
    await rm(dir, { recursive: true, force: true })
  }
})
