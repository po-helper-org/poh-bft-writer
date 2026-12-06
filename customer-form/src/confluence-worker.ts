/**
 * Исполнитель отправки в Confluence (ADR-0028): `node lib/confluence-worker.js`.
 *
 * Отдельный процесс (сервис `confluence-publisher`, образ портала) с единственной работой —
 * активности workflow ConfluencePublish в очереди bft-confluence. На сервере он в сети хоста:
 * Confluence там доступен только через VPN хоста, а из docker-сети портала — нет. Ключ записи
 * (`CONFLUENCE_PUBLISH_TOKEN`) есть только у этого процесса; файлы заявок — общий том /data.
 *
 * «Отгрузить в прод → JIRA» (ADR-0031) — здесь же: шаги заведения эпика (jiraStep) и проекты /
 * проверка связи для настроек. Шлюз записи JIRA слушает только 127.0.0.1 хоста — достаёт до него
 * только этот процесс (сеть хоста). Адрес и токен — JIRA_MCP_URL / JIRA_MCP_TOKEN из «Ключи и
 * доступы» (иначе окружение); токен, как и ключ Confluence, есть только у исполнителя.
 */
import { rmSync, writeFileSync } from 'node:fs'
import { NativeConnection, Worker } from '@temporalio/worker'
import { FAST_ROOT, fastFiles } from './bft-fast.js'
import { deepFiles, readDeepState } from './bft-deep.js'
import { exportDocument } from './export.js'
import { ConfluenceWriter, plantumlPng, publishActivities, publishConfigFromEnv } from './confluence-publish.js'
import { KeyStore } from './keys.js'
import { dataConverterFromEnv } from './temporal-codec.js'
import { ApplicationFailure } from '@temporalio/activity'
import { DEFAULT_JIRA_MCP_URL, JIRA_REJECTED, jiraActivities, type JiraCall } from './jira-ship.js'
import { McpHttpClient, jiraCaller } from './jira-mcp.js'

export const CONFLUENCE_TASK_QUEUE = 'bft-confluence'

const ADDRESS = (process.env.TEMPORAL_ADDRESS ?? '127.0.0.1:7233').trim()
const NAMESPACE = (process.env.TEMPORAL_NAMESPACE ?? 'bft').trim()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const READY = process.env.CONFLUENCE_PUBLISHER_READY_FILE

async function main(): Promise<void> {
  if (READY) rmSync(READY, { force: true })
  // Адрес и ключ — из «Ключи и доступы» (общий том, ADR-0030), иначе из окружения; читаются
  // перед каждой активностью: смена ключа в настройках действует без перезапуска.
  const store = new KeyStore()
  let cached: { sig: string; writer: ConfluenceWriter } | undefined
  const writer = (): ConfluenceWriter | undefined => {
    const config = publishConfigFromEnv({ ...process.env, ...store.values() })
    if (!config) return undefined
    const sig = `${config.baseUrl}|${config.user ?? ''}|${config.token}`
    if (cached?.sig !== sig) cached = { sig, writer: new ConfluenceWriter(config) }
    return cached.writer
  }
  console.log(`[confluence-publisher] Confluence: ${writer() ? 'адрес и ключ заданы' : 'не настроен (CONFLUENCE_PUBLISH_URL / CONFLUENCE_PUBLISH_TOKEN) — отправки будут честно отказывать'}`)
  // Клиент JIRA MCP — по текущим ключам; сменились — новый клиент (как у Confluence).
  let jiraCached: { sig: string; call: JiraCall } | undefined
  const jira = (): JiraCall | undefined => {
    const env = { ...process.env, ...store.values() }
    const token = (env.JIRA_MCP_TOKEN ?? '').trim()
    if (!token) return undefined
    const url = (env.JIRA_MCP_URL ?? '').trim() || DEFAULT_JIRA_MCP_URL
    const sig = `${url}|${token}`
    if (jiraCached?.sig !== sig) jiraCached = { sig, call: jiraCaller(new McpHttpClient(url, token, 60_000)) }
    return jiraCached.call
  }
  console.log(`[confluence-publisher] JIRA MCP: ${jira() ? 'токен задан' : 'не настроен (JIRA_MCP_TOKEN) — заведение в JIRA будет честно отказывать'}`)
  const activities = {
    ...jiraActivities({ call: jira, reject: (message) => ApplicationFailure.nonRetryable(message, JIRA_REJECTED) }),
    ...publishActivities({
    files: (slug) => { const f = fastFiles(FAST_ROOT, slug); return { dir: f.dir, md: deepFiles(f, slug).md } },
    writer,
    exportDoc: async (slug, md, format) => exportDocument(md, format, (await readDeepState(deepFiles(fastFiles(FAST_ROOT, slug), slug)))?.questions),
    renderPng: plantumlPng,
  }),
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const connection = await NativeConnection.connect({ address: ADDRESS })
      const worker = await Worker.create({ connection, namespace: NAMESPACE, taskQueue: CONFLUENCE_TASK_QUEUE, activities, maxConcurrentActivityTaskExecutions: 2, dataConverter: dataConverterFromEnv(NAMESPACE) })
      console.log(`[confluence-publisher] исполняю ${CONFLUENCE_TASK_QUEUE} (${ADDRESS}, namespace ${NAMESPACE})`)
      // Метка готовности для healthcheck: подключён к Temporal и опрашивает очередь.
      if (READY) writeFileSync(READY, new Date().toISOString())
      await worker.run()
      if (READY) rmSync(READY, { force: true })
      await connection.close().catch(() => undefined)
    } catch (e) {
      if (attempt % 10 === 1) console.log(`[confluence-publisher] Temporal ${ADDRESS}: ${(e as Error).message} — повтор через 5 с`)
      await sleep(5000)
    }
  }
}

main().catch((e) => { console.error('[confluence-publisher] упал:', e); process.exit(1) })
