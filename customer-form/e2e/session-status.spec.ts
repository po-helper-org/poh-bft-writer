/**
 * E2E · Микростатус воронки в сайдбаре «Сессии» (ADR-0020, режим администратора):
 * у строки сессии-заявки появляется пилюля стадии, hover-карточка — с полной
 * строкой воронки, а список получает CSS-сортировку по стадиям. Ответ модели не
 * нужен: заявка создаётся по первому сообщению (как в my-requests.spec.ts).
 */
import { expect, test } from '@playwright/test'

const PORTAL = process.env.PORTAL_URL ?? 'http://127.0.0.1:3080'
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? ''

test('администратор: пилюля стадии, hover-строка воронки и сортировка списка', async ({ page }) => {
  test.skip(!ADMIN_PASSWORD, 'ADMIN_PASSWORD не передан раннеру')

  await page.goto(`${PORTAL}/api/customer-form.admin`)
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD)
  await page.getByRole('button', { name: 'Войти' }).click()
  await expect(page).toHaveURL(`${PORTAL}/`)

  // Заявка — первым сообщением из чата администратора (сессия та же, что у заказчика).
  const composer = page.locator("[data-composer-input][contenteditable='true']").first()
  await expect(composer).toBeVisible({ timeout: 30_000 })
  const unique = `Воронка в сессиях ${Date.now().toString(36)}: контроль сроков договоров`
  await composer.click()
  await page.keyboard.type(unique)
  await page.keyboard.press('Enter')
  const registered = page.getByText(/Заявка #\d+ зарегистрирована в беклоге/).first()
  await expect(registered).toBeVisible({ timeout: 15_000 })
  const taskId = Number(/#(\d+)/.exec((await registered.textContent()) ?? '')?.[1])
  expect(taskId).toBeTruthy()

  // Строка этой сессии в «Сессиях»: пилюля микростатуса с короткой подписью стадии.
  const row = page.locator(`[data-row-key^="session:"]`).filter({ hasText: `Заявка #${taskId}` })
  await expect(row).toBeVisible({ timeout: 30_000 })
  const pill = row.locator('[data-session-stage]')
  await expect(pill).toBeVisible({ timeout: 45_000 })
  await expect(pill).toHaveText('Диалог')

  // Сортировка: стиль порядка вставлен, строка заявки получила order ≥ 10
  // (ранги стадий отсчитываются от 10, чтобы не трогать заголовки и чужие строки).
  await expect(page.locator('style[data-plugin="customer-form-session-order"]')).not.toBeEmpty()
  const order = await row.evaluate((el) => Number(getComputedStyle(el).order))
  expect(order).toBeGreaterThanOrEqual(10)

  // Hover-карточка строки: полная строка статуса — воронка, трекер, номер.
  await row.hover()
  await expect(page.getByText(/Воронка: В диалоге с заказчиком/).first()).toBeVisible({ timeout: 10_000 })
})
