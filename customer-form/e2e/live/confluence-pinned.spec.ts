import { expect, test } from '@playwright/test'

// «Настройки → Интеграции → Confluence» (ADR-0028, дополнение): администратор добавляет рекомендуемую страницу,
// в окне отправки она первая (★). Ничего не публикует. Запуск — harness/e2e-confluence-pinned.sh.
const PORTAL = process.env.PORTAL_URL ?? 'http://127.0.0.1:3082'
const SESSION = process.env.LIVE_SESSION ?? ''
const LINK = process.env.CF_PINNED ?? ''
const ADMIN_COOKIE = process.env.ADMIN_COOKIE ?? ''

test('рекомендуемая страница из настроек — первой в окне отправки', async ({ page, context }) => {
  test.skip(!LINK || !ADMIN_COOKIE, 'нужны CF_PINNED и ADMIN_COOKIE')
  test.setTimeout(5 * 60_000)
  page.setDefaultTimeout(30_000)
  // 1–2. Портал, администратор. Снаружи вход — через Authentik; на loopback его нет, поэтому
  // раннер выдаёт ту же куку администратора, что ставит вход (считает её на сервере из пароля).
  const host = new URL(PORTAL).hostname
  await context.addCookies([{ name: 'portal_admin', value: ADMIN_COOKIE, domain: host, path: '/', httpOnly: true, sameSite: 'Strict' }])
  expect((await (await page.request.get(`${PORTAL}/api/customer-form.adminStatus`)).json()).admin).toBe(true)

  // 3. Настройки → раздел «Confluence»: «Меню аккаунта» → «Настройки» (как в e2e/admin-settings).
  await page.goto(`${PORTAL}/`)
  try {
    await expect(page.getByRole('textbox', { name: /Опишите инициативу/ })).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(1500)
    await page.getByRole('button', { name: 'Меню аккаунта' }).click()
    await page.getByText('Настройки', { exact: true }).first().click()
    await page.getByRole('dialog').getByText('Confluence', { exact: true }).first().click()
  } catch (e) {
    await page.screenshot({ path: 'test-results/0-fail.png' })
    throw e
  }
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
