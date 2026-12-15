// The HTML export on disk is also delivered to CLI users. Compose the Harness
// preview from its document content; never rewrite that shared artifact.
export function displayTitle(html: string): string {
  // Also render existing exports that predate the human-readable title.
  return html.replace(/(<(?:title|h1)\b[^>]*>\s*\[БФТ\]\s+)zayavka-\d+:\s*/gi, '$1')
}

export function withoutExportFooter(html: string): string {
  return html.replace(/<footer\b[^>]*>\s*Документ:\s*<code>[\s\S]*?<\/footer>/i, '')
}

export function dshBriefDocument(exported: string): string {
  const head = exported.match(/<head\b[^>]*>[\s\S]*?<\/head>/i)?.[0] ?? '<head><meta charset="utf-8"></head>'
  const main = exported.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]
  const content = main ?? exported.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? exported
  // The exporter puts the diagram renderer and the review controls in separate scripts.
  const diagrams = Array.from(exported.matchAll(/<script>([\s\S]*?)<\/script>/gi))
    .find(match => match[1]?.includes('mermaid.initialize('))?.[0] ?? ''
  return `<!doctype html><html lang="ru">${head}<body class="doc-bft"><div class="layout"><main>${withoutExportFooter(content)}</main></div>${diagrams}</body></html>`
}
