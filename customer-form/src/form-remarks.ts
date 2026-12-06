/**
 * Ответы формы → замечания ИИ-агента (ADR-0027, дополнение «точечно»). Ответ на вопрос
 * формы точечный: он закрывает одну пометку «[УТОЧНИТЬ у X: …]» или уточняет одну строку,
 * поэтому полная пересборка документа ему не нужна. Каждый ответ становится замечанием
 * в той же очереди агента правок (ADR-0024, «одно замечание — одна правка»): документ не
 * блокируется, итог по ответу (внесено / открытый вопрос / не внесено) виден в колонке
 * «ИИ-агент» с подписью «Форма · <кто ответил>» и ссылкой на вопрос.
 *
 * Здесь — чистые правила (тестируются): какие ответы ещё не ушли агенту и каким
 * замечанием они туда уходят. Постановка в очередь и исполнение — index.ts.
 */
import { questionForMarker, latestVersion, type BftForm, type FormAnswer, type FormQuestion } from './forms.js'
import { newRevision, REVISE_LIMITS, type Remark, type Revision } from './bft-revise.js'

/**
 * Ответы раньше этой отметки уже ушли в документ прежним путём (полной пересборкой по
 * ответам) — агенту их не ставим, чтобы выкладка не завела очередь по старым заявкам.
 */
export const FORM_AGENT_SINCE = '2026-12-04T00:00:00.000Z'

/** Откуда пришло замечание: ответ формы (подпись и ссылка в колонке агента). */
export interface RemarkOrigin {
  kind: 'form'
  formId: string
  qid: string
  /** Время отправки ответа (ключ: тот же ответ второй раз не ставится). */
  at: string
  question: string
  addressee: string
  author?: string
}

export const originKey = (o: Pick<RemarkOrigin, 'formId' | 'qid' | 'at'>): string => `${o.formId}|${o.qid}|${o.at}`

const MARKER = /`?\[УТОЧНИТЬ([^\]]*)\]`?/g

/** Пометка «[УТОЧНИТЬ …]» в документе, к которой относится вопрос формы: дословно — как цитата для агента. */
export function markerFor(doc: string, question: FormQuestion): string | undefined {
  for (const m of doc.matchAll(MARKER)) {
    if (questionForMarker(m[1] ?? '', [question])) return m[0].replace(/^`|`$/g, '')
  }
  return undefined
}

/** Подпись в колонке агента: «Форма · Мария Тестова» (не назвался — адресат вопроса). */
export function formAuthor(answer: Pick<FormAnswer, 'author' | 'addressee'>): string {
  return `Форма · ${answer.author || `ответ ${answer.addressee}`}`.slice(0, REVISE_LIMITS.author)
}

/** Замечание агенту по одному ответу: раздел строки, пометка как цитата, вопрос и ответ дословно. */
export function answerRemark(answer: FormAnswer, question: FormQuestion | undefined, doc: string): Remark {
  const ref = question?.refs[0]
  const section = ref ? (ref.id && ref.id !== ref.section ? `${ref.section} · ${ref.id}` : ref.section) : 'Документ'
  const marker = question ? markerFor(doc, question) : undefined
  const text = [
    `Ответ на вопрос формы «${answer.question}» (вопрос к: ${answer.addressee}; ответил: ${answer.author || 'без подписи'}):`,
    answer.text,
    marker
      ? 'Внеси ответ в требование и сними эту пометку [УТОЧНИТЬ]. Ответ — решение адресата вопроса; не выдумывай сверх него. Если ответ не закрывает вопрос — оставь пометку и напиши, чего не хватает.'
      : 'Внеси ответ туда, к чему относится вопрос, и сними соответствующую пометку [УТОЧНИТЬ], если она есть. Ответ — решение адресата вопроса; не выдумывай сверх него.',
  ].join('\n')
  return {
    section: section.slice(0, REVISE_LIMITS.section),
    ...(marker ? { quote: marker.slice(0, REVISE_LIMITS.quote) } : {}),
    text: text.slice(0, REVISE_LIMITS.text),
    ref: `form:${answer.qid}`.slice(0, REVISE_LIMITS.ref),
  }
}

export interface FormDocState {
  /** deep.json: стадия и начало последней сборки. */
  stage?: string
  startedAt?: string
  md: string
}

/**
 * Ответы, которые ещё не ушли агенту: только ответы (не «не знаю» — пометка остаётся, это
 * видно во «Входящих»), после FORM_AGENT_SINCE, не учтённые готовой сборкой, начатой после
 * них, и ещё не поставленные (по ключу formId|qid|at — неудачный тоже не ставится снова:
 * повтор — вручную, как у замечаний PO). Документ не готов (собирается, упал) — ждём:
 * поставим, когда будет готов, — ответ не теряется.
 */
export function pendingAnswers(form: BftForm, doc: FormDocState, queued: readonly Revision[]): FormAnswer[] {
  if (doc.stage !== 'ready' || !doc.md) return []
  const seen = new Set(queued.map((r) => (r.origin ? originKey(r.origin) : '')).filter(Boolean))
  return Object.values(form.answers)
    .filter((a) => a.status === 'answer' && a.text.trim() && a.at >= FORM_AGENT_SINCE)
    .filter((a) => !(doc.startedAt && doc.startedAt > a.at))
    .filter((a) => !seen.has(originKey({ formId: form.id, qid: a.qid, at: a.at })))
    .sort((a, b) => a.at.localeCompare(b.at))
}

/** Задачи очереди агента по ответам формы: одно замечание — одна правка, с происхождением. */
export function formRevisions(form: BftForm, answers: readonly FormAnswer[], doc: string): Revision[] {
  const questions = new Map((latestVersion(form)?.questions ?? []).map((q) => [q.qid, q]))
  return answers.map((a) => ({
    ...newRevision([answerRemark(a, questions.get(a.qid), doc)], formAuthor(a)),
    origin: { kind: 'form' as const, formId: form.id, qid: a.qid, at: a.at, question: a.question, addressee: a.addressee, ...(a.author ? { author: a.author } : {}) },
  }))
}

/** Сводка по отправке для «Входящих»: сколько ответов агент внёс, сколько ждёт, что осталось открытым. */
export interface AgentSummary { queued: number; applied: number; open: number; failed: number }

export function agentSummary(list: readonly Revision[], formId: string, at: string): AgentSummary | undefined {
  const mine = list.filter((r) => r.origin?.formId === formId && r.origin.at === at)
  if (!mine.length) return undefined
  const s: AgentSummary = { queued: 0, applied: 0, open: 0, failed: 0 }
  for (const r of mine) {
    if (r.stage === 'queued' || r.stage === 'writing' || r.stage === 'checking') s.queued++
    else if (r.stage === 'failed') s.failed++
    else if (r.results?.some((x) => x.status === 'question' || x.status === 'skipped')) s.open++
    else s.applied++
  }
  return s
}

export function agentLabel(s: AgentSummary): string {
  const parts = [
    s.applied ? `внесено ${s.applied}` : '',
    s.queued ? `в очереди ${s.queued}` : '',
    s.open ? `открытых вопросов ${s.open}` : '',
    s.failed ? `не вышло ${s.failed}` : '',
  ].filter(Boolean)
  return `ИИ-агент правит точечно: ${parts.join(', ')}`
}
