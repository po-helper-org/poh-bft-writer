/**
 * Колонка «🤖 ИИ-агент» на странице полного БФТ (ADR-0021, ADR-0024) — как у
 * отчёта /sprints: замечания из «Комментариев» страницы или своим текстом →
 * очередь «одно замечание — одна правка», ход виден живьём, по каждому — итог
 * (внесено / уже так / вопрос / не внесено). Готовая правка меняет на странице
 * только свои разделы — без перезагрузки и прыжка прокрутки, с подсветкой.
 * Светящаяся точка у кнопки «ИИ-агент» — полное ревью согласованности.
 * Накопленные «Комментарии» страницы живут в самой колонке (раздел сверху),
 * пилюля «Комментарии» в углу не нужна. Колонка сама не открывается: новое
 * замечание уходит агенту, ход виден по точке на кнопке.
 * Чат портала не нужен: работает и на отдельной ссылке документа.
 */

import { docRevOf } from './doc-sections.js'

export interface AgentLayer {
  sessionId: string
  /** Ключ замечаний страницы ревью (bft-html-export.js): bft-comments-<slug>. */
  store: string
  modelLabels?: { fast: string; deep: string } | undefined
  reviseUrl: string
  statusUrl: string
  undoUrl: string
  /** HTML изменённых разделов (точечная перерисовка). */
  sectionUrl: string
  /** Поставить полное ревью согласованности. */
  reviewUrl: string
  /** «Настройки» в шапке колонки: вход администратора → «Настройки → Модели ИИ». */
  settingsUrl?: string
  /** deep.json finishedAt на момент отдачи страницы: изменился — документ обновили. */
  deepAt: string | null
}

