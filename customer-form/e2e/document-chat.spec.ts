import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { withAgent } from '../src/agent-page.js'

for (const mode of ['fast', 'deep']) for (const inline of [false, true]) test(`${inline ? 'Замечание у точки перенесённого БФТ' : 'Правка из бокового чата'} — модель ${mode}`, async ({ page }, info) => {
  const origin = 'http://portal.test'
  const cfg = {
    sessionId: 'session-a',
    store: 'bft-comments-zayavka-32',
    deepAt: null,
    reviseUrl: '/revise',
    statusUrl: '/status',
    undoUrl: '/undo',
    sectionUrl: '/sections',
    reviewUrl: '/review',
    modelLabels: { fast: 'zai-coding · glm-5.3-flash', deep: 'zai-coding · glm-5.3' },
  }
  let doc = '<html><body><main><h2 id="one">Первый</h2><p>До правки</p><h2 id="two">Второй</h2></main></body></html>'
  if (inline) {
    const md = info.outputPath('zayavka-16.md')
    const output = info.outputPath('preview.html')
    writeFileSync(md, '# БФТ\n\n## Первый\n\n[УТОЧНИТЬ: показатель эффекта]\n\n## Второй\n\nСоседний текст\n')
    execFileSync('python3', ['../skills/bft-writer/scripts/bft-html-export.py', md, '-o', output])
    doc = readFileSync(output, 'utf8')
    const rev = /var DOC_REV = "([^"]+)"/.exec(doc)![1]
    await page.addInitScript((rev) => {
      const source = 'bft-comments-zayavka-16'
      localStorage.setItem(source + '-rev', rev)
      localStorage.setItem(source, JSON.stringify([{ ts: 'old', section: 'Первый', text: 'Замечание до переноса' }]))
    }, rev)
    await page.route('https://cdn.jsdelivr.net/**', route => route.abort())
  }
  const html = withAgent(doc, cfg)
  const first = inline ? 'sec-1' : 'one'
  const second = inline ? 'sec-2' : 'two'
  const section = inline ? 'Первый' : 'Документ'
  let submitted = 0
  let remarks: { section: string; text: string; ref?: string }[] = []
  const text = 'Уточни первый раздел'
  await page.route(origin + '/preview?*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }))
  await page.route(origin + '/revise', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ sessionId: 'session-a', mode, remarks: [{ section, text }] })
    if (inline) expect(route.request().postDataJSON().remarks[0]).toMatchObject({ quote: '[УТОЧНИТЬ: показатель эффекта]', ref: expect.any(String) })
    remarks = route.request().postDataJSON().remarks
    submitted++
    return route.fulfill({ json: { ok: true, ids: ['r1'] } })
  })
  await page.route(origin + '/status?*', (route) =>
    route.fulfill({
      json: {
        running: false,
        items: submitted
          ? [
              {
                id: 'r1',
                at: '2026-12-15T10:00:00Z',
                kind: 'revise',
                stage: 'ready',
                edits: 1,
                remarks,
                sections: [first],
                undoable: true,
              },
            ]
          : [],
      },
    }),
  )
  await page.route(origin + '/sections?*', (route) => {
    expect(new URL(route.request().url()).searchParams.get('ids')).toBe(first)
    return route.fulfill({ json: { sections: [{ id: first, html: `<h2 id="${first}">Первый</h2><p>После правки</p>` }] } })
  })
  await page.route(origin + '/', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `
    <div id="host" data-agent-style="#bftAgent{position:static;transform:none}"></div>
    <script>addEventListener('message', e => {
      if (e.origin === location.origin && e.data.type === 'bft-agent-ready')
        document.querySelector('iframe').contentDocument.dispatchEvent(new CustomEvent('bft-mount-agent',{detail:document.getElementById('host')}));
    })</script><iframe src="/preview?agentDock=1"></iframe>`,
    }),
  )
  const initial = page.waitForResponse((response) => response.url().startsWith(origin + '/status?'))
  await page.goto(origin)
  await initial
  const preview = page.frameLocator('iframe')
  await preview.locator('#' + second).evaluate((el) => el.setAttribute('data-before-edit', 'yes'))
  const picker = page.getByRole('combobox', { name: 'Модель правки' })
  await expect(picker).toHaveValue('fast')
  await expect(picker.locator('option:checked')).toHaveText('Быстрая · glm-5.3-flash')
  if (mode === 'deep') await picker.selectOption({ label: 'Вдумчивая · glm-5.3' })
  const input = page.getByRole('textbox', { name: 'Правка БФТ' })
  if (inline) {
    await expect(page.locator('#agCBox')).toContainText('Замечание до переноса')
    await preview.locator('.unc-dot').click()
    await preview.locator('#activePopover textarea').fill(text)
    await preview.getByRole('button', { name: 'Сохранить', exact: true }).click()
  } else {
    await input.fill(text)
    await input.press('Enter')
  }
  await expect(preview.getByText('После правки')).toBeVisible()
  await expect(preview.locator('#' + second)).toHaveAttribute('data-before-edit', 'yes')
  await expect(page.locator('.ag-prompt')).toHaveText(text)
  await page.locator('.ag-receipt summary').click()
  await expect(page.getByRole('button', { name: 'Откатить' })).toBeVisible()
  expect(submitted).toBe(1)
})
