// Render the portal's document body in isolation. Only the bundled Mermaid renderer executes.
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join } from 'node:path'
import { promisify } from 'node:util'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.BFT_PLAYWRIGHT || '/opt/bft-render/node_modules/playwright-core')
const [snapshotPath, output] = process.argv.slice(2)
const { main, css, doc } = JSON.parse(await readFile(snapshotPath, 'utf8'))
const format = extname(output).slice(1)
const browser = await chromium.launch({ executablePath: process.env.BFT_CHROMIUM || '/usr/bin/chromium-headless-shell' })
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', viewport: { width: 1060, height: 900 }, deviceScaleFactor: 2 })
  await context.route('**/*', route => route.abort())
  const page = await context.newPage()
  await page.setContent('<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; img-src data:; font-src data:"></head><body></body></html>')
  await page.evaluate(({ main, css, doc }) => {
    const fragment = new DOMParser().parseFromString(main, 'text/html').querySelector('main')
    fragment.querySelectorAll('script,style,iframe,object,embed,link,form,button,.cs-cf-btn,[hidden]').forEach(node => node.remove())
    for (const node of fragment.querySelectorAll('*')) {
      for (const attr of [...node.attributes]) {
        if (/^on/i.test(attr.name)) node.removeAttribute(attr.name)
      }
    }
    // The portal hides these PO instructions after the HTML loads.
    for (const heading of fragment.querySelectorAll('h2')) {
      const fold = heading.closest('details.fold')
      if (doc === 'fast' ? !(fold && heading.textContent.includes('Полный БФТ')) : !heading.textContent.includes('Продолжить / уточнить БФТ')) continue
      if (!fold) {
        let next = heading.nextElementSibling
        while (next && !/^H[12]$/.test(next.tagName)) {
          const old = next
          next = next.nextElementSibling
          old.remove()
        }
      }
      const section = fold || heading
      section.remove()
    }
    for (const details of fragment.querySelectorAll('details')) details.open = true
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    document.body.append(fragment)
  }, { main, css, doc })
  await page.addStyleTag({ content: `
    @page { size: A4; margin: 13mm; }
    html, body { margin: 0 !important; padding: 0 !important; display: block !important; }
    main { width: 100%; max-width: none !important; }
    .table-wrap, .mermaid { overflow: visible !important; }
    table { width: 100%; min-width: 0 !important; }
    td, th { min-width: 0 !important; overflow-wrap: anywhere; white-space: normal !important; }
    main svg, main img { max-width: 100% !important; height: auto; }
    @media print { tr { break-inside: avoid; } thead { display: table-row-group; } }
  ` })
  const mermaids = page.locator('main pre.mermaid')
  if (await mermaids.count()) {
    const library = await readFile(process.env.BFT_MERMAID_JS || '/opt/bft-render/mermaid.min.js', 'utf8')
    const template = await readFile(process.env.BFT_RENDER_TEMPLATE || '/opt/bft-skills/bft-writer/scripts/bft-html-export.js', 'utf8')
    const init = /mermaid\.initialize\(\{[\s\S]*?\}\);/.exec(template)?.[0]
    if (!init) throw new Error('Не найдены настройки диаграмм страницы БФТ')
    await page.evaluate(library)
    await page.evaluate(init)
    await page.evaluate(async () => { await window.mermaid.run({ querySelector: 'main pre.mermaid' }) })
  }
  await page.evaluate(async () => {
    await document.fonts.ready
    for (const img of document.images) await img.decode()
  })
  if (format === 'pdf') {
    await page.pdf({ path: output, printBackground: true, preferCSSPageSize: true, tagged: true })
  } else {
    // Word and Markdown readers differ in SVG support. Embed the rendered figure losslessly.
    const figures = page.locator('main svg').filter({ visible: true })
    while (await figures.count()) {
      const svg = figures.first()
      const png = await svg.screenshot({ type: 'png', timeout: 15000 })
      await svg.evaluate((node, data) => {
        const img = document.createElement('img')
        img.src = 'data:image/png;base64,' + data
        img.alt = node.querySelector('title')?.textContent || ''
        img.width = Math.round(node.getBoundingClientRect().width)
        const figure = node.closest('pre.mermaid') || node
        figure.replaceWith(img)
      }, png.toString('base64'))
    }
    const html = await page.locator('main').evaluate(node => {
      for (const img of node.querySelectorAll('img')) {
        if (!/^data:image\/(png|jpeg|gif|webp);base64,/i.test(img.src)) throw new Error('Не удалось встроить изображение из HTML')
      }
      for (const wrapper of node.querySelectorAll('div.table-wrap')) wrapper.replaceWith(...wrapper.childNodes)
      return node.innerHTML
    })
    const input = join(dirname(snapshotPath), 'document.html')
    await writeFile(input, html)
    const ast = join(dirname(snapshotPath), 'document.json')
    const run = promisify(execFile)
    await run('pandoc', ['--sandbox', '-f', 'html', '-t', 'json', '-o', ast, input])
    // The Debian DOCX writer reads its built-in reference document from disk.
    await run('pandoc', ['-f', 'json', '-t', format === 'md' ? 'gfm' : 'docx', '--wrap=none', '-o', output, ast])
  }
} finally {
  await browser.close()
}
