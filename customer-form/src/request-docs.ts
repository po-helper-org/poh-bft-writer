/**
 * Связанные документы заявки — один источник правды для вкладки «Информация» чата
 * (customer-form) и детальной страницы / карточки доски «Управление БФТ» (bft-manager).
 *
 * Сценарий приёмки, быстрая версия, полный БФТ (статус, выгрузка), Confluence, JIRA,
 * форма запросов и сводка «Статус БФТ». Сводка выводится из фактического состояния
 * документа и публикаций, а не из колонки трекера: «БФТ появится при «Ожидает PO»» при
 * готовом и опубликованном документе — противоречие, которое здесь и убрано.
 *
 * Чистая функция без HTTP и файлов (её проверяют тесты); читает файлы заявки
 * `requestDocsFor` в index.ts, отдают — `customer-form.sessionInfo` (поле `docs`),
 * `customer-form.bftList` (поле `docs` у заявки) и `customer-form.requestDocs`.
 * Копия типов для доски — bft-manager/src/model.ts (`RequestDocs`, `requestDocsOf`).
 */

/** Маршрут портала: GET ?session=<id> → { ok, docs } (без кэша). */
export const REQUEST_DOCS_ROUTE = '/api/customer-form.requestDocs'

export type DocTone = 'ok' | 'progress' | 'wait' | 'error' | 'idle'

/** Строка документа: тон и слово статуса («Согласован», «Собирается»); url — путь от корня портала. */
export interface DocRow {
  tone: DocTone
  label: string
  /** Время, к которому относится статус (согласован, собран) — форматирует клиент. */
  at?: string
  url?: string
}

export interface DocDownload { format: 'docx' | 'pdf' | 'md'; url: string }

/**
 * Полный БФТ: none — не собирали; building — первая сборка; rebuilding — готовая версия есть,
 * идёт пересборка; ready; failed — сборка не удалась (prior — готовая версия от прошлой сборки есть).
 */
export type DeepDocStage = 'none' | 'building' | 'rebuilding' | 'ready' | 'failed'

/** Сводка «Статус БФТ» / «Связанный БФТ» — от самого продвинутого факта к меньшему. */
export type BftDocState = 'shipped' | 'published' | 'ready' | 'building' | 'failed' | 'target' | 'fast' | 'none'

export interface RequestDocs {
  target?: { revision: string; at: string; url: string }
  reviewedAt?: string
  taskId: number
  sessionId: string
  bft: { state: BftDocState; tone: DocTone; label: string; /** Документ есть (полный или быстрая версия) — карточке не писать «без БФТ». */ hasDocument: boolean }
  scenario: DocRow & { title?: string }
  fast: DocRow
  deep: DocRow & { stage: DeepDocStage; downloads: DocDownload[] }
  confluence: { url: string; title: string | null; publishedAt: string | null } | null
  jira: {
    key: string
    url: string
    /** Эпик и история, заведённые «Отгрузить в прод → JIRA» (ADR-0031). */
    epic?: { key: string; url: string }
    story?: { key: string; url: string }
    shippedAt?: string
  } | null
  form: { state: 'draft' | 'sent' | 'revoked'; url: string | null; total: number; answered: number } | null
}

export interface RequestDocsInput {
  target?: RequestDocs['target']
  reviewedAt?: string
  taskId: number
  sessionId: string
  demo?: { title: string; approved: boolean; approvedAt?: string | null } | null
  fast?: { approvedAt?: string | null; building: boolean } | null
  deep?: { stage: 'building' | 'ready' | 'failed'; startedAt?: string; finishedAt?: string | null } | null
  /** Файл полного БФТ на диске (готовая версия — в т.ч. от прошлой сборки). */
  deepFile: boolean
  confluence?: { url: string; title: string | null; publishedAt: string | null } | null
  /** «Ссылка на JIRA» заявки (её ставит PO или отгрузка — эпик). */
  jira?: { url: string; key: string } | null
  ship?: { shippedAt?: string; epicKey?: string; storyKey?: string; links?: Array<{ key: string; url: string; label: string }> } | null
  form?: { id: string; publishedAt?: string | null; revokedAt?: string | null; total: number; answered: number } | null
  /** Ссылка формы по ключу (открытая, для заказчика и команд). */
  formUrl?: (id: string) => string
}

const enc = encodeURIComponent

