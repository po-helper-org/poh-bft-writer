import { expect, test } from '@playwright/test'

// «Настройки → Confluence» (ADR-0028, дополнение): администратор добавляет рекомендуемую страницу,
// в окне отправки она первая (★). Ничего не публикует. Запуск — harness/e2e-confluence-pinned.sh.
const PORTAL = process.env.PORTAL_URL ?? 'http://127.0.0.1:3082'
const SESSION = process.env.LIVE_SESSION ?? ''
const LINK = process.env.CF_PINNED ?? ''
const PASSWORD = process.env.ADMIN_PASSWORD ?? ''

test('рекомендуемая страница из настроек — первой в окне отправки', async ({ page, context }) => {
  test.skip(!LINK || !PASSWORD, 'нужны CF_PINNED и ADMIN_PASSWORD')
  // 1–2. Портал, вход администратором. Кука выдаётся на путь за nginx (/bft/) — на loopback
  // переносим её на корень.
  await page.goto(`${PORTAL}/api/customer-form.admin`)
  await page.fill('#password', PASSWORD)
  await page.click('button[type=submit]')
  const cookies = await context.cookies()
  await context.addCookies(cookies.map((c) => ({ ...c, path: '/' })))
  expect((await (await page.request.get(`${PORTAL}/api/customer-form.adminStatus`)).json()).admin).toBe(true)

  // 3. Настройки → раздел «Confluence».
  await page.goto(`${PORTAL}/`)
  await page.waitForLoadState('networkidle').catch(() => {})
  const settings = page.getByRole('button', { name: 'Настройки' }).first()
  if (await settings.isVisible().catch(() => false)) await settings.click()
  else await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Alt+Comma' : 'Control+Alt+Comma')
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Confluence', { exact: true }).first().click()
  const section = page.locator('[data-confluence-pinned]')
  await expect(section).toBeVisible()
  await page.screenshot({ path: 'test-results/1-settings.png' })

  // 4–5. Добавить ссылку и сохранить (уже добавленную — не дублируем).
  const id = new URL(LINK).searchParams.get('pageId') ?? LINK
  const already = await section.locator('[data-pinned-row]').filter({ hasText: id }).count()
    + await section.locator(`a[href*="${id}"]`).count()
  if (!already) {
    await section.getByLabel('Ссылка на страницу Confluence').fill(LINK)
    await section.getByRole('button', { name: 'Добавить' }).click()
    await section.locator('[data-pinned-save]').click()
    await expect(section.getByText('Сохранено')).toBeVisible({ timeout: 30_000 })
  }
  await expect(section.locator(`a[href*="${id}"]`)).toBeVisible()
  await page.screenshot({ path: 'test-results/2-saved.png' })

  // Окно отправки: рекомендуемая — первая, со звёздочкой и причиной.
  test.skip(!SESSION, 'без LIVE_SESSION окно отправки не проверяем')
  await page.goto(`${PORTAL}/api/customer-form.bftFast?session=${SESSION}`)
  await page.locator('[data-cs-cf]').first().click()
  const first = page.locator('#csCfTop li').first()
  await expect(first).toHaveAttribute('data-pinned', '', { timeout: 60_000 })
  await expect(first).toContainText('рекомендовано в настройках портала')
  await page.screenshot({ path: 'test-results/3-sidebar.png' })
})
