import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { savedReference, setReference } from '../lib-test/request-references.js'
import { readJiraLink, readConfluenceLink } from '../lib-test/request-links.js'

test('связи заявки сохраняются независимо; ссылка на страницу не отмечает БФТ опубликованным', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'request-refs-'))
  try {
    const wiki = 'https://wiki.example.test/display/TEAM/Brief'
    const jira = 'https://jira.example.test'
    await Promise.all([setReference(dir, 'jira', 'PO-29', jira), setReference(dir, 'confluence', wiki), setReference(dir, 'external', 'INI-172')])
    assert.equal((await readJiraLink(dir)).url, jira + '/browse/PO-29')
    assert.equal(await savedReference(dir, 'confluence'), wiki)
    assert.equal(await readConfluenceLink(dir), null)
    assert.equal(await savedReference(dir, 'external'), 'INI-172')
    await assert.rejects(setReference(dir, 'confluence', 'некорректная ссылка'), RangeError)
    assert.equal(await savedReference(dir, 'confluence'), wiki)
    await setReference(dir, 'external', '')
    assert.equal(await savedReference(dir, 'external'), '')
  } finally { await rm(dir, { recursive: true, force: true }) }
})
