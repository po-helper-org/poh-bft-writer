/**
 * Страницы формы вопросов по БФТ (ADR-0018):
 *  - formPage — сама форма по ссылке-ключу: «Вопросы заказчику» (сначала
 *    главные, потом остальные) и «Уточнения для команд» по адресатам; ответ,
 *    «Не знаю / не ко мне», подпись — по желанию; ссылка на предпросмотр БФТ;
 *  - previewPage — полный БФТ только на чтение по той же ссылке: без выгрузки,
 *    комментариев и служебных блоков; вопросы и пометки [УТОЧНИТЬ] ведут в форму;
 *  - deepFormSidebar — слой формы на странице полного БФТ в портале: боковая
 *    панель с вопросами, правкой PO и «Сформировать форму» / ссылкой формы.
 * Открытые страницы — noindex, без запросов к корню хоста.
 */
import { deepPageBase } from './fast-page.js'
import { formTitle, questionForMarker, type BftForm, type FormAnswer, type FormQuestion, type FormVersion } from './forms.js'
import { UNASSIGNED, type QuestionRef } from './questions.js'
import { inboxBlock } from './form-inbox.js'

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&')
/** JSON внутри <script>: без «</script>» и разрывов строк JS. */
const jsonInScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')

const when = (iso: string) => {
  try { return new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }) } catch { return iso.slice(0, 16) }
}
const refText = (refs: readonly QuestionRef[]) => refs.map((r) => (r.id && r.id !== r.section ? `${r.id} (${r.section})` : r.section)).join(', ')

/** Вопросы по сторонам и адресатам: заказчику — главные, затем остальные; командам — группы по адресату. */
export function arrange(questions: readonly FormQuestion[]): { customer: FormQuestion[]; teams: { addressee: string; items: FormQuestion[] }[] } {
  const rank = (q: FormQuestion) => (q.priority === 'main' ? 0 : 1)
  const byRank = (list: FormQuestion[]) => list.map((q, i) => ({ q, i })).sort((a, b) => rank(a.q) - rank(b.q) || a.i - b.i).map(({ q }) => q)
  const customer = byRank(questions.filter((q) => q.side === 'customer'))
  const groups = new Map<string, FormQuestion[]>()
  for (const q of questions.filter((x) => x.side === 'team')) {
    const key = [...groups.keys()].find((k) => k.toLowerCase() === q.addressee.toLowerCase()) ?? q.addressee
    groups.set(key, [...(groups.get(key) ?? []), q])
  }
  const teams = [...groups.entries()].map(([addressee, items]) => ({ addressee, items: byRank(items) }))
    .sort((a, b) => Number(a.addressee === UNASSIGNED) - Number(b.addressee === UNASSIGNED) || b.items.length - a.items.length)
  return { customer, teams }
}

const forWhom = (addressee: string) => (addressee === UNASSIGNED ? addressee : `Для: ${addressee}`)

// ---- форма ----

// Вид — как у привычных онлайн-форм: сиреневая подложка, шапка-карточка с цветной полосой, разделы,
// карточка на вопрос, ответ — подчёркнутое поле «Мой ответ». Светлая тема, без внешних шрифтов и скриптов.
const FORM_PAGE_STYLE = `<style>
:root{ --bg:#f0ebf8; --card:#fff; --fg:#202124; --muted:#5f6368; --line:#dadce0; --accent:#673ab7; --accent-soft:#f3eefb; --ok:#188038; --warn:#b06000; --err:#d93025; color-scheme:light; }
*{ box-sizing:border-box; }
html{ background:var(--bg); }
body{ margin:0; background:var(--bg); color:var(--fg); font:14px/1.5 Roboto,"Helvetica Neue",Arial,sans-serif; }
.wrap{ max-width:770px; margin:0 auto; padding:12px 16px 48px; }
.tools{ display:flex; justify-content:flex-end; margin:0 0 12px; }
.card{ background:var(--card); border:1px solid var(--line); border-radius:8px; padding:24px; margin:0 0 12px; }
.head{ border-top:10px solid var(--accent); padding-top:22px; }
h1{ font-size:32px; line-height:1.25; font-weight:400; margin:0 0 12px; }
.head p{ margin:0 0 8px; font-size:14px; }
.meta{ color:var(--muted); font-size:12px; margin:12px 0 0; }
.preview{ color:var(--accent); font-weight:500; text-decoration:none; }
.preview:hover{ text-decoration:underline; }
.head .hr{ border:0; border-top:1px solid var(--line); margin:16px -24px 12px; }
.req{ color:var(--err); font-size:14px; }
.side{ margin:24px 0 12px; }
.side .tab{ display:inline-block; background:var(--accent); color:#fff; font-size:14px; font-weight:500; padding:8px 16px 10px; border-radius:8px 8px 0 0; margin-bottom:-6px; position:relative; }
.side .card{ margin:0; border-top-left-radius:0; }
.side h2{ margin:0 0 6px; font-size:24px; font-weight:400; }
.side p{ margin:0; color:var(--muted); }
.count{ color:var(--muted); font-size:12px; }
.group{ font-size:18px; font-weight:400; margin:0; }
.group-card{ padding:16px 24px; border-left:6px solid var(--accent); }
.sub{ margin:20px 4px 8px; font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:.06em; }
.q{ scroll-margin-top:12px; transition:box-shadow .15s; }
.q:target, .q:focus-within{ border-left:6px solid #4285f4; padding-left:19px; }
.q-text{ margin:0 0 4px; font-size:16px; line-height:1.5; }
.q-where{ color:var(--muted); font-size:12px; margin:0 0 12px; }
input[type=text], textarea{ display:block; width:100%; font:inherit; font-size:14px; color:inherit; background:transparent; border:0; border-bottom:1px solid var(--line); border-radius:0; padding:8px 0 6px; }
input[type=text]{ max-width:50%; min-width:260px; }
textarea{ resize:none; overflow:hidden; min-height:32px; line-height:1.5; }
input[type=text]:focus, textarea:focus{ outline:none; border-bottom:2px solid var(--accent); padding-bottom:5px; }
::placeholder{ color:#70757a; }
.q-row{ display:flex; flex-wrap:wrap; gap:8px 16px; align-items:center; margin-top:16px; font-size:14px; }
.q-row label{ display:inline-flex; gap:10px; align-items:center; cursor:pointer; }
input[type=checkbox]{ width:18px; height:18px; margin:0; accent-color:var(--accent); }
.state{ font-size:12px; color:var(--ok); }
.state.unk{ color:var(--warn); }
.q.unknown textarea{ color:var(--muted); }
.empty{ color:var(--muted); margin:0; }
.done summary{ cursor:pointer; font-size:16px; }
.done ul{ padding-left:18px; margin:12px 0 0; }
.done li{ margin:8px 0; }
.sent{ border:1px solid #1e8e3e; border-left:6px solid #1e8e3e; background:#e6f4ea; }
.sent[hidden]{ display:none; }
.sent .q-text{ color:#137333; font-weight:500; }
.sent p{ margin:.3rem 0 0; }
.last-sent{ color:#137333; }
.submit{ display:flex; flex-wrap:wrap; gap:12px 16px; align-items:center; margin:24px 0 8px; }
button{ font:inherit; cursor:pointer; }
.btn{ background:var(--accent); color:#fff; border:0; border-radius:4px; padding:9px 24px; font-size:14px; font-weight:500; letter-spacing:.25px; }
.btn:hover{ box-shadow:0 1px 2px rgba(60,64,67,.3),0 1px 3px 1px rgba(60,64,67,.15); }
.btn[disabled]{ background:#c7b8e2; box-shadow:none; cursor:default; }
.btn-line{ background:#fff; color:var(--accent); border:1px solid var(--line); border-radius:4px; padding:8px 16px; font-size:14px; font-weight:500; display:inline-flex; gap:8px; align-items:center; }
.btn-line:hover{ background:var(--accent-soft); }
#status{ color:var(--muted); }
.foot{ color:var(--muted); font-size:12px; text-align:center; margin:24px 0 0; }
/* «Подготовить письма» — панель справа */
.scrim{ position:fixed; inset:0; background:rgba(32,33,36,.4); z-index:20; }
.drawer{ position:fixed; top:0; right:0; bottom:0; width:min(520px,100%); background:#fff; z-index:21; display:flex; flex-direction:column; box-shadow:0 8px 10px 1px rgba(0,0,0,.14),0 3px 14px 2px rgba(0,0,0,.12); }
.drawer[hidden], .scrim[hidden]{ display:none; }
.dr-head{ display:flex; align-items:center; gap:12px; padding:16px 20px; border-bottom:1px solid var(--line); }
.dr-head b{ font-size:18px; font-weight:400; flex:1; }
.dr-x{ background:none; border:0; font-size:22px; line-height:1; color:var(--muted); padding:4px 8px; border-radius:50%; }
.dr-x:hover{ background:#f1f3f4; }
.dr-body{ flex:1; overflow:auto; padding:16px 20px; background:#f8f9fa; }
.dr-note{ color:var(--muted); margin:0 0 12px; }
.letter{ background:#fff; border:1px solid var(--line); border-radius:8px; padding:12px 16px 16px; margin:0 0 12px; }
.letter .lt{ display:flex; justify-content:space-between; gap:8px; font-size:12px; color:var(--muted); margin:0 0 4px; }
.letter .lt b{ color:var(--accent); font-weight:500; }
.letter label{ display:flex; align-items:baseline; gap:8px; border-bottom:1px solid var(--line); }
.letter label span{ flex:none; width:56px; color:var(--muted); font-size:13px; }
.letter input{ border:0 !important; max-width:none; min-width:0; padding:8px 0; }
.letter input.bad{ color:var(--err); }
.letter textarea{ border:0; min-height:200px; resize:vertical; overflow:auto; padding-top:10px; font-size:13px; }
.letter textarea:focus{ border:0; padding-bottom:6px; }
.dr-foot{ display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; padding:12px 20px; border-top:1px solid var(--line); }
.dr-foot small{ color:var(--muted); flex:1 1 200px; }
.dr-foot .err{ color:var(--err); }
.dr-reset{ background:none; border:0; color:var(--accent); font-weight:500; padding:8px; }
@media (max-width:600px){ h1{ font-size:24px; } .card{ padding:20px 16px; } .head .hr{ margin:16px -16px 12px; } input[type=text]{ max-width:none; min-width:0; } }
</style>`

