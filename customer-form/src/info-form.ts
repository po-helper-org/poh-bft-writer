/**
 * «Информация» → карточка «Форма запросов»: сводка формы вопросов заказчику (ADR-0018) и
 * входящих по ней (ADR-0027) для поля `form` ответа `customer-form.sessionInfo`.
 *
 * Новых источников нет: форма — тот же файл /data/bft-forms/<id>.json (formOfRequest), её
 * вопросы — та же сводка с полным БФТ, что у панели «Вопросы» на странице документа;
 * входящие — inboxView (процесс заявки в Temporal + ответы из файла формы), как в сайдбаре.
 * Здесь — чистая функция, без HTTP и файлов: её и проверяют тесты.
 */
import { latestVersion, type BftForm } from './forms.js'
import { inboxView, type InboxItem } from './form-inbox.js'
import type { InboxEntry } from './lifecycle.js'

/**
 *  - none — формы нет и собрать её не из чего (полный БФТ не готов или вопросов нет);
 *  - draft — вопросы есть, ссылку ещё не выдали («Сформировать форму»);
 *  - sent — ссылка выдана, форма открыта;
 *  - revoked — ссылку отозвали, новой нет.
 */
export type FormInfoState = 'none' | 'draft' | 'sent' | 'revoked'

export interface FormInfo {
  state: FormInfoState
  /** Можно выдать ссылку сейчас: полный БФТ готов и в форме есть вопросы. */
  canCreate: boolean
  /** Ссылка на форму — только у выданной и не отозванной. */
  link: string | null
  publishedAt: string | null
  revokedAt: string | null
  /** Кому вопросы формы: «заказчик» и команды-адресаты, по порядку. */
  to: string[]
  /** Вопросов в текущей версии; ответ — любой, как в панели «Вопросы (N/M)»; «не знают» — из них. */
  total: number
  answered: number
  unknown: number
  /** Главные вопросы (тот же отбор, что «Что нужно для согласования») без ответа. */
  requiredOpen: { qid: string; text: string; addressee: string }[]
  /** Входящие: отправки формы, новые сверху; статус пересборки — из процесса заявки. */
  inbox: { cycle: boolean; items: InboxItem[] }
}

const CUSTOMER = 'заказчик'

/**
 * Сводка формы для «Информации». `form` — сохранённая форма или собранная на лету из
 * готового БФТ (не сохранена → `stored: false`, ссылки нет); `cycle` — входящие процесса.
 */
export function formInfo(input: { form?: BftForm; stored: boolean; deepReady: boolean; link?: string; cycle?: readonly InboxEntry[] }): FormInfo {
  const { form, stored, deepReady } = input
  const questions = form ? latestVersion(form)?.questions ?? [] : []
  const answers = form?.answers ?? {}
  const published = !!(stored && form?.publishedAt)
  const revoked = !!(published && form?.revokedAt)
  const state: FormInfoState = published ? (revoked ? 'revoked' : 'sent') : questions.length ? 'draft' : 'none'
  const to = [...new Set(questions.map((q) => (q.side === 'customer' ? CUSTOMER : q.addressee)))]
    .sort((a, b) => Number(b === CUSTOMER) - Number(a === CUSTOMER))
  return {
    state,
    canCreate: deepReady && questions.length > 0 && state !== 'sent',
    link: state === 'sent' ? input.link ?? null : null,
    publishedAt: published ? form!.publishedAt! : null,
    revokedAt: revoked ? form!.revokedAt! : null,
    to,
    total: questions.length,
    answered: questions.filter((q) => answers[q.qid]).length,
    unknown: questions.filter((q) => answers[q.qid]?.status === 'unknown').length,
    requiredOpen: questions.filter((q) => q.priority === 'main' && !answers[q.qid]).map(({ qid, text, addressee }) => ({ qid, text, addressee })),
    inbox: stored ? inboxView(form, input.cycle) : { cycle: !!input.cycle, items: [] },
  }
}