export function requestDocs(input: RequestDocsInput): RequestDocs {
  const session = enc(input.sessionId)
  const page = `/api/customer-form.bftFast?session=${session}`
  const downloads = (doc: 'fast' | 'deep'): DocDownload[] => (['docx', 'pdf', 'md'] as const)
    .map((format) => ({ format, url: `/api/customer-form.bftDownload?session=${session}&doc=${doc}&format=${format}` }))

  const demo = input.demo
  const scenario: RequestDocs['scenario'] = demo
    ? { tone: demo.approved ? 'ok' : 'wait', label: demo.approved ? 'Согласован' : 'На согласовании', title: demo.title, url: `/api/customer-form.demo?session=${session}`, ...(demo.approvedAt ? { at: demo.approvedAt } : {}) }
    : { tone: 'idle', label: 'Не составлен' }

  const f = input.fast
  const fast: DocRow = !f ? { tone: 'idle', label: 'Не собрана' }
    : f.building ? { tone: 'progress', label: 'Собирается', url: page }
      : f.approvedAt ? { tone: 'ok', label: 'Согласован', at: f.approvedAt, url: input.deep ? `${page}&view=fast` : page }
        : { tone: 'wait', label: 'На согласовании', url: page }

  const d = input.deep
  const prior = input.deepFile
  const stage: DeepDocStage = !d ? 'none'
    : d.stage === 'ready' ? 'ready'
      : d.stage === 'building' ? (prior ? 'rebuilding' : 'building')
        : 'failed'
  const deep: RequestDocs['deep'] = {
    stage,
    ...(stage === 'none' ? { tone: 'idle' as const, label: 'Не собран' }
      : stage === 'ready' ? { tone: 'ok' as const, label: 'Готов', ...(d?.finishedAt ? { at: d.finishedAt } : {}) }
        : stage === 'rebuilding' ? { tone: 'progress' as const, label: 'Готов · пересобирается', ...(d?.startedAt ? { at: d.startedAt } : {}) }
          : stage === 'building' ? { tone: 'progress' as const, label: 'Собирается', ...(d?.startedAt ? { at: d.startedAt } : {}) }
            : { tone: 'error' as const, label: prior ? 'Готов · пересборка не удалась' : 'Не собран' }),
    ...(stage !== 'none' ? { url: page } : {}),
    // Выгрузка — у готовой версии: собранной сейчас или прошлой (идёт пересборка, сбой пересборки).
    downloads: stage === 'ready' || (prior && (stage === 'rebuilding' || stage === 'failed')) ? downloads('deep') : [],
  }

  const confluence = input.confluence ?? null
  const ship = input.ship?.shippedAt ? input.ship : undefined
  const linkOf = (key: string | undefined) => {
    if (!key) return undefined
    const l = ship?.links?.find((x) => x.key === key)
    return l?.url ? { key, url: l.url } : undefined
  }
  const epic = linkOf(ship?.epicKey)
  const story = linkOf(ship?.storyKey)
  const jira: RequestDocs['jira'] = input.jira
    ? { key: input.jira.key, url: input.jira.url, ...(epic ? { epic } : {}), ...(story ? { story } : {}), ...(ship?.shippedAt ? { shippedAt: ship.shippedAt } : {}) }
    : epic ? { key: epic.key, url: epic.url, epic, ...(story ? { story } : {}), ...(ship?.shippedAt ? { shippedAt: ship.shippedAt } : {}) }
      : null

  const fm = input.form
  const form: RequestDocs['form'] = fm
    ? {
        state: fm.revokedAt ? 'revoked' : fm.publishedAt ? 'sent' : 'draft',
        url: fm.publishedAt && !fm.revokedAt && input.formUrl ? input.formUrl(fm.id) : null,
        total: fm.total, answered: fm.answered,
      }
    : null

  const hasDeep = stage === 'ready' || prior
  const shippedKey = ship ? (epic?.key ?? story?.key ?? ship.epicKey) : undefined
  const bft: RequestDocs['bft'] = shippedKey
    ? { state: 'shipped', tone: 'ok', label: `${hasDeep ? 'Полный БФТ готов' : 'БФТ'} · отгружен в JIRA ${shippedKey}`, hasDocument: true }
    : confluence?.publishedAt
      ? { state: 'published', tone: 'ok', label: `${hasDeep ? 'Полный БФТ готов' : 'БФТ'} · опубликован в Confluence`, hasDocument: true }
      : hasDeep
        ? { state: 'ready', tone: stage === 'ready' ? 'ok' : stage === 'failed' ? 'error' : 'progress', label: stage === 'ready' ? 'Полный БФТ готов' : `Полный БФТ готов · ${deep.label.replace(/^Готов · /, '')}`, hasDocument: true }
        : stage === 'building'
          ? { state: 'building', tone: 'progress', label: 'Полный БФТ собирается', hasDocument: !!f || !!input.target }
          : stage === 'failed'
            ? { state: 'failed', tone: 'error', label: 'Полный БФТ не собран', hasDocument: !!f || !!input.target }
            : input.target
              ? { state: 'target', tone: 'wait', label: 'Целевой БФТ · черновик', hasDocument: true }
            : f
              ? { state: 'fast', tone: f.approvedAt ? 'ok' : 'wait', label: `Быстрая версия БФТ · ${f.building ? 'собирается' : f.approvedAt ? 'согласована' : 'на согласовании'}`, hasDocument: true }
              : { state: 'none', tone: 'idle', label: 'Документа БФТ ещё нет', hasDocument: false }

  return { ...(input.target ? { target: input.target } : {}), ...(input.reviewedAt ? { reviewedAt: input.reviewedAt } : {}), taskId: input.taskId, sessionId: input.sessionId, bft, scenario, fast, deep, confluence, jira, form }
}