const STYLE = `<style id="bft-agent-style">
#bftAgentBtn,#bftAgent,#bftAgentFresh,#agReviewTip{--ag-fg:#111;--ag-mute:#8a8a8a;--ag-line:#ececec;--ag-bg:#fff;--ag-soft:#f6f6f4;--ag-ok:#15803d;--ag-q:#a16207;--ag-err:#b91c1c;
  font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ag-fg)}
@media (prefers-color-scheme:dark){#bftAgentBtn,#bftAgent,#bftAgentFresh,#agReviewTip{--ag-fg:#ececec;--ag-mute:#8d8d8d;--ag-line:#2a2a2a;--ag-bg:#161616;--ag-soft:#1f1f1f;--ag-ok:#4ade80;--ag-q:#facc15;--ag-err:#f87171}}
#bftAgentBtn{position:fixed;right:16px;bottom:16px;z-index:60;display:flex;align-items:center;gap:6px;height:34px;padding:0 12px;border-radius:17px;
  border:1px solid var(--ag-line);background:var(--ag-bg);box-shadow:0 2px 10px rgba(0,0,0,.08);cursor:pointer;font-weight:500}
#bftAgentBtn svg{width:15px;height:15px}
#bftAgentBtn .dot{width:6px;height:6px;border-radius:50%;background:var(--ag-ok);display:none}
#bftAgentBtn.busy .dot{display:block;animation:bftPulse 1s infinite}
#bftAgentBtn.fail .dot{display:block;background:var(--ag-err);animation:none}
#bftAgentBtn .ag-count{min-width:18px;height:18px;padding:0 5px;box-sizing:border-box;border-radius:9px;background:var(--ag-soft);color:var(--ag-mute);font-size:11px;line-height:18px;text-align:center}
#bftAgentBtn .ag-count:empty{display:none}
/* «Комментарии» страницы переехали в колонку агента: пилюля и карточка в углу не нужны. */
.promptbox > #panelToggle,.promptbox > #panel{display:none!important}
#bftAgent .ag-comments{padding:10px 0;border-bottom:1px solid var(--ag-line)}
#bftAgent .ag-comments[hidden]{display:none}
#bftAgent .ag-ch{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600}
#bftAgent .ag-ch small{color:var(--ag-mute);font-weight:400}
#bftAgent #itemsList{max-height:40vh;overflow:auto}
#bftAgent #itemsList .item{padding:8px 0;border-bottom:1px solid var(--ag-line)}
#bftAgent #itemsList .item:last-child{border-bottom:0}
#bftAgent #itemsList .where{color:var(--ag-mute);font-size:12px}
#bftAgent #itemsList button{border:0;background:none;padding:0;color:var(--ag-mute);font:inherit;font-size:12px;text-decoration:underline;cursor:pointer}
#bftAgent #itemsList .empty{display:none}
#bftAgent .ag-rev{position:relative;cursor:pointer}
/* Компактно по умолчанию: замечание — до двух строк, итог агента, модель и «Откатить» — по клику. */
#bftAgent .ag-txt{overflow-wrap:anywhere}
#bftAgent .ag-rev:not(.open) .ag-main{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
#bftAgent .ag-rev:not(.open) .ag-txt small,#bftAgent .ag-rev:not(.open) .ag-model,#bftAgent .ag-rev:not(.open) .ag-link{display:none}
#bftAgent .ag-rev.open .ag-txt small{-webkit-line-clamp:unset}
#bftAgent .ag-warn{position:absolute;left:-11px;top:17px;width:7px;height:7px;border-radius:50%;background:#f59e0b;cursor:help}
@keyframes bftPulse{50%{opacity:.25}}
#bftAgent{position:fixed;top:0;right:0;bottom:0;z-index:61;width:min(360px,100vw);background:var(--ag-bg);border-left:1px solid var(--ag-line);
  display:flex;flex-direction:column;transform:translateX(102%);transition:transform .18s ease}
#bftAgent.open{transform:none;box-shadow:-8px 0 24px rgba(0,0,0,.06)}
#bftAgent header{display:flex;align-items:center;justify-content:space-between;height:44px;padding:0 8px 0 14px;border-bottom:1px solid var(--ag-line);font-weight:600}
#bftAgent header button{width:28px;height:28px;border:0;border-radius:6px;background:none;color:var(--ag-mute);font-size:18px;line-height:1;cursor:pointer}
#bftAgent header button:hover,#bftAgent header a:hover{background:var(--ag-soft)}
#bftAgent header .ag-head{display:flex;align-items:center;gap:2px}
#bftAgent header a{display:inline-flex;align-items:center;height:28px;padding:0 8px;border-radius:6px;color:var(--ag-mute);font-weight:400;font-size:12px;text-decoration:none}
#bftAgent .ag-body{flex:1;overflow:auto;padding:4px 14px}
#bftAgent .ag-empty{color:var(--ag-mute);padding:14px 0}
#bftAgent .ag-rev{padding:10px 0;border-bottom:1px solid var(--ag-line)}
#bftAgent .ag-rev:last-child{border-bottom:0}
#bftAgent .ag-top{display:flex;justify-content:space-between;gap:8px;color:var(--ag-mute);font-size:12px}
#bftAgent .ag-state{font-weight:500}
#bftAgent .ag-state.run{color:var(--ag-q)}#bftAgent .ag-state.ok{color:var(--ag-ok)}#bftAgent .ag-state.err{color:var(--ag-err)}
#bftAgent .ag-item{display:flex;gap:6px;margin-top:6px}
#bftAgent .ag-ico{flex:none;width:14px;text-align:center;color:var(--ag-mute)}
#bftAgent .ag-ico.applied{color:var(--ag-ok)}#bftAgent .ag-ico.question{color:var(--ag-q)}#bftAgent .ag-ico.skipped{color:var(--ag-err)}
#bftAgent .ag-txt{min-width:0}
#bftAgent .ag-txt small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:var(--ag-mute);font-size:12px}
#bftAgent .ag-txt small:hover{-webkit-line-clamp:unset}
#bftAgent .ag-sec{color:var(--ag-mute)}
#bftAgent .ag-live{display:flex;align-items:center;gap:6px;margin-top:6px;color:var(--ag-mute)}
#bftAgent .ag-spin{width:11px;height:11px;border:1.5px solid var(--ag-line);border-top-color:var(--ag-fg);border-radius:50%;animation:bftSpin .8s linear infinite}
@keyframes bftSpin{to{transform:rotate(360deg)}}
#bftAgent .ag-rev.open a.ag-origin{display:block}
#bftAgent .ag-link{border:0;background:none;padding:0;margin-top:6px;color:var(--ag-mute);font:inherit;font-size:12px;text-decoration:underline;cursor:pointer}
#bftAgent .ag-err{color:var(--ag-err);font-size:12px;white-space:pre-wrap;margin-top:6px}
#bftAgent footer{border-top:1px solid var(--ag-line);padding:10px 14px 12px}
#bftAgent .ag-pend{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;padding:6px 6px 6px 10px;border-radius:8px;background:var(--ag-soft)}
#bftAgent .ag-pend[hidden]{display:none}
#bftAgent .ag-pend details{min-width:0}
#bftAgent .ag-pend summary{cursor:pointer;list-style:none}
#bftAgent .ag-pend summary::-webkit-details-marker{display:none}
#bftAgent .ag-pend ol{margin:6px 0 0;padding-left:16px;color:var(--ag-mute);font-size:12px}
#bftAgent .ag-btn{flex:none;height:26px;padding:0 10px;border:0;border-radius:6px;background:var(--ag-fg);color:var(--ag-bg);font:inherit;font-weight:500;cursor:pointer}
#bftAgent .ag-btn:disabled{opacity:.35;cursor:default}
#bftAgent input{width:100%;box-sizing:border-box;height:30px;margin-bottom:8px;padding:0 10px;border:1px solid var(--ag-line);border-radius:8px;background:var(--ag-bg);color:inherit;font:inherit}
#bftAgent .ag-mode{display:flex;align-items:center;gap:6px;margin:0 0 6px;color:var(--ag-mute);font-size:12px}
#bftAgent .ag-mode select{max-width:100%;min-width:0;padding:3px 6px;font:inherit;color:var(--ag-fg);background:var(--ag-bg);border:1px solid var(--ag-line);border-radius:6px;cursor:pointer}
#bftAgent .ag-compose{display:flex;align-items:flex-end;gap:6px;padding:6px 6px 6px 10px;border:1px solid var(--ag-line);border-radius:10px}
#bftAgent .ag-compose:focus-within{border-color:var(--ag-mute)}
#bftAgent textarea{flex:1;min-height:20px;max-height:140px;border:0;outline:0;resize:none;padding:3px 0;background:none;color:inherit;font:inherit}
#bftAgent .ag-send{flex:none;width:28px;height:28px;border:0;border-radius:50%;background:var(--ag-fg);color:var(--ag-bg);cursor:pointer;display:grid;place-items:center}
#bftAgent .ag-send svg{width:14px;height:14px}
#bftAgent .ag-msg{color:var(--ag-err);font-size:12px;margin-top:6px}
#bftAgentFresh{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:62;display:none;align-items:center;gap:10px;height:34px;padding:0 6px 0 14px;
  border-radius:17px;background:var(--ag-fg);color:var(--ag-bg);box-shadow:0 2px 10px rgba(0,0,0,.15)}
#bftAgent .ag-kind{font-weight:600;color:var(--ag-fg)}
#bftAgent .ag-model{color:var(--ag-mute);font-size:11px;margin-top:4px}
#bftAgent .ag-state.wait{color:var(--ag-mute)}
.ag-flash{animation:bftFlash 2.2s ease-out}
@keyframes bftFlash{0%,35%{background:rgba(250,204,21,.28)}100%{background:transparent}}
#agReviewDot{position:relative;display:inline-block;flex:none;width:9px;height:9px;margin:0 2px 0 0;padding:0;border:0;border-radius:50%;background:#f59e0b;vertical-align:middle;cursor:pointer;
  box-shadow:0 0 0 0 rgba(245,158,11,.6);animation:bftGlow 1.8s infinite}
#agReviewDot[hidden]{display:none}
#bftAgent .ag-review{display:flex;align-items:center;gap:8px;margin-bottom:8px;padding:6px 6px 6px 10px;border-radius:8px;background:var(--ag-soft)}
#bftAgent .ag-review[hidden]{display:none}
#bftAgent .ag-review span:nth-child(2){flex:1;min-width:0}
#bftAgent .ag-rdot{flex:none;width:8px;height:8px;border-radius:50%;background:#f59e0b;animation:bftGlow 1.8s infinite}
@keyframes bftGlow{0%{box-shadow:0 0 0 0 rgba(245,158,11,.55)}70%{box-shadow:0 0 0 9px rgba(245,158,11,0)}100%{box-shadow:0 0 0 0 rgba(245,158,11,0)}}
#agReviewTip{position:fixed;z-index:63;width:260px;padding:12px;border:1px solid var(--ag-line);border-radius:10px;background:var(--ag-bg);box-shadow:0 6px 24px rgba(0,0,0,.12)}
#agReviewTip[hidden]{display:none}
#agReviewTip p{margin:0 0 10px}
#agReviewTip .ag-row{display:flex;justify-content:flex-end;gap:6px}
#agReviewTip .ag-ghost{height:26px;padding:0 10px;border:1px solid var(--ag-line);border-radius:6px;background:none;color:inherit;font:inherit;cursor:pointer}
#agReviewTip .ag-btn{flex:none;height:26px;padding:0 10px;border:0;border-radius:6px;background:var(--ag-fg);color:var(--ag-bg);font:inherit;font-weight:500;cursor:pointer}
#bftAgentFresh button{height:24px;padding:0 10px;border:0;border-radius:12px;background:var(--ag-bg);color:var(--ag-fg);font:inherit;cursor:pointer}
@media print{#bftAgentBtn,#bftAgent,#bftAgentFresh,#agReviewDot,#agReviewTip{display:none!important}}
</style>`

