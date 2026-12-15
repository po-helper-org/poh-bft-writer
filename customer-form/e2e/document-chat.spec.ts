import { expect, test } from '@playwright/test'
import { withAgent } from '../src/agent-page.js'

test('правка из бокового чата обновляет только выбранный раздел в предпросмотре', async ({ page }) => {
  const origin = 'http://portal.test'
  const cfg = {
    sessionId: 'session-a',
    store: 'test-comments',
    deepAt: null,
    reviseUrl: '/revise',
    statusUrl: '/status',
    undoUrl: '/undo',
    sectionUrl: '/sections',
    reviewUrl: '/review',
  }
  const html = withAgent(
    '<html><body><main><h2 id="one">Первый</h2><p>До правки</p><h2 id="two">Второй</h2></main></body></html>',
    cfg,
  )
  let submitted = 0
  const text = 'Уточни первый раздел'
  await page.route(origin + '/preview?*', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }))
  await page.route(origin + '/revise', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ sessionId: 'session-a', remarks: [{ section: 'Документ', text }] })
    submitted++
    return route.fulfill({ json: { ok: true } })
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
                remarks: [{ section: 'Документ', text }],
                sections: ['one'],
                undoable: true,
              },
            ]
          : [],
      },
    }),
  )
  await page.route(origin + '/sections?*', (route) => {
    expect(new URL(route.request().url()).searchParams.get('ids')).toBe('one')
    return route.fulfill({ json: { sections: [{ id: 'one', html: '<h2 id="one">Первый</h2><p>После правки</p>' }] } })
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
  await preview.locator('#two').evaluate((el) => el.setAttribute('data-before-edit', 'yes'))
  const input = page.getByRole('textbox', { name: 'Правка БФТ' })
  await input.fill(text)
  await input.press('Enter')
  await expect(preview.getByText('После правки')).toBeVisible()
  await expect(preview.locator('#two')).toHaveAttribute('data-before-edit', 'yes')
  await expect(page.getByText(text, { exact: true })).toBeVisible()
  await page.getByText(text, { exact: true }).click()
  await expect(page.getByRole('button', { name: 'Откатить' })).toBeVisible()
  expect(submitted).toBe(1)
})