function questionCard(q: FormQuestion, n: number, answer: FormAnswer | undefined): string {
  const unknown = answer?.status === 'unknown'
  const value = answer?.status === 'answer' ? answer.text : ''
  const state = answer
    ? `<span class="state${unknown ? ' unk' : ''}">${unknown ? 'Отмечено «не знаю»' : 'Ответ сохранён'} · ${esc(when(answer.at))}${answer.author ? ` · ${esc(answer.author)}` : ''}</span>`
    : ''
  return `<div class="card q${unknown ? ' unknown' : ''}" id="q-${esc(q.qid)}" data-qid="${esc(q.qid)}">
<p class="q-text">${n}. ${esc(q.text)}</p>
${q.refs.length ? `<p class="q-where">Где в БФТ: ${esc(refText(q.refs))}</p>` : ''}
<textarea rows="1" aria-label="Ответ на вопрос ${n}" placeholder="Мой ответ" maxlength="4000" data-initial="${esc(value)}">${esc(value)}</textarea>
<div class="q-row"><label><input type="checkbox" class="unk"${unknown ? ' checked' : ''} data-initial="${unknown ? '1' : ''}"> Не знаю / не ко мне</label>${state}</div>
</div>`
}

export interface FormPageOpts {
  previewHref: string
  answerHref: string
}

/** Данные для писем: вопросы по адресатам — корневое письмо заказчику, ответы в цепочке — командам. */
export interface MailPlan {
  title: string
  slug: string
  customer: string[]
  teams: { addressee: string; items: string[] }[]
}

export function mailPlan(form: BftForm, version: FormVersion): MailPlan {
  const { customer, teams } = arrange(version.questions)
  return { title: formTitle(form.title), slug: form.slug, customer: customer.map((q) => q.text), teams: teams.map((g) => ({ addressee: g.addressee, items: g.items.map((q) => q.text) })) }
}