const MARKUP = `<button type="button" id="bftAgentBtn" aria-controls="bftAgent" aria-expanded="false"><svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 1l1.6 4.4L14 7l-4.4 1.6L8 13l-1.6-4.4L2 7l4.4-1.6z"/></svg>ИИ-агент<span class="ag-count" id="agCount" title="Комментарии к доработке"></span><span class="dot"></span></button>
<aside id="bftAgent" aria-label="ИИ-агент правок документа" aria-hidden="true">
  <header><span>ИИ-агент</span><span class="ag-head"><a id="agSettings" href="#" target="_blank" rel="noopener" hidden>Настройки</a><button type="button" id="agClose" aria-label="Закрыть">×</button></span></header>
  <div class="ag-body"><section class="ag-comments" id="agComments" hidden><div class="ag-ch"><span>Комментарии <small id="agCTotal"></small></span><button type="button" class="ag-btn" id="agSendPanel">Отправить ИИ-агенту</button></div><div id="agCBox"></div></section><div id="agList"></div></div>
  <footer>
    <div class="ag-review" id="agReviewRow" hidden><span class="ag-rdot"></span><span id="agReviewText">Проведите полное ревью требований для согласованности</span><button type="button" class="ag-btn" id="agReviewSend">Отправить</button></div>
    <label class="ag-mode">Модель правки <select id="agMode"><option value="fast">Быстрая</option><option value="deep">Вдумчивая</option></select></label>
    <div class="ag-compose"><textarea id="agText" rows="1" placeholder="Что поправить в документе…"></textarea><button type="button" class="ag-send" id="agSendText" aria-label="Отправить"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></svg></button></div>
    <div class="ag-msg" id="agMsg" hidden></div>
  </footer>
</aside>
<div id="agReviewTip" role="dialog" aria-label="Полное ревью" hidden><p>Проведите полное ревью требований для согласованности</p><div class="ag-row"><button type="button" class="ag-ghost" id="agReviewNo">Позже</button><button type="button" class="ag-btn" id="agReviewGo">Отправить</button></div></div>
<div id="bftAgentFresh" role="status"><span>Документ обновлён</span><button type="button" id="agReload">Показать</button></div>`

function script(cfg: AgentLayer): string {
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029')
  return `<script id="bft-agent">
(function(){
  var CFG = ${json};
  var SENT_KEY = CFG.store + "-agent-sent", FAIL_KEY = CFG.store + "-agent-failed", WHO_KEY = "bft-agent-author", OPEN_KEY = "bft-agent-open";
  var dock = null;
  function $(id){ return document.getElementById(id) || (dock && dock.getElementById(id)); }
  function esc(s){ return String(s == null ? "" : s).replace(/[&<>"]/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]; }); }
  function get(k, d){ try{ var v = localStorage.getItem(k); return v == null ? d : v; }catch(e){ return d; } }
  function put(k, v){ try{ localStorage.setItem(k, v); }catch(e){} }
  function comments(){ try{ return JSON.parse(get(CFG.store, "[]")) || []; }catch(e){ return []; } }
  function sentSet(){ try{ return JSON.parse(get(SENT_KEY, "[]")) || []; }catch(e){ return []; } }
  // Не вышедшие у агента — отдельно (общий ключ для всех вкладок): сами не уходят снова, только кнопкой.
  function failSet(){ try{ return JSON.parse(get(FAIL_KEY, "[]")) || []; }catch(e){ return []; } }
  function markFailed(ts){ put(FAIL_KEY, JSON.stringify(failSet().filter(function(t){ return ts.indexOf(t) < 0; }).concat(ts).slice(-500))); }
  function unmarkFailed(ts){ put(FAIL_KEY, JSON.stringify(failSet().filter(function(t){ return ts.indexOf(t) < 0; }))); }
  var sending = new Set();
  function pending(){ var sent = sentSet(), failed = failSet(); return comments().filter(function(c){ return !c.closedAt && !sending.has(c.ts) && sent.indexOf(c.ts) < 0 && failed.indexOf(c.ts) < 0; }); }
  function retryable(){ var failed = failSet(); return comments().filter(function(c){ return !c.closedAt && failed.indexOf(c.ts) >= 0; }); }
  function when(iso){ try{ return new Date(iso).toLocaleString("ru-RU", { day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" }); }catch(e){ return ""; } }

  // Страница при обновлении документа закрывает все открытые замечания (bft-html-export.js) —
  // те, что агенту не уходили, возвращаем: их ещё не вносили.
  function reopenUnsent(){
    var sent = sentSet().concat(failSet()), now = Date.now(), changed = false;
    var list = comments().map(function(c){
      if(c.closedAt && sent.indexOf(c.ts) < 0 && now - Date.parse(c.closedAt) < 120000){
        changed = true; var x = Object.assign({}, c); delete x.closedAt; delete x.iteration; return x;
      }
      return c;
    });
    if(changed){ put(CFG.store, JSON.stringify(list)); if(!sessionStorage.getItem("bft-agent-reopened")){ sessionStorage.setItem("bft-agent-reopened", "1"); location.reload(); } }
    else sessionStorage.removeItem("bft-agent-reopened");
  }

  var drawer = $("bftAgent"), btn = $("bftAgentBtn");
  function setOpen(open){
    drawer.classList.toggle("open", open); drawer.setAttribute("aria-hidden", open ? "false" : "true"); btn.setAttribute("aria-expanded", open ? "true" : "false");
    try{ open ? sessionStorage.setItem(OPEN_KEY, "1") : sessionStorage.removeItem(OPEN_KEY); }catch(e){}
    if(open) poll(true);
  }
  btn.addEventListener("click", function(){ setOpen(!drawer.classList.contains("open")); });
  $("agClose").addEventListener("click", function(){ setOpen(false); });
  document.addEventListener("keydown", function(e){ if(!dock && e.key === "Escape" && drawer.classList.contains("open")) setOpen(false); });

  // Имя в журнал правок — если когда-то указали; не спрашиваем.
  function who(){ return get(WHO_KEY, "").trim(); }
  var mode = $("agMode");
  if(CFG.modelLabels){
    mode.options[0].textContent += " · " + CFG.modelLabels.fast.split(" · ").pop();
    mode.options[1].textContent += " · " + CFG.modelLabels.deep.split(" · ").pop();
  }
  if(CFG.settingsUrl){ $("agSettings").href = CFG.settingsUrl; $("agSettings").hidden = false; }

  function message(text){ var m = $("agMsg"); m.textContent = text || ""; m.hidden = !text; }

  // Колонку не открываем: замечание уходит агенту, ход — точкой на кнопке «ИИ-агент»,
  // ошибка — красной точкой и строкой в колонке (владелец: «не нужно каждый раз открывать панель»).
  var submitted = new Set();
  function send(remarks, onSent, onFail){
    message(""); btn.classList.remove("fail");
    fetch(CFG.reviseUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: CFG.sessionId, remarks: remarks, mode: mode.value, author: who() }) })
      .then(function(r){ return r.json().then(function(v){ if(!r.ok) throw new Error(v.error || ("HTTP " + r.status)); return v; }); })
      .then(function(v){ (v.ids || []).forEach(function(id){ submitted.add(id); }); onSent && onSent(); btn.classList.add("busy"); poll(true); })
      .catch(function(e){ onFail && onFail(); btn.classList.add("fail"); message("Не отправилось: " + e.message); });
  }
  // Один ref — один POST. До подтверждения сервера замечание остаётся доступно после перезагрузки.
  function sendComments(list){
    (list || pending().concat(retryable())).forEach(function(c){
      if(sending.has(c.ts)) return;
      sending.add(c.ts);
      unmarkFailed([c.ts]);
      send([{ section: c.section, quote: c.quote || "", text: c.text, ref: String(c.ts) }], function(){
        sending.delete(c.ts);
        put(SENT_KEY, JSON.stringify(sentSet().filter(function(t){ return t !== c.ts; }).concat(c.ts).slice(-500)));
        syncComments();
      }, function(){ sending.delete(c.ts); markFailed([c.ts]); syncComments(); });
    });
  }
  var baseline = new Set(comments().map(function(c){ return c.ts; }));
  function autoSend(){ sendComments(pending().filter(function(c){ return !baseline.has(c.ts); })); }
  var syncComments = function(){};
  function sendText(){
    var t = $("agText").value.trim();
    var submit = $("agSendText");
    if(!t || submit.disabled) return;
    submit.disabled = true;
    send([{ section: "Документ", text: t }], function(){
      if($("agText").value.trim() === t) $("agText").value = "";
      submit.disabled = false;
    }, function(){ submit.disabled = false; });
  }
  $("agSendText").addEventListener("click", sendText);
  $("agText").addEventListener("keydown", function(e){ if(e.key === "Enter" && !e.shiftKey){ e.preventDefault(); sendText(); } });
  $("agText").addEventListener("input", function(){ this.style.height = "auto"; this.style.height = Math.min(this.scrollHeight, 140) + "px"; });

  // «Комментарии» страницы ревью — в колонку агента: список #itemsList переносим целиком
  // (страница сама его рисует и удаляет записи), число — на кнопку «ИИ-агент».
  function moveComments(){
    var list = $("itemsList"), count = $("cCount");
    if(!list) return;
    $("agCBox").appendChild(list);
    syncComments = function(){
      var n = parseInt(count ? count.textContent : "0", 10) || 0;
      $("agComments").hidden = !n;
      $("agCTotal").textContent = n ? String(n) : "";
      $("agCount").textContent = n ? String(n) : "";
      $("agSendPanel").disabled = !pending().length && !retryable().length;
    }
    if(count) new MutationObserver(syncComments).observe(count, { childList: true, characterData: true, subtree: true });
    new MutationObserver(function(){ autoSend(); syncComments(); }).observe(list, { childList: true });
    syncComments();
  }
  $("agSendPanel").addEventListener("click", function(){ if(pending().length || retryable().length) sendComments(); else message("Все замечания уже у ИИ-агента."); });

  // Светящаяся точка у «Комментариев»: после локальных правок — полное ревью согласованности.
  var dot = document.createElement("button");
  dot.type = "button"; dot.id = "agReviewDot"; dot.hidden = true;
  dot.setAttribute("aria-label", "Полное ревью требований");
  var tip = $("agReviewTip");
  // Слева от кнопки «ИИ-агент» (пилюли «Комментарии» больше нет).
  function placeDot(){ btn.insertBefore(dot, btn.firstChild); }
  dot.addEventListener("click", function(e){
    e.stopPropagation();
    var r = dot.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(r.left - 12, window.innerWidth - 276)) + "px";
    tip.style.top = (r.bottom + 8) + "px";
    tip.hidden = !tip.hidden;
  });
  $("agReviewNo").addEventListener("click", function(){ tip.hidden = true; });
  document.addEventListener("click", function(e){ if(!tip.hidden && !tip.contains(e.target) && e.target !== dot) tip.hidden = true; });
  function startReview(){
    tip.hidden = true; $("agReviewRow").hidden = true;
    fetch(CFG.reviewUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: CFG.sessionId, author: who() }) })
      .then(function(r){ return r.json().then(function(v){ if(!r.ok) throw new Error(v.error || ("HTTP " + r.status)); return v; }); })
      .then(function(){ dot.hidden = true; btn.classList.add("busy"); poll(true); })
      .catch(function(e){ btn.classList.add("fail"); message("Ревью не запустилось: " + e.message); });
  }
  $("agReviewGo").addEventListener("click", startReview);
  $("agReviewSend").addEventListener("click", startReview);

  var ICON = { applied: "✓", already: "=", question: "?", skipped: "✗" };
  var LABEL = { applied: "внесено", already: "уже так", question: "открытый вопрос", skipped: "не внесено" };
  function active(r){ return r.stage === "queued" || r.stage === "writing" || r.stage === "checking"; }
  function state(r){
    if(r.kind === "undo") return '<span class="ag-state">откат</span>';
    if(r.stage === "queued") return '<span class="ag-state wait">в очереди</span>';
    if(r.stage === "writing" || r.stage === "checking") return '<span class="ag-state run">в работе</span>';
    if(r.stage === "failed") return '<span class="ag-state err">не вышло</span>';
    if(dock){
      var results = r.results || [];
      var skipped = results.filter(function(x){return x.status === "skipped";}).length;
      if(skipped) return '<span class="ag-state err">Пропущено ' + skipped + ' из ' + results.length + '</span>';
      if(results.some(function(x){return x.status === "question";})) return '<span class="ag-state run">Есть открытые вопросы</span>';
      return '<span class="ag-state ok">' + (r.edits ? "Готово · " + r.edits : "Без изменений") + '</span>';
    }
    return '<span class="ag-state ok">' + (r.edits ? "правок: " + r.edits : "без правок") + "</span>";
  }
  function live(r){
    if(r.stage === "writing") return '<div class="ag-live"><span class="ag-spin"></span>' + (r.kind === "review" ? "проверяет согласованность" : "правит") + (r.scope && r.kind !== "review" ? " · " + esc(r.scope) : "") + (r.progress && r.progress.chars ? " · " + r.progress.chars + " зн." : "") + (r.progress && r.progress.round > 1 ? " · круг " + r.progress.round : "") + "</div>";
    if(r.stage === "checking") return '<div class="ag-live"><span class="ag-spin"></span>проверяет шаблон</div>';
    return "";
  }
  function resultItem(res, text, section){
    var ico = res ? ICON[res.status] : "·", cls = res ? res.status : "";
    var note = res ? LABEL[res.status] + (res.note ? " — " + res.note : "") : "";
    return '<div class="ag-item"><span class="ag-ico ' + cls + '">' + ico + '</span><span class="ag-txt">' + (section && section !== "Документ" ? '<span class="ag-sec">' + esc(section) + " · </span>" : "") + '<span class="ag-main">' + esc(text) + "</span>" + (note ? "<small>" + esc(note) + "</small>" : "") + "</span></div>";
  }
  // Раскрытые записи — по id: опрос перерисовывает список, раскрытое не схлопывается.
  var openRevs = {};
  var lastHistory = "";
  var lastData;
  function renderList(data){
    lastData = data;
    var history = (dock ? "dock" : "page") + JSON.stringify(data.items);
    if(history === lastHistory) return;
    lastHistory = history;
    var list = $("agList");
    var expanded = new Set(Array.from(list.querySelectorAll("details[open]"), function(d){ return d.dataset.entry; }));
    var focused = dock && dock.activeElement && dock.activeElement.closest("details[data-entry]");
    var feed = drawer.querySelector(".ag-body");
    var follow = dock && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
    list.innerHTML = data.items.length ? data.items.map(function(r){
      var top = '<div class="ag-top"><span>' + esc(when(r.at)) + (r.author ? " · " + esc(r.author) : "") + "</span>" + state(r) + "</div>";
      // Ответ формы вопросов (ADR-0027): ссылка на сам вопрос в форме.
      var origin = r.origin && r.originUrl ? '<a class="ag-link ag-origin" href="' + esc(r.originUrl) + '" target="_blank" rel="noopener">Вопрос формы: ' + esc(String(r.origin.question || "").slice(0, 120)) + "</a>" : "";
      var head = '<div class="ag-rev' + (openRevs[r.id] ? " open" : "") + '" data-rev="' + esc(r.id) + '" title="Подробнее">';
      if(!dock && r.kind === "undo") return head + top + '<div class="ag-item"><span class="ag-ico">↺</span><span class="ag-txt">Правка отменена</span></div></div>';
      var items;
      if(r.kind === "review"){
        items = '<div class="ag-item"><span class="ag-ico">◎</span><span class="ag-txt"><span class="ag-kind">Полное ревью согласованности</span></span></div>'
          + (r.results || []).map(function(res){ return resultItem(res, res.note || LABEL[res.status], ""); }).join("");
      } else {
        items = (r.remarks || []).map(function(m, i){ return resultItem((r.results || []).filter(function(x){ return x.n === i + 1; })[0], m.text, m.section); }).join("");
      }
      // Запасная модель — жёлтой точкой слева от замечания, текст — подсказкой (не строкой под ним).
      var warn = r.notice && !r.error ? '<span class="ag-warn" title="' + esc(r.notice) + '" aria-label="' + esc(r.notice) + '"></span>' : "";
      var report = items + origin + live(r) + (r.error ? '<div class="ag-err">' + esc(r.error) + "</div>" : "")
        + (r.model && !active(r) ? '<div class="ag-model">' + esc(r.model) + (warn ? " · запасная" : "") + "</div>" : "")
        + (r.undoable ? '<button type="button" class="ag-link" data-undo="' + esc(r.id) + '">Откатить</button>' : "");
      if(!dock) return head + warn + top + report + "</div>";
      var remarks = r.remarks || [];
      var prompt = r.kind === "review" ? "Полное ревью" : r.kind === "undo" ? "Отменить правку" : remarks[0] && remarks[0].text;
      var date = when(r.at);
      var time = new Date(r.at).toLocaleTimeString("ru-RU", {hour:"2-digit", minute:"2-digit"});
      return '<div class="ag-turn">' + (prompt ? '<div class="ag-prompt">' + esc(prompt) + '</div>' : "")
        + '<details class="ag-receipt" data-entry="' + esc(r.id) + '"' + (expanded.has(String(r.id)) ? ' open' : '') + '>'
        + '<summary>' + state(r) + '<time datetime="' + esc(r.at) + '" title="' + esc(date) + '">' + esc(time) + '</time></summary>'
        + '<div class="ag-report"><div class="ag-model">' + esc(date) + (r.author ? " · " + esc(r.author) : "") + '</div>'
        + (r.notice ? '<div class="ag-model">' + esc(r.notice) + '</div>' : '') + report + '</div></details></div>';
    }).join("") : "";
    if(focused){
      var entry = Array.from(list.querySelectorAll("details")).find(function(d){ return d.dataset.entry === focused.dataset.entry; });
      if(entry) entry.querySelector("summary").focus({preventScroll:true});
    }
    if(follow) feed.scrollTop = feed.scrollHeight;
  }
  $("agList").addEventListener("click", function(e){
    var b = e.target.closest("[data-undo]");
    if(!b){
      var rev = e.target.closest("[data-rev]");
      if(rev && !(window.getSelection && String(window.getSelection()))){ var id = rev.getAttribute("data-rev"); openRevs[id] = !openRevs[id]; rev.classList.toggle("open", !!openRevs[id]); }
      return;
    }
    if(!confirm("Отменить эту правку агента?")) return;
    b.disabled = true;
    fetch(CFG.undoUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: CFG.sessionId, id: b.getAttribute("data-undo"), author: who() }) })
      .then(function(r){ return r.json().then(function(v){ if(!r.ok) throw new Error(v.error || r.status); }); })
      .then(function(){ poll(true); }).catch(function(err){ b.disabled = false; message("Откат не вышел: " + err.message); });
  });

  // Перезагрузка сохраняет положение колонки: была закрыта — останется закрытой.
  function reload(){ try{ sessionStorage.setItem("bft-agent-scroll", String(window.scrollY)); }catch(e){} location.reload(); }
  $("agReload").addEventListener("click", reload);

  // — точечная перерисовка: разделы страницы от <h2 id> (или свёрнутого <details class="fold">) до следующего —
  function isStart(n){ return n.nodeType === 1 && ((n.tagName === "H2" && n.id) || (n.tagName === "DETAILS" && n.classList.contains("fold")) || n.tagName === "FOOTER"); }
  function replaceBlock(id, html){
    var h = document.getElementById(id), main = document.querySelector("main");
    if(!h || !main || !main.contains(h)) return false;
    var top = h; while(top.parentElement && top.parentElement !== main) top = top.parentElement;
    var old = [top], n = top.nextSibling;
    while(n && !isStart(n)){ old.push(n); n = n.nextSibling; }
    var t = document.createElement("template"); t.innerHTML = html;
    var fresh = Array.prototype.slice.call(t.content.childNodes);
    fresh.forEach(function(x){ main.insertBefore(x, top); });
    old.forEach(function(x){ x.remove(); });
    fresh.forEach(function(x){ if(x.nodeType === 1){ x.classList.add("ag-flash"); setTimeout(function(){ x.classList.remove("ag-flash"); }, 2400); } });
    if(window.mermaid){ var m = []; fresh.forEach(function(x){ if(x.nodeType === 1) m = m.concat(Array.prototype.slice.call(x.matches(".mermaid") ? [x] : x.querySelectorAll(".mermaid"))); }); if(m.length) try{ mermaid.run({ nodes: m }); }catch(e){} }
    return true;
  }
  function patch(ids){
    if(!ids.length) return Promise.resolve(true);
    var y = window.scrollY;
    return fetch(CFG.sectionUrl + "?session=" + encodeURIComponent(CFG.sessionId) + "&ids=" + encodeURIComponent(ids.join(",")), { cache: "no-store" })
      .then(function(r){ return r.json(); })
      .then(function(v){
        if(!v || !v.sections) return false;
        var ok = v.sections.length === ids.length;
        v.sections.forEach(function(b){ ok = replaceBlock(b.id, b.html) && ok; });
        if(window.bftReview) window.bftReview.refresh(v.docRev);
        resync = true;
        window.scrollTo(0, y);
        return ok;
      })
      .catch(function(){ return false; });
  }
  // Отправленные замечания: внесено — закрыть на странице; не вышло — в «не вышло»
  // (сами не уходят снова ни из этой вкладки, ни из соседней — только кнопкой «Отправить ИИ-агенту»).
  function settleComments(done){
    if(!done.length) return;
    var refs = {}, retry = {};
    // «Не внесено» (агент сам признал или документ не изменился) — не закрываем, как неудачу.
    done.forEach(function(r){ (r.remarks || []).forEach(function(m, i){
      if(!m.ref) return;
      var res = (r.results || []).filter(function(x){ return x.n === i + 1; })[0];
      if(r.stage === "ready" && !(res && res.status === "skipped")) refs[m.ref] = 1; else retry[m.ref] = 1;
    }); });
    var now = new Date().toISOString(), changed = false;
    var list = comments().map(function(c){ if(refs[String(c.ts)] && !c.closedAt){ changed = true; var x = Object.assign({}, c); x.closedAt = now; x.iteration = 0; return x; } return c; });
    if(changed) put(CFG.store, JSON.stringify(list));
    var again = comments().filter(function(c){ return retry[String(c.ts)] && !c.closedAt; }).map(function(c){ return c.ts; });
    if(again.length){ markFailed(again); syncComments(); }
    if(changed && window.bftReview) window.bftReview.render();
  }

  // seenAt — версия документа, которую показывает страница; resync — после своей правки
  // принять следующую версию сервера без плашки «Документ обновлён».
  var running = false, timer = null, seenAt = CFG.deepAt, known = null, resync = false;
  var polling = false, pollAgain = false;
  function poll(now){
    clearTimeout(timer);
    if(polling){ pollAgain = true; return; }
    var go = function(){
      polling = true;
      fetch(CFG.statusUrl + "?session=" + encodeURIComponent(CFG.sessionId), { cache: "no-store" })
        .then(function(r){ return r.json(); })
        .then(function(data){
          if(!data || !data.items) return;
          running = !!data.running;
          btn.classList.toggle("busy", running);
          if(running) btn.classList.remove("fail");
          renderList(data);
          var busyReview = data.items.some(function(r){ return r.kind === "review" && active(r); });
          dot.hidden = !data.reviewDue || busyReview;
          $("agReviewRow").hidden = dot.hidden;
          $("agReviewText").textContent = data.reviewAfterForm
            ? "Ответы формы внесены — проведите полное ревью требований для согласованности"
            : "Проведите полное ревью требований для согласованности";
          if(dock) $("agReviewSend").title = $("agReviewText").textContent;
          var first = known === null, prev = known || {};
          known = {};
          data.items.forEach(function(r){ known[r.id] = r.stage; });
          if(first && !submitted.size) return;
          // Закончилось с прошлого опроса: правка, ревью, откат (новые — тоже: могли пройти между опросами).
          var done = data.items.filter(function(r){ return (submitted.has(r.id) || (!first && (!prev[r.id] || active({ stage: prev[r.id] })))) && !active(r); });
          done.forEach(function(r){ submitted.delete(r.id); });
          settleComments(done.filter(function(r){ return r.kind === "revise"; }));
          var changed = done.filter(function(r){ return r.stage === "ready" && (r.kind === "undo" || r.edits); }).reverse();
          if(!changed.length){
            if(running || resync){ if(!running){ resync = false; seenAt = data.deepAt; } return; }
            if(data.deepAt && seenAt && data.deepAt !== seenAt) $("bftAgentFresh").style.display = "flex";
            return;
          }
          // Своя правка: новую версию принять сразу — параллельный опрос не должен счесть её чужой.
          seenAt = data.deepAt; resync = true;
          if(changed.some(function(r){ return !r.sections; })){ reload(); return; }
          var ids = [];
          changed.forEach(function(r){ r.sections.forEach(function(id){ if(ids.indexOf(id) < 0) ids.push(id); }); });
          return patch(ids).then(function(ok){ if(!ok) reload(); });
        })
        .catch(function(){})
        .then(function(){
          polling = false;
          if(pollAgain){ pollAgain = false; poll(true); }
          else timer = setTimeout(go, running ? 1000 : 20000);
        });
    };
    if(now) go(); else timer = setTimeout(go, 20000);
  }

  // In Harness the existing agent owns the queue and preview. The host supplies
  // its right-hand slot; handlers keep their original document and session context.
  function enableDock(){
    if(window.parent === window || new URLSearchParams(location.search).get("agentDock") !== "1") return;
    document.addEventListener("bft-mount-agent", function(event){
      var host = event.detail;
      if(!host || host.ownerDocument !== parent.document || dock) return;
      dock = host.shadowRoot || host.attachShadow({mode:"open"});
      var style = document.getElementById("bft-agent-style").cloneNode(true);
      var theme = document.createElement("style");
      theme.textContent = host.dataset.agentStyle;
      // Historical exports render inline comments through document.getElementById.
      // Keep their list in the preview and forward each action to the original row.
      var list = document.getElementById("itemsList");
      if(list){
        var original = document.getElementById("panel");
        if(!original){ original = document.createElement("div"); original.hidden = true; document.body.appendChild(original); }
        original.appendChild(list);
        var mirror = document.createElement("div");
        mirror.className = "ag-comment-list";
        $("agCBox").appendChild(mirror);
        function copy(){
          mirror.replaceChildren();
          Array.from(list.children).forEach(function(row){
            var view = row.cloneNode(true);
            var actions = row.querySelectorAll("button");
            view.querySelectorAll("button").forEach(function(b,i){ b.onclick = function(){ actions[i].click(); }; });
            mirror.appendChild(view);
          });
        }
        new MutationObserver(copy).observe(list,{subtree:true,childList:true,characterData:true});
        copy();
      }
      var settings = $("agSettings");
      if(!settings.hidden){
        settings.href = settings.href;
        settings.textContent = "⚙";
        settings.title = "Настройки агента";
        settings.setAttribute("aria-label", settings.title);
        drawer.querySelector(".ag-compose").prepend(settings);
      }
      dock.replaceChildren(style, theme, drawer);
      drawer.classList.add("open");
      drawer.setAttribute("aria-hidden","false");
      $("agReviewSend").textContent = "Провести ревью";
      if(lastData) renderList(lastData);
      $("agText").setAttribute("aria-label","Правка БФТ");
      host.setAttribute("data-agent-ready","");
      window.addEventListener("pagehide", function(){
        if(drawer.parentNode === dock){ dock.replaceChildren(); host.removeAttribute("data-agent-ready"); }
      }, {once:true});
    });
    parent.postMessage({type:"bft-agent-ready"}, location.origin);
  }
  function start(){
    reopenUnsent();
    moveComments();
    autoSend();
    placeDot();
    try{
      var y = sessionStorage.getItem("bft-agent-scroll");
      if(y){ sessionStorage.removeItem("bft-agent-scroll"); window.scrollTo(0, parseInt(y, 10) || 0); }
      if(sessionStorage.getItem(OPEN_KEY)) setOpen(true);
    }catch(e){}
    enableDock();
    poll(true);
  }
  // После скрипта страницы ревью: он закрывает замечания и рисует «Комментарии».
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
</script>`
}