/** Форма по ссылке-ключу. */
export function formPage(form: BftForm, version: FormVersion, opts: FormPageOpts): string {
  const { customer, teams } = arrange(version.questions)
  let n = 0
  const cards = (list: FormQuestion[]) => {
    const main = list.filter((q) => q.priority === 'main')
    const more = list.filter((q) => q.priority !== 'main')
    return main.map((q) => questionCard(q, ++n, form.answers[q.qid])).join('')
      + (more.length ? `${main.length ? '<p class="sub">Ещё вопросы — уточнения</p>' : ''}${more.map((q) => questionCard(q, ++n, form.answers[q.qid])).join('')}` : '')
  }
  const answeredHere = (list: FormQuestion[]) => list.filter((q) => form.answers[q.qid]).length
  const teamCount = teams.reduce((s, g) => s + g.items.length, 0)
  const teamList = teams.flatMap((g) => g.items)
  const customerHtml = customer.length ? cards(customer) : '<div class="card"><p class="empty">Вопросов к заказчику нет.</p></div>'
  const teamsHtml = teams.length
    ? teams.map((g) => `<div class="card group-card"><p class="group">${esc(forWhom(g.addressee))}</p><p class="count">Вопросов: ${g.items.length}</p></div>${cards(g.items)}`).join('')
    : '<div class="card"><p class="empty">Вопросов к командам нет.</p></div>'
  const current = new Set(version.questions.map((q) => q.qid))
  const earlier = Object.values(form.answers).filter((a) => !current.has(a.qid))
  const earlierHtml = earlier.length
    ? `<details class="card done"><summary>Уже учтено в БФТ — ответов ${earlier.length}</summary><ul>${earlier.map((a) => `<li><b>${esc(a.question)}</b><br>${a.status === 'unknown' ? '<i>не знаю / не ко мне</i>' : esc(a.text)} <span class="state">· ${esc(when(a.at))}${a.author ? ` · ${esc(a.author)}` : ''}</span></li>`).join('')}</ul></details>`
    : ''
  const total = version.questions.length
  const answered = version.questions.filter((q) => form.answers[q.qid]).length
  const sections = (customer.length ? 1 : 0) + (teams.length ? 1 : 0) || 1
  const custNo = 1
  const teamNo = customer.length ? 2 : 1
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><link rel="icon" href="data:,">
<title>${esc(formTitle(form.title))} — вопросы по БФТ</title>${FORM_PAGE_STYLE}</head><body><div class="wrap" data-bft-form="${esc(form.id)}">
<div class="tools"><button class="btn-line" id="mailOpen" type="button" aria-haspopup="dialog">✉ Подготовить письма</button></div>
<div class="card head">
<h1>${esc(formTitle(form.title))}</h1>
<p>Ответьте на то, что знаете. Остальное оставьте пустым или отметьте «Не знаю / не ко мне».</p>
<p>Отвечать можно частями: сохранённые ответы не пропадут. После отправки требования уточняются по каждому ответу — документ целиком не пересобирается.</p>
<p><a class="preview" href="${esc(opts.previewHref)}" target="_blank" rel="noopener">Открыть БФТ целиком (только чтение)</a></p>
<hr class="hr">
<p class="meta">Версия формы ${version.v} · обновлена ${esc(when(version.at))} · вопросов ${total}, отвечено ${answered}</p>
${form.lastSubmitAt ? `<p class="meta last-sent">Последняя отправка ответов: ${esc(when(form.lastSubmitAt))}</p>` : ''}
</div>
<div class="card"><p class="q-text">Как вас подписать</p><p class="q-where">Имя и команда — необязательно</p>
<input type="text" id="author" maxlength="120" placeholder="Мой ответ" autocomplete="name"></div>
${customer.length || !teams.length ? `<div class="side"><span class="tab">Раздел ${custNo} из ${sections}</span><div class="card"><h2>Вопросы заказчику</h2><p class="count">Отвечено ${answeredHere(customer)} из ${customer.length}</p></div></div>
${customerHtml}` : ''}
${teams.length || !customer.length ? `<div class="side teams"><span class="tab">Раздел ${teamNo} из ${Math.max(sections, teamNo)}</span><div class="card"><h2>Уточнения для команд</h2><p class="count">Отвечено ${answeredHere(teamList)} из ${teamCount}</p></div></div>
${teamsHtml}` : ''}
${earlierHtml}
<div class="card sent" id="sent" role="status" aria-live="polite" hidden><p class="q-text" id="sentTitle">✓ Ответы отправлены</p><p id="sentText"></p></div>
<div class="submit"><button class="btn" id="send" type="button" disabled>Отправить ответы</button><span id="status">Изменений нет</span></div>
<p class="foot">Форма собрана из бизнес-функциональных требований. Не отправляйте через неё пароли и персональные данные.</p>
</div>
${mailDrawer()}
<script>(function(){
var ANSWER=${jsonInScript(opts.answerHref)}, ID=${jsonInScript(form.id)};
var send=document.getElementById('send'), status=document.getElementById('status'), author=document.getElementById('author');
try{ author.value=localStorage.getItem('bft-form-author')||''; }catch(e){}
function cards(){ return Array.prototype.slice.call(document.querySelectorAll('.q[data-qid]')); }
function grow(t){ t.style.height='auto'; t.style.height=t.scrollHeight+'px'; }
cards().forEach(function(c){ grow(c.querySelector('textarea')); });
function changed(){ return cards().filter(function(c){ var t=c.querySelector('textarea'), u=c.querySelector('.unk'); return t.value.trim()!==t.getAttribute('data-initial').trim() || (u.checked?'1':'')!==u.getAttribute('data-initial'); }); }
function refresh(){ var n=changed().length; send.disabled=!n; status.textContent=n?('Изменено ответов: '+n):'Изменений нет'; }
document.addEventListener('input', function(e){ if(e.target.closest && e.target.closest('.q')) { grow(e.target); refresh(); } });
document.addEventListener('change', function(e){ if(e.target.classList.contains('unk')){ e.target.closest('.q').classList.toggle('unknown', e.target.checked); refresh(); } });
window.addEventListener('beforeunload', function(e){ if(changed().length){ e.preventDefault(); e.returnValue=''; } });
send.addEventListener('click', function(){
  var list=changed(); if(!list.length) return;
  try{ localStorage.setItem('bft-form-author', author.value.trim()); }catch(e){}
  var answers=list.map(function(c){ var u=c.querySelector('.unk').checked; return { qid:c.getAttribute('data-qid'), text:c.querySelector('textarea').value, status:u?'unknown':'answer' }; });
  send.disabled=true; status.textContent='Отправляю…';
  fetch(ANSWER,{ method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({ id:ID, author:author.value.trim(), answers:answers }) })
    .then(function(r){ return r.json().then(function(j){ return { ok:r.ok, j:j }; }); })
    .then(function(res){
      if(!res.ok) throw new Error(res.j && res.j.error || 'не сохранилось');
      list.forEach(function(c){ var t=c.querySelector('textarea'), u=c.querySelector('.unk'); t.setAttribute('data-initial', u.checked?'':t.value); u.setAttribute('data-initial', u.checked?'1':'');
        var s=c.querySelector('.state'); if(!s){ s=document.createElement('span'); c.querySelector('.q-row').appendChild(s); }
        s.className='state'+(u.checked?' unk':''); s.textContent=u.checked?'Отмечено «не знаю» · только что':'Ответ сохранён · только что'; });
      refresh();
      var t=new Date(res.j.at||Date.now()).toLocaleTimeString('ru-RU',{ hour:'2-digit', minute:'2-digit' });
      var mins=res.j.rebuildAfterMs ? Math.max(1, Math.round(res.j.rebuildAfterMs/60000)) : 2;
      document.getElementById('sentTitle').textContent='✓ Ответы отправлены в '+t+' — ответов: '+res.j.saved;
      document.getElementById('sentText').textContent=res.j.agent
        ? 'Ответы записаны в заявку: автор БФТ их видит, требования уточняются по каждому ответу в течение нескольких минут.'
        : res.j.recorded
        ? 'Отправка записана в заявку: автор БФТ её видит. Примерно через '+mins+' мин требования пересоберутся с вашими ответами.'
        : 'Ответы сохранены. Запись в заявку дойдёт в течение минуты, затем требования пересоберутся с вашими ответами.';
      var box=document.getElementById('sent'); box.hidden=false; box.scrollIntoView({ behavior:'smooth', block:'center' });
      status.textContent='Ответы отправлены в '+t+'. Можно дополнить и отправить ещё раз.';
    })
    .catch(function(e){ send.disabled=false; status.textContent='Не сохранилось: '+e.message+'. Попробуйте ещё раз.'; });
});
refresh();
})();</script>
<script>${MAIL_SCRIPT.replace('__PLAN__', () => jsonInScript(mailPlan(form, version))).replace('__ID__', () => jsonInScript(form.id)).replace('__PREVIEW__', () => jsonInScript(opts.previewHref))}</script>
</body></html>`
}

function mailDrawer(): string {
  return `<div class="scrim" id="mailScrim" hidden></div>
<aside class="drawer" id="mailDrawer" role="dialog" aria-modal="true" aria-labelledby="mailTitle" hidden>
<div class="dr-head"><b id="mailTitle">Письма с вопросами</b><button class="dr-x" id="mailClose" type="button" aria-label="Закрыть">×</button></div>
<div class="dr-body"><p class="dr-note">Первое письмо — корневое, остальные — ответы на него в той же цепочке: каждому адресату свои вопросы и ссылка на эту форму. Впишите адреса, поправьте текст и нажмите «Отправить» — скачается архив писем-черновиков (.eml), их откроет почтовый клиент.</p><div id="mailList"></div></div>
<div class="dr-foot"><button class="btn" id="mailSend" type="button">Отправить</button><button class="dr-reset" id="mailReset" type="button">Сбросить текст</button><small id="mailStatus">Адреса — через запятую</small></div>
</aside>`
}

/** Письма: тексты по адресатам, правка, .eml-цепочка (Message-ID / In-Reply-To / References) в .zip. */
const MAIL_SCRIPT = `(function(){
var PLAN=__PLAN__, ID=__ID__, PREVIEW=__PREVIEW__, KEY='bft-mail-'+ID;
var drawer=document.getElementById('mailDrawer'), scrim=document.getElementById('mailScrim'), list=document.getElementById('mailList'), st=document.getElementById('mailStatus');
var link=location.href.split('#')[0], preview=new URL(PREVIEW, location.href).toString();
function plural(n,a,b,c){ var m=n%10, h=n%100; return n+' '+(m===1&&h!==11?a:m>=2&&m<=4&&(h<12||h>14)?b:c); }
function numbered(items){ return items.map(function(t,i){ return (i+1)+'. '+t; }).join('\\n'); }
function subject(){ return 'Вопросы по требованиям: '+PLAN.title; }
function drafts(){
  var out=[], s=subject();
  var root=['Здравствуйте!','','Готовим бизнес-функциональные требования по заявке «'+PLAN.title+'». Чтобы закончить документ, нужны ответы на несколько вопросов.',''];
  if(PLAN.customer.length) root=root.concat(['Вопросы к вам ('+plural(PLAN.customer.length,'вопрос','вопроса','вопросов')+'):', numbered(PLAN.customer), '']);
  if(PLAN.teams.length) root=root.concat(['Вопросы к командам — ниже в этой цепочке, каждой отдельным письмом.','']);
  root=root.concat(['Ответить можно в форме, без входа и регистрации:', link, '', 'Что не знаете — отметьте в форме «Не знаю / не ко мне».', 'Документ целиком (только чтение): '+preview, '', 'Спасибо!']);
  out.push({ key:'root', label:'Корневое письмо · заказчику', to:'', cc:'', subject:s, body:root.join('\\n') });
  PLAN.teams.forEach(function(g){
    out.push({ key:'team:'+g.addressee, label:'Ответ в цепочке · '+g.addressee, to:'', cc:'', subject:'Re: '+s,
      body:['Коллеги, добрый день!','','По заявке «'+PLAN.title+'» нужна ваша помощь — '+plural(g.items.length,'вопрос','вопроса','вопросов')+'. Адресат в требованиях: '+g.addressee+'.','',numbered(g.items),'','Ответить можно в той же форме — раздел «Уточнения для команд»:',link,'','Если вопрос не к вам — отметьте «Не знаю / не ко мне» или подскажите, кому переадресовать.','','Спасибо!'].join('\\n') });
  });
  return out;
}
function saved(){ try{ return JSON.parse(localStorage.getItem(KEY)||'{}'); }catch(e){ return {}; } }
function letters(){ var s=saved(); return drafts().map(function(d){ var k=s[d.key]; return k?{ key:d.key, label:d.label, to:k.to||'', cc:k.cc||'', subject:k.subject||d.subject, body:k.body||d.body }:d; }); }
function esc(t){ return String(t).replace(/[&<>"]/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
function render(){
  list.innerHTML=letters().map(function(l,i){ return '<section class="letter" data-key="'+esc(l.key)+'"><p class="lt"><b>'+(i?'Ответ '+i:'Письмо 1')+'</b><span>'+esc(l.label)+'</span></p>'
    +'<label><span>Кому</span><input type="text" data-f="to" value="'+esc(l.to)+'" placeholder="адрес@компания.ru" autocomplete="email"></label>'
    +'<label><span>Копия</span><input type="text" data-f="cc" value="'+esc(l.cc)+'" placeholder="необязательно"></label>'
    +'<label><span>Тема</span><input type="text" data-f="subject" value="'+esc(l.subject)+'"></label>'
    +'<textarea data-f="body" aria-label="Текст письма">'+esc(l.body)+'</textarea></section>'; }).join('');
}
function collect(){ return Array.prototype.map.call(list.querySelectorAll('.letter'), function(sec){ var o={ key:sec.getAttribute('data-key') }; sec.querySelectorAll('[data-f]').forEach(function(f){ o[f.getAttribute('data-f')]=f.value; }); return o; }); }
function store(){ var s={}; collect().forEach(function(l){ s[l.key]={ to:l.to, cc:l.cc, subject:l.subject, body:l.body }; }); try{ localStorage.setItem(KEY, JSON.stringify(s)); }catch(e){} }
function open(v){ drawer.hidden=scrim.hidden=!v; if(v){ render(); document.body.style.overflow='hidden'; } else document.body.style.overflow=''; }
document.getElementById('mailOpen').addEventListener('click', function(){ open(true); });
document.getElementById('mailClose').addEventListener('click', function(){ open(false); });
scrim.addEventListener('click', function(){ open(false); });
document.addEventListener('keydown', function(e){ if(e.key==='Escape' && !drawer.hidden) open(false); });
list.addEventListener('input', function(e){ if(e.target.classList) e.target.classList.remove('bad'); store(); });
document.getElementById('mailReset').addEventListener('click', function(){ var keep={}; collect().forEach(function(l){ keep[l.key]={ to:l.to, cc:l.cc }; }); try{ localStorage.setItem(KEY, JSON.stringify(keep)); }catch(e){} render(); st.textContent='Текст писем — как было, адреса сохранены'; st.className=''; });
var EMAIL=/^[^@\\s,;<>]+@[^@\\s,;<>]+\\.[^@\\s,;<>]+$/;
function addrs(v){ return v.split(/[,;\\s]+/).filter(Boolean); }
function b64(s){ var b=new TextEncoder().encode(s), out=''; for(var i=0;i<b.length;i+=0x8000) out+=String.fromCharCode.apply(null, b.subarray(i,i+0x8000)); return btoa(out); }
function word(s){ if(/^[\\x20-\\x7e]*$/.test(s)) return s; var parts=[], cur=''; Array.from(s).forEach(function(ch){ if(new TextEncoder().encode(cur+ch).length>42){ parts.push(cur); cur=''; } cur+=ch; }); if(cur) parts.push(cur); return parts.map(function(p){ return '=?UTF-8?B?'+b64(p)+'?='; }).join('\\r\\n '); }
function eml(l, id, parent){
  var h=['X-Unsent: 1','MIME-Version: 1.0','Date: '+new Date().toUTCString().replace('GMT','+0000'),'Message-ID: '+id];
  if(addrs(l.to).length) h.push('To: '+addrs(l.to).join(', '));
  if(addrs(l.cc).length) h.push('Cc: '+addrs(l.cc).join(', '));
  if(parent){ h.push('In-Reply-To: '+parent, 'References: '+parent); }
  h.push('Subject: '+word(l.subject),'Content-Type: text/plain; charset=utf-8','Content-Transfer-Encoding: base64','');
  return h.join('\\r\\n')+'\\r\\n'+b64(l.body.replace(/\\r?\\n/g,'\\r\\n')).replace(/.{76}/g,'$&\\r\\n')+'\\r\\n';
}
var CRC=(function(){ var t=[]; for(var n=0;n<256;n++){ var c=n; for(var k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; t[n]=c>>>0; } return t; })();
function crc(b){ var c=0xFFFFFFFF; for(var i=0;i<b.length;i++) c=CRC[(c^b[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }
function zip(files){
  var enc=new TextEncoder(), parts=[], central=[], off=0;
  function u16(v){ return [v&255,(v>>>8)&255]; } function u32(v){ return [v&255,(v>>>8)&255,(v>>>16)&255,(v>>>24)&255]; }
  files.forEach(function(f){ var name=enc.encode(f.name), data=enc.encode(f.text), c=crc(data);
    var head=[].concat([0x50,0x4b,3,4],u16(20),u16(0x0800),u16(0),u16(0),u16(0x21),u32(c),u32(data.length),u32(data.length),u16(name.length),u16(0));
    parts.push(new Uint8Array(head), name, data);
    central.push(new Uint8Array([].concat([0x50,0x4b,1,2],u16(20),u16(20),u16(0x0800),u16(0),u16(0),u16(0x21),u32(c),u32(data.length),u32(data.length),u16(name.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(off))), name);
    off+=head.length+name.length+data.length; });
  var size=central.reduce(function(s,p){ return s+p.length; },0);
  return new Blob(parts.concat(central,[new Uint8Array([].concat([0x50,0x4b,5,6],u16(0),u16(0),u16(files.length),u16(files.length),u32(size),u32(off),u16(0)))]),{ type:'application/zip' });
}
document.getElementById('mailSend').addEventListener('click', function(){
  var ls=collect(), bad=0;
  list.querySelectorAll('input[data-f="to"],input[data-f="cc"]').forEach(function(f){ var ok=addrs(f.value).every(function(a){ return EMAIL.test(a); }); f.classList.toggle('bad', !ok); if(!ok) bad++; });
  if(bad){ st.textContent='Проверьте адреса — выделены красным'; st.className='err'; return; }
  var stamp=Date.now().toString(36), host='bft-form.local';
  var rootId='<bft-'+ID.slice(0,8)+'-'+stamp+'-0@'+host+'>';
  var files=ls.map(function(l,i){ var id=i?'<bft-'+ID.slice(0,8)+'-'+stamp+'-'+i+'@'+host+'>':rootId;
    return { name:(i<9?'0':'')+(i+1)+(i?'-otvet':'-koren')+'.eml', text:eml(l, id, i?rootId:'') }; });
  var a=document.createElement('a'); a.href=URL.createObjectURL(zip(files)); a.download=(PLAN.slug||'bft')+'-pisma.zip'; document.body.appendChild(a); a.click();
  setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  var empty=ls.filter(function(l){ return !addrs(l.to).length; }).length;
  st.className=''; st.textContent='Скачано писем: '+files.length+(empty?(', без адресата: '+empty+' — впишете в почте'):'')+'. Откройте их по порядку: сначала корневое.';
});
})();`

/** Ссылка не найдена или отозвана. */
export function formGonePage(revoked: boolean): string {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><link rel="icon" href="data:,"><title>Форма недоступна</title>${FORM_PAGE_STYLE}</head>
<body><div class="wrap"><div class="kicker">Вопросы по БФТ</div><h1>${revoked ? 'Ссылка отозвана' : 'Форма не найдена'}</h1>
<p class="meta">${revoked ? 'Владелец БФТ отозвал эту ссылку. Попросите у него новую.' : 'Проверьте ссылку целиком — она длинная, её легко обрезать при копировании.'}</p></div></body></html>`
}

// ---- пометки [УТОЧНИТЬ] → форма (шаг 9) ----

/** Пометка `<mark class="unc">[УТОЧНИТЬ у X: …]</mark>` со своим вопросом в форме — ссылкой на этот вопрос. */
export function linkMarks(page: string, questions: readonly FormQuestion[], href: (qid: string) => string): string {
  return page.replace(/<mark class="unc">([\s\S]*?)<\/mark>/g, (whole, inner: string) => {
    const text = unesc(inner.replace(/<[^>]+>/g, ''))
    const m = /\[УТОЧНИТЬ([^\]]*)\]/.exec(text)
    const q = m ? questionForMarker(m[1] ?? '', questions) : undefined
    return q ? `<a class="unc-link" href="${esc(href(q.qid))}" target="_blank" rel="noopener" title="Ответить в форме вопросов">${whole}</a>` : whole
  })
}

/** Вставить перед концом основного текста документа. */
export function appendToMain(page: string, html: string): string {
  const at = page.lastIndexOf('</main>')
  return at < 0 ? page.replace(/<\/body>/, `${html}</body>`) : page.slice(0, at) + html + page.slice(at)
}

// ---- слой формы на странице полного БФТ в портале ----

export interface DeepFormLayer {
  sessionId: string
  questions: FormQuestion[]
  answers: Record<string, FormAnswer>
  /** Убранные PO вопросы — их можно вернуть. */
  removed: FormQuestion[]
  /** Ссылка формы, если выдана и не отозвана. */
  link?: string
  version?: number
  /** Маршруты (относительно страницы) для правки и выдачи ссылки. */
  api: { create: string; revoke: string; edit: string; /** Входящие события (ADR-0027): отправки формы и статус пересборки. */ inbox?: string }
}

export const FORM_STYLE = `<style id="customer-form-style">
.cs-side{ margin:1rem 0 .2rem; font-size:1.02rem; }
.cs-q{ margin:.3rem 0; }
.cs-q .cs-tools{ display:inline-flex; gap:.25rem; margin-left:.4rem; }
.cs-q .cs-tools button, .cs-add button, .cs-share button{ font:inherit; font-size:.82rem; border:1px solid var(--muted); background:transparent; color:inherit; border-radius:5px; padding:0 .45rem; cursor:pointer; }
.cs-ans{ display:block; font-size:.88em; color:#2f7d32; }
.cs-ans.unk{ color:#9a5b00; }
.cs-add{ display:flex; flex-wrap:wrap; gap:.4rem; margin:.8rem 0 .2rem; }
.cs-add input{ font:inherit; font-size:.9rem; padding:.2rem .4rem; border:1px solid var(--muted); background:transparent; color:inherit; border-radius:5px; }
.cs-add input[name=text]{ flex:1 1 300px; }
.cs-add input[name=addressee]{ flex:0 1 180px; }
.cs-form-link{ margin:.6rem 0 0; font-size:.92rem; }
.cs-share{ border:1.5px solid var(--fg); padding:.8rem 1.1rem 1rem; margin:3rem 0 2rem; }
.cs-share h2{ margin:.2rem 0 .5rem; }
.cs-share .cs-big{ font-size:1rem; font-weight:600; padding:.35rem 1rem; border-width:1.5px; }
.cs-share input{ width:100%; font:inherit; font-size:.9rem; padding:.35rem .5rem; margin:.4rem 0; border:1px solid var(--muted); background:transparent; color:inherit; border-radius:5px; }
.cs-share p{ margin:.3rem 0; }
a.unc-link{ text-decoration:none; }
a.unc-link mark{ text-decoration:underline dotted; cursor:pointer; }
</style>`

const answerLine = (a: FormAnswer | undefined) => !a ? ''
  : a.status === 'unknown'
    ? `<span class="cs-ans unk">не знают${a.author ? ` (${esc(a.author)})` : ''}</span>`
    : `<span class="cs-ans">✓ ${esc(a.text.length > 160 ? `${a.text.slice(0, 160)}…` : a.text)}${a.author ? ` — ${esc(a.author)}` : ''}</span>`

/** Пометка [УТОЧНИТЬ] со своим вопросом — `data-qid`: из боковой панели к ней можно перейти. */
export function tagMarks(page: string, questions: readonly FormQuestion[]): string {
  return page.replace(/<mark class="unc">([\s\S]*?)<\/mark>/g, (whole, inner: string) => {
    const m = /\[УТОЧНИТЬ([^\]]*)\]/.exec(unesc(inner.replace(/<[^>]+>/g, '')))
    const q = m ? questionForMarker(m[1] ?? '', questions) : undefined
    return q ? `<mark class="unc" data-qid="${esc(q.qid)}">${inner}</mark>` : whole
  })
}

/** Место вкладки «Планирование» в рейке: её ставит plan-routes (ADR-0025). */
export const RAIL_PLAN_SLOT = '<!--cs-rail-plan-->'

const SIDEBAR_STYLE = `<style id="customer-sidebar-style">
.rail, #navDrawer, #uncDrawer{ display:none !important; }
:root{ --sb-w:min(360px, 92vw); }
.cs-rail{ position:fixed; left:0; top:50%; transform:translateY(-50%); z-index:57; display:flex; flex-direction:column; gap:6px; align-items:flex-start; transition:left .12s ease; }
body.cs-sb-open .cs-rail{ left:var(--sb-w); }
.cs-rail-tab{ writing-mode:vertical-rl; transform:rotate(180deg); border:none; cursor:pointer; color:#fff; text-decoration:none;
  font:.72rem/1 "Courier New",monospace; letter-spacing:.03em; padding:.8rem .4rem; }
.cs-rail-tab:visited{ color:#fff; }
.cs-rail-tab.q{ background:#e00000; }
.cs-rail-tab.plan{ background:var(--fg); color:var(--bg); }
.cs-sb{ position:fixed; left:0; top:0; bottom:0; width:var(--sb-w); z-index:58; display:none; flex-direction:column;
  background:var(--bg); border-right:1px solid var(--line-soft); --sb-font:system-ui,-apple-system,"Segoe UI",sans-serif; font:400 14px/20px var(--sb-font); color:var(--fg); }
body.cs-sb-open .cs-sb.on{ display:flex; animation:cs-sb-in .5s cubic-bezier(.22,1,.36,1); }
@keyframes cs-sb-in{ from{ opacity:0; transform:translateX(-12px); } to{ opacity:1; transform:none; } }
@media (prefers-reduced-motion:reduce){ body.cs-sb-open .cs-sb.on{ animation:cs-sb-fade .3s linear; } @keyframes cs-sb-fade{ from{ opacity:0; } } }
@media (min-width:1180px){ body.cs-sb-open{ padding-left:var(--sb-w); } }
.cs-sb :focus-visible{ outline:2px solid var(--fg); outline-offset:2px; }
.cs-sb button{ font-family:inherit; }
.cs-sb-head{ display:flex; align-items:center; gap:8px; padding:12px 8px 12px 16px; }
.cs-sb-head h4{ flex:1; min-width:0; margin:0; display:flex; align-items:baseline; gap:8px; font:500 16px/24px var(--sb-font); }
.cs-sb-head .cs-sb-sub{ color:var(--muted); font:400 12px/16px var(--sb-font); margin:0; }
.cs-sb-x{ flex:none; display:grid; place-items:center; width:32px; height:32px; padding:0; border:0; border-radius:8px; background:transparent; color:var(--muted); cursor:pointer; font-size:20px; line-height:1; transition:background-color .3s cubic-bezier(.22,1,.36,1), color .3s cubic-bezier(.22,1,.36,1); }
.cs-sb-x:hover{ background:var(--mark); color:var(--fg); }
.cs-sb-x:active{ transform:translateY(1px); }
.cs-sb-prog{ padding:0 16px 12px; border-bottom:1px solid var(--line-soft); }
.cs-sb-prog .lbl{ display:flex; justify-content:space-between; font:400 12px/16px var(--sb-font); color:var(--muted); margin-bottom:8px; }
.cs-sb-prog .lbl b{ font-weight:500; color:var(--fg); }
.cs-sb-bar{ height:4px; border-radius:9999px; background:var(--line-soft); overflow:hidden; }
.cs-sb-bar i{ display:block; height:100%; border-radius:9999px; background:#2f7d32; transform-origin:left; }
.cs-sb-body{ flex:1; overflow-y:auto; padding:8px 16px 16px; }
.cs-sb-group{ display:flex; align-items:center; gap:8px; margin:16px 0 4px; font:500 12px/16px var(--sb-font); color:var(--muted); }
.cs-sb-group:first-child{ margin-top:8px; }
.cs-cnt{ min-width:20px; padding:0 6px; border-radius:9999px; background:var(--mark); color:var(--fg); text-align:center; }
.cs-sb ul{ list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:2px; }
.sb-q{ position:relative; display:grid; grid-template-columns:16px minmax(0,1fr); column-gap:8px; padding:8px; margin:0 -8px; border-radius:8px; transition:background-color .3s cubic-bezier(.22,1,.36,1); }
.sb-q:hover, .sb-q:focus-within{ background:var(--mark); }
.sb-ic{ width:16px; height:16px; margin-top:2px; color:var(--muted); }
.sb-q.done .sb-ic{ color:#2f7d32; }
.sb-q.unk .sb-ic{ color:#b26a00; }
.sb-q-main{ min-width:0; }
.sb-q-text{ cursor:pointer; overflow-wrap:anywhere; }
.sb-q-text:hover{ text-decoration:underline; text-underline-offset:3px; text-decoration-color:var(--muted); }
.sb-q-text.nolink{ cursor:default; text-decoration:none; }
.sb-q-ref{ display:block; margin-top:2px; font:400 12px/16px var(--sb-font); color:var(--muted); }
.sb-ans{ display:block; margin-top:8px; padding:8px; border-radius:6px; background:rgba(47,125,50,.08); font:400 12px/16px var(--sb-font); overflow-wrap:anywhere; }
.sb-ans .who{ color:var(--muted); }
.sb-ans.unk{ background:rgba(178,106,0,.1); }
.sb-tools{ position:absolute; top:4px; right:4px; display:flex; gap:2px; padding:2px; border:1px solid var(--line-soft); border-radius:8px; background:var(--bg); opacity:0; pointer-events:none; transition:opacity .3s cubic-bezier(.22,1,.36,1); }
.sb-q:hover .sb-tools, .sb-q:focus-within .sb-tools{ opacity:1; pointer-events:auto; }
.sb-q.editing .sb-tools{ display:none; }
@media (hover:none){ .sb-tools{ position:static; opacity:1; pointer-events:auto; margin:8px 0 0 -2px; border:0; padding:0; background:transparent; } }
.sb-q-main > [hidden]{ display:none !important; }
.cs-ghost{ padding:2px 8px; border:0; border-radius:6px; background:transparent; color:var(--muted); font:500 12px/16px var(--sb-font); cursor:pointer; transition:background-color .3s cubic-bezier(.22,1,.36,1), color .3s cubic-bezier(.22,1,.36,1); }
.cs-ghost:hover{ background:var(--line-soft); color:var(--fg); }
.cs-ghost:active{ transform:translateY(1px); }
.cs-ghost.danger:hover{ color:#b3261e; }
.sb-edit{ display:flex; flex-direction:column; gap:8px; }
.cs-sb textarea, .cs-sb input[type=text]{ width:100%; box-sizing:border-box; padding:8px 12px; border:1px solid var(--line-soft); border-radius:8px; background:var(--bg); color:inherit; font:400 14px/20px var(--sb-font); resize:vertical; transition:border-color .3s cubic-bezier(.22,1,.36,1); }
.cs-sb textarea:focus, .cs-sb input[type=text]:focus{ border-color:var(--fg); outline:none; }
.cs-sb label.f{ display:flex; flex-direction:column; gap:4px; font:500 12px/16px var(--sb-font); color:var(--muted); }
.cs-row{ display:flex; gap:8px; }
.cs-sb-empty{ margin:16px 0 8px; padding:24px 16px; border:1px dashed var(--line-soft); border-radius:12px; text-align:center; }
.cs-sb-empty b{ display:block; font:500 14px/20px var(--sb-font); }
.cs-sb-empty span{ display:block; margin-top:4px; font:400 12px/16px var(--sb-font); color:var(--muted); text-wrap:pretty; }
.cs-sb-addbtn{ display:flex; align-items:center; justify-content:center; gap:8px; width:100%; margin-top:16px; padding:8px 12px; border:1px dashed var(--line-soft); border-radius:8px; background:transparent; color:var(--muted); font:500 14px/20px var(--sb-font); cursor:pointer; transition:border-color .3s cubic-bezier(.22,1,.36,1), color .3s cubic-bezier(.22,1,.36,1); }
.cs-sb-addbtn:hover{ border-color:var(--fg); color:var(--fg); }
.cs-sb-add{ display:flex; flex-direction:column; gap:12px; margin-top:16px; padding:12px; border:1px solid var(--line-soft); border-radius:12px; }
.cs-sb-add[hidden], .cs-sb-addbtn[hidden]{ display:none; }
.cs-sb details{ margin-top:24px; }
.cs-sb summary{ font:500 12px/16px var(--sb-font); color:var(--muted); cursor:pointer; list-style:none; display:flex; align-items:center; gap:8px; }
.cs-sb summary::-webkit-details-marker{ display:none; }
.cs-sb summary::before{ content:"›"; display:inline-block; width:8px; transition:transform .3s cubic-bezier(.22,1,.36,1); }
.cs-sb details[open] summary::before{ transform:rotate(90deg); }
.cs-sb details ul{ margin-top:8px; }
.sb-gone{ display:flex; align-items:flex-start; justify-content:space-between; gap:8px; padding:8px; margin:0 -8px; border-radius:8px; color:var(--muted); }
.sb-gone:hover{ background:var(--mark); }
.cs-sb-err{ margin:0 16px 12px; padding:8px 12px; border-radius:8px; background:rgba(179,38,30,.08); color:#b3261e; font:400 12px/16px var(--sb-font); }
.cs-sb-err[hidden]{ display:none; }
.cs-sb-foot{ display:flex; flex-direction:column; gap:8px; padding:12px 16px 16px; border-top:1px solid var(--line-soft); background:var(--bg); }
.cs-sb-main, .cs-btn{ display:block; width:100%; box-sizing:border-box; padding:8px 12px; border:1px solid var(--fg); border-radius:8px; background:var(--fg); color:var(--bg); font:600 14px/20px var(--sb-font); text-align:center; text-decoration:none; cursor:pointer; transition:opacity .3s cubic-bezier(.22,1,.36,1); }
.cs-sb-main:hover, .cs-btn:hover{ opacity:.88; }
.cs-sb-main:active, .cs-btn:active{ transform:translateY(1px); }
.cs-sb-main:disabled, .cs-btn:disabled{ opacity:.4; cursor:default; transform:none; }
.cs-btn.sm{ width:auto; padding:4px 12px; font-size:12px; line-height:16px; }
.cs-sb-alt{ display:block; width:100%; box-sizing:border-box; padding:8px 12px; border:1px solid var(--line-soft); border-radius:8px; background:transparent; color:inherit; font:600 14px/20px var(--sb-font); text-align:center; text-decoration:none; cursor:pointer; transition:border-color .3s cubic-bezier(.22,1,.36,1); }
.cs-sb-alt:hover{ border-color:var(--fg); }
.cs-sb-alt:visited{ color:inherit; }
.cs-link-lbl{ display:flex; justify-content:space-between; font:500 12px/16px var(--sb-font); color:var(--muted); }
.cs-link{ display:flex; align-items:center; gap:4px; padding:4px 4px 4px 12px; border:1px solid var(--line-soft); border-radius:8px; }
.cs-link input{ flex:1; min-width:0; border:0 !important; padding:0 !important; background:transparent; color:var(--muted); font:400 12px/16px ui-monospace,SFMono-Regular,Menlo,monospace !important; }
.cs-link .cs-btn{ flex:none; }
.cs-sb-links{ display:flex; gap:8px; align-items:center; }
.cs-sb-links .cs-sb-alt{ flex:1; }
.cs-flash{ outline:2px solid #e00000 !important; outline-offset:2px; }
@media print{ .cs-rail, .cs-sb{ display:none !important; } body.cs-sb-open{ padding-left:0; } }
</style>`

/**
 * Боковая панель формы вопросов на странице полного БФТ (ADR-0018, ADR-0026):
 * вместо «Содержания» и обхода «УТОЧНИТЬ» — рейка «Вопросы» и «Планирование»;
 * в панели — вопросы по сторонам с ответами и правкой PO, свой вопрос, внизу —
 * «Сформировать форму» или ссылка формы. Клик по вопросу — к его пометке в тексте.
 * Вид — по сетке отступов 4/8/12/16/24 и шкале шрифта 12/14/16; правка вопроса и
 * адресата — на месте, ошибки — строкой в панели, без alert/prompt.
 */
export function deepFormSidebar(form: DeepFormLayer): string {
  const { customer, teams } = arrange(form.questions)
  const total = form.questions.length
  const answered = form.questions.filter((q) => form.answers[q.qid]).length
  const addressees = [...new Set(['заказчика', ...form.questions.map((q) => q.addressee).filter((a) => a && a !== UNASSIGNED)])]
  const item = (q: FormQuestion) => {
    const a = form.answers[q.qid]
    const state = !a ? 'open' : a.status === 'unknown' ? 'unk' : 'done'
    const ref = [q.refs.length ? refText(q.refs) : '', q.manual ? 'добавлен PO' : ''].filter(Boolean).join(' · ')
    const ids = q.refs.map((r) => r.id).filter(Boolean).join('|'), sections = q.refs.map((r) => r.section).filter(Boolean).join('|')
    return `<li class="sb-q ${state}" data-qid="${esc(q.qid)}" data-ids="${esc(ids)}" data-sections="${esc(sections)}" data-addressee="${esc(q.addressee)}">${SB_ICON[state]}<div class="sb-q-main"><span class="sb-q-text" title="Показать в тексте">${esc(q.text)}</span>${ref ? `<span class="sb-q-ref">${esc(ref)}</span>` : ''}${sbAnswer(a)}<div class="sb-tools"><button type="button" class="cs-ghost" data-op="edit">Изменить</button><button type="button" class="cs-ghost" data-op="addressee">Адресат</button><button type="button" class="cs-ghost danger" data-op="remove">Убрать</button></div></div></li>`
  }
  const group = (label: string, items: FormQuestion[]) => `<div class="cs-sb-group">${esc(label)}<span class="cs-cnt">${items.length}</span></div><ul>${items.map(item).join('')}</ul>`
  const groups = total
    ? [customer.length ? group('Заказчику', customer) : '', ...teams.map((g) => group(g.addressee, g.items))].join('')
    : '<div class="cs-sb-empty"><b>Вопросов пока нет</b><span>Добавьте вопрос заказчику или команде, из них соберётся форма.</span></div>'
  const removed = form.removed.length
    ? `<details><summary>Убраны из формы · ${form.removed.length}</summary><ul>${form.removed.map((q) => `<li class="sb-gone" data-qid="${esc(q.qid)}"><span>${esc(q.text)}</span><button type="button" class="cs-ghost" data-op="restore">Вернуть</button></li>`).join('')}</ul></details>`
    : ''
  const composer = `<button type="button" class="cs-sb-addbtn" id="csAddOpen"${total ? '' : ' hidden'}>+ Добавить вопрос</button>
<form class="cs-sb-add" id="csAddQ"${total ? ' hidden' : ''}><label class="f">Вопрос<textarea name="text" rows="2" maxlength="500" required placeholder="Что нужно узнать?"></textarea></label><label class="f">Кому<input type="text" name="addressee" list="csAddr" maxlength="120" value="заказчика"></label><datalist id="csAddr">${addressees.map((a) => `<option value="${esc(a)}">`).join('')}</datalist><div class="cs-row"><button type="submit" class="cs-btn sm">Добавить</button>${total ? '<button type="button" class="cs-ghost" id="csAddCancel">Отмена</button>' : ''}</div></form>`
  const foot = form.link
    ? `<div class="cs-link-lbl"><span>Ссылка на форму</span><span>версия ${form.version ?? 1}</span></div>
<div class="cs-link"><input id="csFormUrl" readonly value="${esc(form.link)}" aria-label="Ссылка на форму"><button type="button" class="cs-btn sm" id="csCopy">Копировать</button></div>
<div class="cs-sb-links"><a class="cs-sb-alt" href="${esc(form.link)}" target="_blank" rel="noopener">Открыть форму</a><button type="button" class="cs-ghost danger" id="csRevoke">Отозвать</button></div>`
    : total ? `<button type="button" class="cs-sb-main" id="csCreate">Сформировать форму</button>` : ''
  const pct = total ? Math.round((answered / total) * 100) : 0
  const script = `<script id="customer-form-js">(function(){
var API=${jsonInScript(form.api)}, SID=${jsonInScript(form.sessionId)}, KEY="bft-sidebar";
function post(url, body){ return fetch(url,{ method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(Object.assign({ sessionId:SID }, body||{})) }).then(function(r){ return r.json().then(function(j){ if(!r.ok) throw new Error(j&&j.error||('ошибка '+r.status)); return j; }); }); }
var errBox=document.getElementById('csSbErr');
function fail(e){ if(!errBox) return; errBox.textContent='Не получилось: '+e.message+'. Попробуйте ещё раз.'; errBox.hidden=false; }
function edit(body){ if(errBox) errBox.hidden=true; return post(API.edit, body).then(function(){ location.reload(); }, function(e){ fail(e); throw e; }); }
/** Слева одна панель за раз: «Вопросы» (csSidebar) или «Планирование» (csPlanSide, ставит plan.ts). */
function show(id){ var p=id&&document.getElementById(id); if(!p) id=''; document.querySelectorAll('.cs-sb').forEach(function(x){ x.classList.toggle('on', x.id===id); }); document.body.classList.toggle('cs-sb-open', !!id);
  document.querySelectorAll('.cs-rail [data-panel]').forEach(function(t){ t.setAttribute('aria-expanded', t.getAttribute('data-panel')===id?'true':'false'); });
  try{ localStorage.setItem(KEY, id||'0'); }catch(e){} if(p) p.dispatchEvent(new Event('cs-open')); }
function setOpen(open){ show(open?'csSidebar':''); }
window.csPanel=show;
document.addEventListener('click', function(e){ var t=e.target.closest('.cs-rail [data-panel]'); if(t){ e.preventDefault(); var id=t.getAttribute('data-panel'); show(document.getElementById(id)&&document.getElementById(id).classList.contains('on')&&document.body.classList.contains('cs-sb-open')?'':id); return; } if(e.target.closest('[data-close-panel]')) show(''); });
function restore(){ var saved=null; try{ saved=localStorage.getItem(KEY); }catch(e){}
  if(location.hash==='#plan') saved='csPlanSide'; else if(saved==='1') saved='csSidebar';
  show(saved===null ? (window.innerWidth>=1180?'csSidebar':'') : saved==='0'?'':saved); }
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', restore); else setTimeout(restore, 0);
document.addEventListener('keydown', function(e){ if(e.key==='Escape' && window.innerWidth<1180 && !e.target.closest('.cs-sb form, .sb-edit')) setOpen(false); });
function norm(s){ return String(s||'').replace(/\\s+/g,' ').trim().toLowerCase(); }
/** Куда вести вопрос: его пометка; нет — строка требования (ФТ-N); нет — заголовок раздела. */
function target(li){
  var m=document.querySelector('main mark.unc[data-qid="'+li.getAttribute('data-qid')+'"]'); if(m) return m;
  var ids=(li.getAttribute('data-ids')||'').split('|').filter(Boolean), rows=document.querySelectorAll('main tr');
  for(var i=0;i<ids.length;i++) for(var j=0;j<rows.length;j++){ var c=rows[j].cells[0]; if(c && norm(c.textContent)===norm(ids[i])) return rows[j]; }
  var secs=(li.getAttribute('data-sections')||'').split('|').filter(Boolean), hs=document.querySelectorAll('main h2, main h3');
  for(var k=0;k<secs.length;k++) for(var h=0;h<hs.length;h++){ if(norm(hs[h].textContent).indexOf(norm(secs[k]))>=0) return hs[h]; }
  return null;
}
document.querySelectorAll('#csSidebar .sb-q').forEach(function(li){
  var mark=target(li), t=li.querySelector('.sb-q-text');
  if(!mark){ t.classList.add('nolink'); t.removeAttribute('title'); return; }
  t.addEventListener('click', function(){ mark.scrollIntoView({ behavior:'smooth', block:'center' }); mark.classList.add('cs-flash'); setTimeout(function(){ mark.classList.remove('cs-flash'); }, 1600); if(window.innerWidth<1180) setOpen(false); });
});
/** Правка на месте: поле и «Сохранить / Отмена» вместо текста вопроса. */
function inline(li, field, value){
  var main=li.querySelector('.sb-q-main'); if(main.querySelector('.sb-edit')) return;
  var box=document.createElement('form'); box.className='sb-edit';
  var inp=document.createElement(field==='text'?'textarea':'input'); if(field==='text') inp.rows=3; else { inp.type='text'; inp.setAttribute('list','csAddr'); }
  inp.value=value; inp.maxLength=field==='text'?500:120; inp.required=true;
  var row=document.createElement('div'); row.className='cs-row';
  row.innerHTML='<button type="submit" class="cs-btn sm">Сохранить</button><button type="button" class="cs-ghost">Отмена</button>';
  box.appendChild(inp); box.appendChild(row); li.classList.add('editing');
  Array.prototype.forEach.call(main.children, function(c){ c.hidden=true; }); main.appendChild(box); inp.focus(); if(inp.select) inp.select();
  function close(){ box.remove(); li.classList.remove('editing'); Array.prototype.forEach.call(main.children, function(c){ c.hidden=false; }); }
  row.lastChild.addEventListener('click', close);
  box.addEventListener('keydown', function(e){ if(e.key==='Escape'){ e.stopPropagation(); close(); } });
  box.addEventListener('submit', function(e){ e.preventDefault(); var v=inp.value.trim(); if(!v || v===value){ close(); return; }
    row.firstChild.disabled=true; row.firstChild.textContent='Сохраняю…'; var body={ op:'edit', qid:li.getAttribute('data-qid') }; body[field]=v;
    edit(body).catch(function(){ row.firstChild.disabled=false; row.firstChild.textContent='Сохранить'; }); });
}
document.getElementById('csSidebar').addEventListener('click', function(e){
  var b=e.target.closest('[data-op]'); if(!b) return;
  var li=b.closest('[data-qid]'), qid=li&&li.getAttribute('data-qid'), op=b.getAttribute('data-op');
  if(op==='edit') inline(li, 'text', li.querySelector('.sb-q-text').textContent);
  else if(op==='addressee') inline(li, 'addressee', li.getAttribute('data-addressee')||'');
  else { b.disabled=true; edit({ op:op, qid:qid }).catch(function(){ b.disabled=false; }); }
});
var add=document.getElementById('csAddQ'), addOpen=document.getElementById('csAddOpen'), addCancel=document.getElementById('csAddCancel');
if(addOpen) addOpen.addEventListener('click', function(){ addOpen.hidden=true; add.hidden=false; add.scrollIntoView({ block:'nearest', behavior:'smooth' }); add.text.focus({ preventScroll:true }); });
if(addCancel) addCancel.addEventListener('click', function(){ add.hidden=true; addOpen.hidden=false; add.reset(); });
if(add) add.addEventListener('submit', function(e){ e.preventDefault(); var s=add.querySelector('[type=submit]'); s.disabled=true; s.textContent='Добавляю…';
  edit({ op:'add', text:add.text.value, addressee:add.addressee.value }).catch(function(){ s.disabled=false; s.textContent='Добавить'; }); });
var create=document.getElementById('csCreate');
if(create) create.addEventListener('click', function(){ create.disabled=true; create.textContent='Формирую форму…'; if(errBox) errBox.hidden=true; post(API.create).then(function(){ location.reload(); }, function(e){ create.disabled=false; create.textContent='Сформировать форму'; fail(e); }); });
var copy=document.getElementById('csCopy'), url=document.getElementById('csFormUrl');
if(copy) copy.addEventListener('click', function(){ url.select(); (navigator.clipboard?navigator.clipboard.writeText(url.value):Promise.reject()).catch(function(){ document.execCommand('copy'); }).then(function(){ copy.textContent='Скопировано'; setTimeout(function(){ copy.textContent='Копировать'; }, 1500); }); });
var revoke=document.getElementById('csRevoke');
if(revoke) revoke.addEventListener('click', function(){ if(confirm('Отозвать ссылку? Она перестанет открываться у всех, кому её отправили.')) post(API.revoke).then(function(){ location.reload(); }, fail); });
})();</script>`
  return `${SIDEBAR_STYLE}<nav class="cs-rail" aria-label="Панели БФТ"><button type="button" class="cs-rail-tab q" id="csSideToggle" data-panel="csSidebar" aria-controls="csSidebar">⟩ Вопросы (${answered}/${total})</button>${RAIL_PLAN_SLOT}</nav>
<aside class="cs-sb" id="csSidebar" aria-label="Вопросы по БФТ">
<div class="cs-sb-head"><h4>Вопросы</h4><button type="button" class="cs-sb-x" id="csSideClose" data-close-panel title="Скрыть панель" aria-label="Скрыть панель">×</button></div>
${total ? `<div class="cs-sb-prog"><div class="lbl"><span>Отвечено <b>${answered} из ${total}</b></span><span>${pct}%</span></div><div class="cs-sb-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${answered}" aria-label="Отвечено"><i style="width:${pct}%"></i></div></div>` : ''}
<div class="cs-sb-body">${form.api.inbox ? inboxBlock(form.api.inbox, form.sessionId) : ''}${groups}
${composer}
${removed}</div>
<p class="cs-sb-err" id="csSbErr" role="alert" hidden></p>
${foot ? `<div class="cs-sb-foot">${foot}</div>` : ''}
</aside>${script}`
}

/** Иконки состояния вопроса (контур в духе Phosphor) — со смыслом в aria-label, не только цветом. */
const SB_ICON: Record<'open' | 'done' | 'unk', string> = {
  open: '<svg class="sb-ic" viewBox="0 0 16 16" role="img" aria-label="Нет ответа"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
  done: '<svg class="sb-ic" viewBox="0 0 16 16" role="img" aria-label="Отвечен"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5 8.2l2 2 4-4.2" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  unk: '<svg class="sb-ic" viewBox="0 0 16 16" role="img" aria-label="Не знают ответа"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6.4 6.3a1.7 1.7 0 1 1 2.4 1.6c-.5.2-.8.6-.8 1.1v.3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.4" r=".9" fill="currentColor"/></svg>',
}

/** Ответ в панели: текст и автор; «не знают» — отдельно. */
const sbAnswer = (a: FormAnswer | undefined) => !a ? ''
  : a.status === 'unknown'
    ? `<span class="sb-ans unk">Не знают${a.author ? ` <span class="who">· ${esc(a.author)}</span>` : ''}</span>`
    : `<span class="sb-ans">${esc(a.text.length > 160 ? `${a.text.slice(0, 160)}…` : a.text)}${a.author ? ` <span class="who">· ${esc(a.author)}</span>` : ''}</span>`

// ---- предпросмотр по ссылке формы ----

export interface PreviewOpts {
  formHref: string
  /** БФТ пересобирается — показан прежний документ. */
  building: boolean
}

const PREVIEW_STYLE = `<style id="customer-preview-style">.promptbox, #panel, #panelToggle{ display:none !important; }
.cs-note{ border-left:3px solid #9a5b00; padding:.3rem .8rem; margin:0 0 1.2rem; }</style>`

/** Полный БФТ только на чтение: вопросы и пометки ведут в форму. */
export function previewPage(deepHtml: string, form: BftForm, version: FormVersion, opts: PreviewOpts): string {
  const href = (qid: string) => `${opts.formHref}#q-${qid}`
  const { customer, teams } = arrange(version.questions)
  const item = (q: FormQuestion) => `<li><a href="${esc(href(q.qid))}">${esc(q.text)}</a>${q.refs.length ? ` <span class="cs-q-ref">— ${esc(refText(q.refs))}</span>` : ''}${answerLine(form.answers[q.qid])}</li>`
  const block = `<section class="cs-questions" id="customer-questions"><h2 id="sec-questions">Что нужно для согласования</h2>
<h3 class="cs-side">Вопросы заказчику</h3>${customer.length ? `<ul>${customer.map(item).join('')}</ul>` : '<p class="cs-q-ref">Нет.</p>'}
<h3 class="cs-side">Уточнения для команд</h3>${teams.length ? teams.map((g) => `<p><b>${esc(forWhom(g.addressee))}</b></p><ul>${g.items.map(item).join('')}</ul>`).join('') : '<p class="cs-q-ref">Нет.</p>'}
<p class="cs-form-link"><a href="${esc(opts.formHref)}">Ответить в форме →</a></p></section>`
  const top = `<p class="cs-kicker">Предпросмотр БФТ · только чтение · <a href="${esc(opts.formHref)}">← к форме вопросов</a></p>`
  const note = opts.building ? '<p class="cs-note">БФТ пересобирается с новыми ответами — здесь пока предыдущая версия документа.</p>' : ''
  let page = deepPageBase(deepHtml, { top, afterH1: note, block })
  page = linkMarks(page, version.questions, href)
  page = page.replace(/<head>/, '<head><meta name="robots" content="noindex,nofollow">')
  const at = page.lastIndexOf('</body>')
  return at < 0 ? page + PREVIEW_STYLE : page.slice(0, at) + PREVIEW_STYLE + page.slice(at)
}