/** Колонка агента — перед </body> страницы полного БФТ. */
export function agentLayer(cfg: AgentLayer): string {
  return STYLE + MARKUP + script(cfg)
}

export function withAgent(page: string, cfg: AgentLayer): string {
  // Перенос заявки копирует готовый экспорт побайтно. Привязываем и старый скрипт
  // к получателю до его первого чтения localStorage. Исходный документ остаётся независимым.
  const rev = docRevOf(page)
  page = page.replace(/^(  var STORE_KEY = )("bft-comments-(?:[^"\\]|\\.)*");(?=\r?\n  var DOC_NAME = )/m, (line, declaration: string, literal: string) => {
    const source = JSON.parse(literal) as string
    if (source === cfg.store) return line
    const safe = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c')
    return declaration + safe(cfg.store) + `;
  (function(){
    try {
      var old = ${safe(source)};
      if(localStorage.getItem(old + "-rev") !== ${safe(rev ?? '')}) return;
      var migrated = STORE_KEY + "-imported-" + old;
      if(localStorage.getItem(migrated)) return;
      var read = function(k){ return JSON.parse(localStorage.getItem(k) || "[]"); };
      var list = read(STORE_KEY);
      var seen = new Set(list.map(function(c){ return c.ts; }).concat(read(old + "-agent-sent"), read(old + "-agent-failed")));
      var pending = read(old).filter(function(c){ return !c.closedAt && !seen.has(c.ts); });
      if(pending.length) localStorage.setItem(STORE_KEY, JSON.stringify(list.concat(pending)));
      localStorage.setItem(migrated, "1");
    } catch(e){}
  })();`
  })
  const at = page.lastIndexOf('</body>')
  return at < 0 ? page + agentLayer(cfg) : page.slice(0, at) + agentLayer(cfg) + page.slice(at)
}
