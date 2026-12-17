/**
 * «Отгрузить в прод» на странице полного БФТ (ADR-0028, ADR-0031): вкладка в рейке боковых
 * панелей (ADR-0026) и своя выдвижная панель справа с двумя разделами:
 *  - «Confluence» — выбор родительской страницы (ТОП-5, поиск по названию, вставка ссылки)
 *    и ход отправки по шагам из workflow ConfluencePublish;
 *  - «JIRA» — выбор проекта команды, «Соединить» и ход workflow JiraShip: эпик, связь эпика
 *    с документом Confluence, история «Проработка БФТ-требований», её закрытие.
 * Раздел, который не настроен (нет ключа Confluence, подключения к JIRA MCP или проектов),
 * говорит, чего не хватает, и кнопки отправки в нём нет; администратору — «Настроить подключение».
 * Ход читается с сервера при каждом открытии страницы — перезагрузка его не теряет.
 * Без сборки: строка HTML + небольшой скрипт, данные — через textContent.
 */

const STYLE = `<style id="cs-cf-style">
.cs-rail-tab.cf{ background:#0b57d0; }
.cs-cf-btn{ font:600 .85rem/1.2 system-ui,sans-serif; border:1px solid var(--fg); background:var(--bg); color:var(--fg); border-radius:6px; padding:.35rem .7rem; cursor:pointer; margin:0 0 1rem; }
.cs-cf{ position:fixed; right:0; top:0; bottom:0; width:min(440px, 100vw); z-index:64; display:none; flex-direction:column;
  background:var(--bg); color:var(--fg); border-left:1px solid var(--fg); box-shadow:-3px 0 0 var(--line-soft, #ddd); font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif; }
.cs-cf.open{ display:flex; }
.cs-cf-head{ display:flex; align-items:center; justify-content:space-between; gap:.5rem; padding:.9rem 1rem .6rem; border-bottom:1px solid var(--line-soft, #ddd); }
.cs-cf-head h4{ margin:0; font-size:.95rem; }
.cs-cf-x{ background:none; border:1px solid var(--line-soft, #ddd); color:var(--fg); cursor:pointer; font-size:1rem; line-height:1; padding:.1rem .5rem; border-radius:4px; }
.cs-cf-body{ flex:1; overflow-y:auto; padding:.6rem 1rem 1rem; }
.cs-cf-group{ margin:1rem 0 .35rem; font-size:.72rem; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); }
.cs-cf-note{ color:var(--muted); font-size:.84rem; margin:.3rem 0; }
.cs-cf-pub{ border:1px solid #2f7d32; border-radius:6px; padding:.5rem .7rem; font-size:.85rem; margin:.4rem 0; }
.cs-cf-search{ width:100%; box-sizing:border-box; font:inherit; font-size:.9rem; padding:.45rem .6rem; border:1px solid var(--fg); background:transparent; color:inherit; border-radius:6px; }
.cs-cf-list{ list-style:none; margin:0; padding:0; }
.cs-cf-item{ display:block; border:1px solid var(--line-soft, #ddd); border-radius:6px; padding:.45rem .6rem; margin:.35rem 0; cursor:pointer; }
.cs-cf-item:hover{ border-color:var(--fg); }
.cs-cf-item.pin b::before{ content:"★ "; color:#b8860b; }
.cs-cf-item.sel{ border-color:#0b57d0; box-shadow:0 0 0 1px #0b57d0 inset; }
.cs-cf-item b{ display:block; font-size:.9rem; }
.cs-cf-item small{ display:block; color:var(--muted); font-size:.76rem; margin-top:.1rem; }
.cs-cf-foot{ border-top:1px solid var(--line-soft, #ddd); padding:.8rem 1rem 1rem; }
.cs-cf-chosen{ font-size:.84rem; margin:0 0 .5rem; color:var(--muted); }
.cs-cf-chosen b{ color:var(--fg); }
.cs-cf-main{ display:block; width:100%; font:600 .92rem/1.2 system-ui,sans-serif; padding:.6rem .8rem; border:1px solid var(--fg); border-radius:8px; background:var(--fg); color:var(--bg); cursor:pointer; }
.cs-cf-main:disabled{ opacity:.45; cursor:not-allowed; }
.cs-cf-alt{ display:block; width:100%; margin-top:.4rem; font:inherit; font-size:.85rem; padding:.45rem; border:1px solid var(--line-soft, #ddd); border-radius:8px; background:none; color:inherit; cursor:pointer; }
.cs-cf-steps{ list-style:none; margin:.4rem 0; padding:0; }
.cs-cf-step{ display:flex; gap:.6rem; padding:.5rem 0; border-bottom:1px solid var(--line-soft, #ddd); }
.cs-cf-step i{ font-style:normal; width:1.3rem; text-align:center; flex:none; }
.cs-cf-step.running i{ animation:cs-cf-spin 1s linear infinite; display:inline-block; }
.cs-cf-step.done i{ color:#2f7d32; } .cs-cf-step.failed i{ color:#c00; }
.cs-cf-step small{ display:block; color:var(--muted); font-size:.78rem; }
.cs-cf-step.failed small{ color:#c00; }
@keyframes cs-cf-spin{ to{ transform:rotate(360deg); } }
.cs-cf-err{ border:1px solid #c00; color:#c00; border-radius:6px; padding:.5rem .7rem; font-size:.86rem; margin:.6rem 0; }
.cs-cf-ok{ border:1px solid #2f7d32; border-radius:6px; padding:.6rem .7rem; margin:.6rem 0; }
.cs-cf-ok a{ font-weight:600; word-break:break-all; }
.cs-cf-tabs{ display:flex; gap:.3rem; padding:.5rem 1rem 0; border-bottom:1px solid var(--line-soft, #ddd); }
.cs-cf-tabs button{ font:600 .86rem/1.2 system-ui,sans-serif; padding:.45rem .8rem; border:1px solid transparent; border-bottom:0; border-radius:6px 6px 0 0; background:none; color:var(--muted); cursor:pointer; margin-bottom:-1px; }
.cs-cf-tabs button[aria-selected="true"]{ color:var(--fg); border-color:var(--line-soft, #ddd); background:var(--bg); }
.cs-cf-gate{ border:1px solid #b45309; border-radius:6px; padding:.6rem .7rem; margin:.6rem 0; font-size:.86rem; }
.cs-cf-gate ul{ margin:.3rem 0 0; padding-left:1.1rem; }
.cs-cf-plan{ margin:.3rem 0; padding-left:1.2rem; color:var(--muted); font-size:.84rem; }
.cs-cf-links a{ font-weight:600; }
.cs-bind [hidden]{display:none}.cs-bind{padding:10px 14px;border-bottom:1px solid var(--line);font:13px/1.4 system-ui}.cs-bind a{float:right}.cs-bind form{display:flex;gap:6px;margin-top:5px}.cs-bind input{min-width:0;flex:1}.cs-bind small{display:block}
@media print{ .cs-cf, .cs-cf-btn{ display:none !important; } }
</style>`

/**
 * Разбор ответа портала в браузере — строкой JS, чтобы её же гонять в тестах (`new Function`).
 * Не-JSON вместо данных (502 nginx во время выкладки, страница входа после истёкшей сессии,
 * 404) — не сырой `Unexpected token '<'`, а понятная ошибка: `status` — код HTTP (0 — нет связи),
 * `transient` — временная, опрос можно продолжать.
 */
export const READ_JSON_JS = `function cfHttpError(status, redirected){
  var m, t=false;
  if(status===401||status===403||redirected||(status>=200&&status<400)) m="Сессия истекла — обновите страницу и войдите снова.";
  else if(status===502||status===503||status===504){ m="Портал перезапускается или временно недоступен (HTTP "+status+"). Повторите через минуту."; t=true; }
  else if(status===404) m="Портал не нашёл адрес (HTTP 404) — обновите страницу.";
  else m="Портал ответил не данными, а страницей (HTTP "+status+"). Обновите страницу и повторите.";
  var e=new Error(m); e.status=status; e.transient=t; return e;
}
function cfNetError(e){ if(e&&typeof e.status==="number") return e; var x=new Error("Нет связи с порталом — проверьте сеть и повторите через минуту."); x.status=0; x.transient=true; return x; }
function cfReadJson(r){
  var ct=((r.headers&&r.headers.get("content-type"))||"").toLowerCase();
  if(ct.indexOf("json")<0) return r.text().catch(function(){ return ""; }).then(function(){ throw cfHttpError(r.status, r.redirected); });
  return r.json().then(function(j){
    if(!r.ok){ var e=new Error((j&&j.error)||("Ошибка портала (HTTP "+r.status+")")); e.status=r.status; e.transient=false; throw e; }
    return j;
  }, function(){ throw cfHttpError(r.status, r.redirected); });
}
function cfFetch(path, init){ return fetch(path, init).catch(function(e){ throw cfNetError(e); }).then(cfReadJson); }`

/** Сколько опросов подряд (по 2 с) переживаем без связи — перезапуск портала занимает ~30–60 с. */
const POLL_LOST_LIMIT = 45

function drawer(sessionId: string): string {
  const s = JSON.stringify(encodeURIComponent(sessionId))
  return `<aside class="cs-cf" id="csCf" aria-label="Отгрузить в прод" aria-hidden="true">
<div class="cs-cf-head"><h4>Отгрузить в прод</h4><button type="button" class="cs-cf-x" id="csCfX" aria-label="Закрыть">×</button></div>
<div class="cs-cf-tabs" role="tablist"><button type="button" role="tab" data-ship-tab="cf" aria-selected="true">Confluence</button><button type="button" role="tab" data-ship-tab="jira" aria-selected="false">JIRA</button></div>
<section class="cs-bind" aria-label="Связь с заявкой">
<label for="csBindInput" id="csBindLabel">Страница Confluence</label>
<a id="csBindLink" target="_blank" rel="noopener noreferrer" hidden>Открыть ↗</a>
<form id="csBindForm"><input class="cs-cf-search" id="csBindInput" placeholder="Ссылка на страницу" /><button type="submit" class="cs-cf-alt">Сохранить</button></form>
<a id="csBindLogin" href="customer-form.admin?login=1" target="_blank" rel="noopener noreferrer" hidden>Войти для редактирования</a><small role="status" id="csBindStatus"></small>
</section>
<div class="cs-cf-body" id="csCfBody"></div>
<div class="cs-cf-foot" id="csCfFoot"></div>
</aside>
<script id="cs-cf-script">(function(){
${READ_JSON_JS}
var S=${s}, box=document.getElementById("csCf"), body=document.getElementById("csCfBody"), foot=document.getElementById("csCfFoot");
var chosen=null, data=null, poll=null, timer=null, last=null, attempt=null, mode="cf", info=null, project=null, jlast=null;
var refs=null, bindingVersion=0, dirty=false;
var bindInput=document.getElementById("csBindInput"), bindLink=document.getElementById("csBindLink"), bindForm=document.getElementById("csBindForm"), bindStatus=document.getElementById("csBindStatus");
function referencePath(){return "customer-form.requestReferences?session="+S;}
function bindValue(){return refs && refs[mode==="cf"?"confluence":"jira"] || "";}
function drawBinding(){
  var url=bindValue(); bindLink.hidden=!url; if(url)bindLink.href=url; else bindLink.removeAttribute("href");
  bindForm.hidden=!(refs&&refs.editable);document.getElementById("csBindLogin").hidden=!refs||refs.editable;
  if(!dirty)bindInput.value=url;
  document.getElementById("csBindLabel").textContent=mode==="cf"?"Страница Confluence":"Эпик JIRA";
  bindInput.placeholder=mode==="cf"?"Ссылка на существующую страницу":"Ссылка на эпик или ключ JIRA";
}
function readBinding(){
  var v=++bindingVersion;
  return get(referencePath()).then(function(r){if(v!==bindingVersion)return; var previous=bindValue(), previousWiki=refs&&refs.confluence;refs=r;drawBinding();if(mode==="jira"&&info&&previousWiki!==r.confluence&&document.getElementById("csJiraProjects"))jira(true);if(previous!==bindValue())attempt=null;if(mode==="cf"&&previous!==bindValue()&&document.getElementById("csCfSend"))renderFoot();},function(e){if(v===bindingVersion)bindStatus.textContent=e.message;});
}
bindInput.addEventListener("input",function(){dirty=true;});
bindForm.addEventListener("submit",function(e){
  e.preventDefault();var field=mode==="cf"?"confluence":"jira", button=bindForm.querySelector("button");
  button.disabled=true;bindStatus.textContent="";++bindingVersion;
  cfFetch(referencePath(),{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({field:field,value:bindInput.value})})
    .then(function(r){++bindingVersion;refs=r;attempt=null;if(field===(mode==="cf"?"confluence":"jira")){dirty=false;bindStatus.textContent="Сохранено в заявке";}drawBinding();try{localStorage.setItem("bft-reference-change",String(Date.now()));}catch(e){} if(mode==="cf"&&document.getElementById("csCfSend"))renderFoot();})
    .catch(function(e){bindStatus.textContent=e.message;}).finally(function(){button.disabled=false;});
});
window.addEventListener("storage",function(e){if(e.key==="bft-reference-change"&&box.classList.contains("open"))readBinding();});
window.setInterval(function(){if(!document.hidden&&box.classList.contains("open"))readBinding();},5000);
function el(tag, cls, text){ var e=document.createElement(tag); if(cls) e.className=cls; if(text!=null) e.textContent=text; return e; }
function get(path){ return cfFetch(path, {headers:{accept:"application/json"}, credentials:"same-origin"}); }
function open(){ box.classList.add("open"); box.setAttribute("aria-hidden","false"); }
function close(){ box.classList.remove("open"); box.setAttribute("aria-hidden","true"); }
document.getElementById("csCfX").addEventListener("click", close);
document.querySelectorAll("[data-cs-cf]").forEach(function(b){ b.addEventListener("click", function(){ open(); show(mode); }); });
function label(t){ document.querySelectorAll("[data-cs-cf]").forEach(function(b){ b.textContent=t; }); }
document.querySelectorAll("[data-ship-tab]").forEach(function(b){ b.addEventListener("click", function(){ show(b.getAttribute("data-ship-tab")); }); });
// Что настроено и кто смотрит (администратору — «Настроить подключение»): один запрос на открытие.
function getInfo(){ return get("customer-form.jiraShip?session="+S).then(function(j){ info=j; return j; }, function(){ return info; }); }
function settingsHref(section){ var u=(info&&info.settingsUrl)||"customer-form.admin?to=settings&section=integrations"; return u.replace(/section=[a-z-]+/, "section="+section); }
// Раздел не настроен: что не так, и кнопка настройки — администратору, остальным — к кому идти.
function gate(title, lines, section){
  body.textContent=""; foot.textContent="";
  var g=el("div","cs-cf-gate"); g.id="csShipGate"; g.appendChild(el("b",null,title));
  var ul=el("ul"); lines.forEach(function(t){ ul.appendChild(el("li",null,t)); }); g.appendChild(ul); body.appendChild(g);
  if(info && info.admin){ var a=el("a","cs-cf-main","Настроить подключение"); a.href=settingsHref(section); a.target="_top"; a.id="csShipSetup"; a.style.textAlign="center"; a.style.textDecoration="none"; a.style.boxSizing="border-box"; foot.appendChild(a); }
  else foot.appendChild(el("p","cs-cf-note","Настройку делает администратор портала — передайте ему, чего не хватает."));
}
function show(m){
  mode=m==="jira"?"jira":"cf"; dirty=false; bindStatus.textContent=""; drawBinding(); readBinding(); stopPoll(); stopJPoll();
  document.querySelectorAll("[data-ship-tab]").forEach(function(b){ b.setAttribute("aria-selected", b.getAttribute("data-ship-tab")===mode?"true":"false"); });
  if(mode==="jira") jira(); else start();
}
function item(p, reasons){
  var li=el("li","cs-cf-item"); li.tabIndex=0; li.setAttribute("role","option");
  li.appendChild(el("b",null,p.title));
  var meta=[p.space?("пространство "+p.space):"", (reasons||[]).join(" · ")].filter(Boolean).join(" — ");
  if(meta) li.appendChild(el("small",null,meta));
  function pick(){ chosen={id:p.id,title:p.title,space:p.space,url:p.url}; body.querySelectorAll(".cs-cf-item").forEach(function(x){ x.classList.toggle("sel", x===li); }); renderFoot(); }
  li.addEventListener("click", pick); li.addEventListener("keydown", function(e){ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); pick(); } });
  if(chosen && chosen.id===p.id) li.classList.add("sel");
  return li;
}
function renderFoot(){
  foot.textContent="";
  var c=el("p","cs-cf-chosen");
  if(bindValue()){c.textContent="Обновить содержимое привязанной страницы Confluence."; }
  else if(chosen){ c.appendChild(document.createTextNode("Подстраницей страницы ")); c.appendChild(el("b",null,"«"+chosen.title+"»")); }
  else c.textContent="Выберите родительскую страницу — БФТ появится её подстраницей.";
  foot.appendChild(c);
  var go=el("button","cs-cf-main", data&&data.published?"Отправить (обновить страницу)":"Отправить"); go.type="button"; go.id="csCfSend"; go.disabled=!chosen&&!bindValue(); if(bindValue())go.textContent="Обновить привязанную страницу";
  go.addEventListener("click", send); foot.appendChild(go);
}
function renderPick(){
  stopPoll(); body.textContent="";
  body.appendChild(el("div","cs-cf-group","Найти свою страницу"));
  var q=el("input","cs-cf-search"); q.type="search"; q.id="csCfQ"; q.placeholder="Название страницы или ссылка на неё"; q.autocomplete="off"; body.appendChild(q);
  var found=el("ul","cs-cf-list"); found.id="csCfFound"; body.appendChild(found);
  var hint=el("p","cs-cf-note"); body.appendChild(hint);
  q.addEventListener("input", function(){ clearTimeout(timer); var v=q.value.trim(); found.textContent=""; hint.textContent=""; if(v.length<2) return;
    timer=setTimeout(function(){ hint.textContent="Ищу…"; get("customer-form.confluenceSearch?session="+S+"&q="+encodeURIComponent(v)).then(function(r){
      if(q.value.trim()!==v) return; hint.textContent=r.message||""; r.results.forEach(function(p){ found.appendChild(item(p,[])); });
      if(r.results.length===1 && /^https?:|^\\d+$/.test(v)){ found.firstChild.click(); }
    }).catch(function(e){ hint.textContent=e.message; }); }, 400); });
  body.appendChild(el("div","cs-cf-group", data.suggestions.some(function(p){ return p.pinned; })?"Рекомендуемые и ТОП-5 по смыслу заявки":"Куда лучше положить — ТОП-5"));
  if(!data.suggestions.length) body.appendChild(el("p","cs-cf-note", data.searchable?"Подходящих страниц не нашлось — найдите свою поиском выше.":"Поиск по Confluence сейчас недоступен — вставьте ссылку на страницу."));
  var list=el("ul","cs-cf-list"); list.id="csCfTop"; data.suggestions.forEach(function(p){ var li=item(p,p.reasons); if(p.pinned){ li.classList.add("pin"); li.setAttribute("data-pinned",""); } list.appendChild(li); }); body.appendChild(list);
  renderFoot();
}
var ICON={pending:"○", running:"◌", done:"✓", failed:"✕"};
function renderProgress(r){
  body.textContent=""; foot.textContent="";
  var p=r.progress||{status:"running"};
  var par=r.parent||p.parent; body.appendChild(el("p","cs-cf-note", par?("Подстраница «"+par.title+"»"):"Отправка"));
  var steps=p.steps||[{key:"start",label:"Отправка запущена — ждём исполнителя",status:"running"}];
  var ul=el("ol","cs-cf-steps"); ul.id="csCfSteps";
  steps.forEach(function(s){ var li=el("li","cs-cf-step "+s.status); li.dataset.step=s.key; li.appendChild(el("i",null,ICON[s.status]||"○")); var t=el("div"); t.appendChild(el("span",null,s.label)); if(s.detail) t.appendChild(el("small",null,s.detail)); li.appendChild(t); ul.appendChild(li); });
  body.appendChild(ul);
  (p.warnings||[]).forEach(function(w){ body.appendChild(el("p","cs-cf-note","⚠ "+w)); });
  if(p.status==="done"){readBinding();
    var ok=el("div","cs-cf-ok"); ok.id="csCfDone"; ok.appendChild(el("div",null,"Готово — БФТ опубликован в Confluence."));
    body.appendChild(ok); label("✓ Отгрузить в прод");
    var again=el("button","cs-cf-alt","Отправить ещё раз или в другое место"); again.type="button"; again.addEventListener("click", function(){ load(); }); foot.appendChild(again);
  } else if(p.status==="failed" || p.status==="unknown"){
    var err=el("div","cs-cf-err", p.error||"Отправка не удалась."); err.id="csCfErr"; body.appendChild(err);
    if(r.duplicate){
      // Отправка споткнулась о страницу, созданную не порталом: прикрепить её к заявке ссылкой.
      var att=el("button","cs-cf-main","Прикрепить к заявке"); att.type="button"; att.id="csCfAttach";
      att.addEventListener("click", function(){
        att.disabled=true;
        cfFetch("customer-form.confluenceAttach", {method:"POST", credentials:"same-origin", headers:{"content-type":"application/json", accept:"application/json"}, body:JSON.stringify({session:decodeURIComponent(S)})})
          .then(function(){
            body.textContent=""; foot.textContent=""; readBinding();
            var ok=el("div","cs-cf-ok"); ok.id="csCfDone"; ok.appendChild(el("div",null,"Готово — страница прикреплена к заявке, ссылка сохранена."));
            var a=el("a",null,r.duplicate.url); a.href=r.duplicate.url; a.target="_blank"; a.rel="noopener"; ok.appendChild(a);
            body.appendChild(ok); label("✓ Отгрузить в прод");
            var again=el("button","cs-cf-alt","Отправить ещё раз или в другое место"); again.type="button"; again.addEventListener("click", function(){ load(); }); foot.appendChild(again);
          })
          .catch(function(e){ att.disabled=false; err.textContent=e.message; });
      });
      foot.appendChild(att);
    }
    var retry=el("button", r.duplicate?"cs-cf-alt":"cs-cf-main","Повторить"); retry.type="button"; retry.id="csCfRetry";
    // «unknown» — портал не достучался до Temporal: отправка, возможно, идёт — повтор только следит.
    retry.addEventListener("click", function(){ if(p.status==="unknown") watch(); else { chosen=r.parent||p.parent||chosen; attempt=null; send(); } }); foot.appendChild(retry);
    var other=el("button","cs-cf-alt","Выбрать другую страницу"); other.type="button"; other.addEventListener("click", function(){ load(); }); foot.appendChild(other);
  } else {
    foot.appendChild(el("p","cs-cf-note","Можно закрыть панель или перезагрузить страницу — отправка продолжится, ход сохранится."));
  }
}
function stopPoll(){ if(poll){ clearInterval(poll); poll=null; } }
function lost(e){
  // Опрос хода сорвался: сама отправка идёт в Temporal и от окна не зависит — повтор только следит дальше.
  stopPoll(); var old=document.getElementById("csCfLost"); if(old) old.remove();
  var err=el("div","cs-cf-err",e.message); err.id="csCfErr"; body.appendChild(err); foot.textContent="";
  var retry=el("button","cs-cf-main","Повторить"); retry.type="button"; retry.id="csCfRetry"; retry.addEventListener("click", function(){ err.remove(); watch(); }); foot.appendChild(retry);
  if(!e.transient){ var re=el("button","cs-cf-alt","Обновить страницу"); re.type="button"; re.addEventListener("click", function(){ location.reload(); }); foot.appendChild(re); }
  foot.appendChild(el("p","cs-cf-note","Отправка на сервере от этого не прерывается — повтор не опубликует второй раз."));
}
function watch(){ stopPoll(); var fails=0; var tick=function(){ get("customer-form.confluenceProgress?session="+S).then(function(r){ fails=0; last=r; renderProgress(r); var st=r.progress&&r.progress.status; if(st==="done"||st==="failed"||st==="unknown") stopPoll(); }).catch(function(e){
    if(!poll) return; fails++;
    if(e.transient && fails<${POLL_LOST_LIMIT}){ var n=document.getElementById("csCfLost"); if(!n){ n=el("p","cs-cf-note"); n.id="csCfLost"; body.appendChild(n); } n.textContent="⚠ "+e.message+" Продолжаю следить за отправкой…"; return; }
    lost(e); }); }; poll=setInterval(tick, 2000); tick(); }
function load(){
  stopPoll(); body.textContent=""; foot.textContent=""; body.appendChild(el("p","cs-cf-note","Подбираю, куда лучше положить БФТ…"));
  getInfo().then(function(){ return get("customer-form.confluenceParents?session="+S); }).then(function(d){ if(mode!=="cf")return; data=d;
    if(!d.configured){ gate("Confluence не настроен — отправлять документ нельзя", ["адрес Confluence и ключ записи — «Настройки → Интеграции → Запись в Confluence»"], "integrations"); return; }
    if(!chosen && d.current) chosen=d.current; renderPick(); })
    .catch(function(e){ body.textContent=""; body.appendChild(el("p","cs-cf-err",e.message)); });
}
function send(){
  if(!chosen&&!bindValue()) return; var b=document.getElementById("csCfSend")||document.getElementById("csCfRetry"); if(b) b.disabled=true;
  // Ключ попытки: ответ на POST потерялся (502, обрыв), а workflow уже начат — повтор с тем же ключом
  // сервер узнаёт и не запускает вторую публикацию. Новый ключ — только на новое нажатие «Отправить».
  attempt=attempt||(Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,10));
  var old=document.getElementById("csCfErr"); if(old) old.remove();
  cfFetch("customer-form.confluencePublish", {method:"POST", credentials:"same-origin", headers:{"content-type":"application/json", accept:"application/json"}, body:JSON.stringify({session:decodeURIComponent(S), parent:chosen, boundUrl:bindValue(), attempt:attempt})})
    .then(function(){ attempt=null; label("◌ Отгрузка…"); watch(); })
    .catch(function(e){
      if(b) b.disabled=false; var err=el("div","cs-cf-err",e.message); err.id="csCfErr"; body.insertBefore(err, body.firstChild);
      if(e.status===0||e.transient){ var go=document.getElementById("csCfSend"); if(go) go.textContent="Повторить"; } else attempt=null;
    });
}
function start(){ if(last && last.progress && last.progress.status==="running") watch(); else load(); }

// ── JIRA: проект → «Соединить» → эпик, связь с Confluence, история, закрытие (JiraShip) ──
var jpoll=null;
function stopJPoll(){ if(jpoll){ clearInterval(jpoll); jpoll=null; } }
function linkList(links){
  var box=el("div","cs-cf-links");
  (links||[]).filter(function(l){return l.label!=="Эпик";}).forEach(function(l, i){ if(i) box.appendChild(document.createTextNode(" · ")); box.appendChild(document.createTextNode(l.label+" "));
    if(l.url){ var a=el("a",null,l.key); a.href=l.url; a.target="_blank"; a.rel="noopener"; box.appendChild(a); } else box.appendChild(el("b",null,l.key)); });
  return box;
}
function renderJira(j){
  info=j; body.textContent=""; foot.textContent="";
  if(j.shipped){ var ok=el("div","cs-cf-ok"); ok.id="csJiraShipped"; ok.appendChild(el("div",null,"Уже отгружено в JIRA"+(j.shipped.project?(" — "+(j.shipped.project.name&&j.shipped.project.name!==j.shipped.project.key?j.shipped.project.name+", ":"")+"проект "+j.shipped.project.key):"")+":")); ok.appendChild(linkList(j.shipped.links)); body.appendChild(ok); }
  if(j.missing && j.missing.length){
    var conn=!j.connected||!j.projects.length;
    gate(conn?"JIRA не настроена — заводить эпик нельзя":"Пока нельзя завести эпик", j.missing.map(function(m){ return "нет: "+m; }), conn?"jira":"jira");
    if(!conn){ var tab=el("button","cs-cf-alt","Перейти в раздел «Confluence»"); tab.type="button"; tab.addEventListener("click", function(){ show("cf"); }); foot.textContent=""; foot.appendChild(tab); }
    return;
  }
  if(j.confluence){ var c=el("p","cs-cf-note"); c.appendChild(document.createTextNode("Документ: ")); var a=el("a",null,j.confluence.title); a.href=j.confluence.url; a.target="_blank"; a.rel="noopener"; c.appendChild(a); body.appendChild(c); }
  body.appendChild(el("div","cs-cf-group","Для какой команды завести эпик?"));
  if(!project && j.project) project=j.project.id||j.project.key;
  var list=el("ul","cs-cf-list"); list.id="csJiraProjects";
  j.projects.forEach(function(p){ var li=el("li","cs-cf-item"); li.tabIndex=0; li.setAttribute("role","option"); var pid=p.id||p.key; li.dataset.project=pid; li.appendChild(el("b",null,p.name||p.key)); if(p.name && p.name!==p.key) li.appendChild(el("small",null,"проект "+p.key));
    if(project===pid) li.classList.add("sel");
    function pick(){ project=pid; list.querySelectorAll(".cs-cf-item").forEach(function(x){ x.classList.toggle("sel", x===li); }); go.disabled=false; drawPlan(); }
    li.addEventListener("click", pick); li.addEventListener("keydown", function(e){ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); pick(); } }); list.appendChild(li); });
  body.appendChild(list);
  body.appendChild(el("div","cs-cf-group","Что будет сделано"));
  var plan=el("ol","cs-cf-plan"); plan.id="csJiraPlan"; body.appendChild(plan);
  function drawPlan(){ plan.textContent=""; (j.steps||[]).forEach(function(t){ plan.appendChild(el("li",null,t.replace(/\\{\\{\\s*project\\s*\\}\\}/g, project||"…").replace(/\\{\\{[^}]+\\}\\}/g, "…"))); }); }
  drawPlan();
  var go=el("button","cs-cf-main", j.shipped?"Соединить ещё раз":"Соединить"); go.type="button"; go.id="csJiraGo"; go.disabled=!project;
  go.addEventListener("click", connect); foot.appendChild(go);
}
var JICON={pending:"○", running:"◌", done:"✓", failed:"✕"};
function renderJiraProgress(j){
  info=j; body.textContent=""; foot.textContent="";
  var p=j.progress||{status:"running"};
  var pr=p.project||j.project||{}; body.appendChild(el("p","cs-cf-note", (pr.name&&pr.name!==pr.key?pr.name+" · ":"")+"проект "+(pr.key||"")));
  var steps=p.steps||[{key:"start",label:"Заведение запущено — ждём исполнителя",status:"running"}];
  var ul=el("ol","cs-cf-steps"); ul.id="csJiraSteps";
  steps.forEach(function(s){ var li=el("li","cs-cf-step "+s.status); li.dataset.step=s.key; li.appendChild(el("i",null,JICON[s.status]||"○")); var t=el("div"); t.appendChild(el("span",null,s.label)); if(s.detail) t.appendChild(el("small",null,s.detail)); li.appendChild(t); ul.appendChild(li); });
  body.appendChild(ul);
  (p.warnings||[]).forEach(function(w){ body.appendChild(el("p","cs-cf-note","⚠ "+w)); });
  if(p.status==="done"){readBinding();
    var ok=el("div","cs-cf-ok"); ok.id="csJiraDone"; ok.appendChild(el("div",null,"Готово — эпик заведён, связан с документом Confluence, история закрыта."));
    ok.appendChild(linkList(p.links)); body.appendChild(ok); label("✓ Отгрузить в прод");
    var again=el("button","cs-cf-alt","Завести в другой проект"); again.type="button"; again.addEventListener("click", function(){ project=null; jira(true); }); foot.appendChild(again);
  } else if(p.status==="failed" || p.status==="unknown"){
    var err=el("div","cs-cf-err", p.error||"Заведение не удалось."); err.id="csJiraErr"; body.appendChild(err);
    if(p.links && p.links.length){
      body.appendChild(el("p","cs-cf-note","Уже создано:")); body.appendChild(linkList(p.links));
      // Заведение упало, а эпик (и часть шагов) уже созданы — зафиксировать как отгрузку.
      var jatt=el("button","cs-cf-main","Прикрепить к заявке"); jatt.type="button"; jatt.id="csJiraAttach";
      jatt.addEventListener("click", function(){
        jatt.disabled=true;
        cfFetch("customer-form.jiraShipAttach", {method:"POST", credentials:"same-origin", headers:{"content-type":"application/json", accept:"application/json"}, body:JSON.stringify({session:decodeURIComponent(S)})})
          .then(function(){ label("✓ Отгрузить в прод"); jira(); })
          .catch(function(e){ jatt.disabled=false; err.textContent=e.message; });
      });
      foot.appendChild(jatt);
    }
    var retry=el("button", p.links&&p.links.length?"cs-cf-alt":"cs-cf-main","Повторить"); retry.type="button"; retry.id="csJiraRetry"; retry.addEventListener("click", function(){ project=pr.id||pr.key; connect(); }); foot.appendChild(retry);
    var other=el("button","cs-cf-alt","Выбрать другой проект"); other.type="button"; other.addEventListener("click", function(){ jira(true); }); foot.appendChild(other);
  } else foot.appendChild(el("p","cs-cf-note","Можно закрыть панель или перезагрузить страницу — заведение продолжится, ход сохранится."));
}
function jwatch(){ stopJPoll(); var tick=function(){ get("customer-form.jiraShip?session="+S).then(function(j){ jlast=j; if(mode!=="jira") return; renderJiraProgress(j); var st=j.progress&&j.progress.status; if(st==="done"||st==="failed"||st==="unknown") stopJPoll(); }).catch(function(e){ body.appendChild(el("p","cs-cf-err",e.message)); stopJPoll(); }); }; tick(); jpoll=setInterval(tick, 2000); }
function jira(pick){
  stopJPoll(); body.textContent=""; foot.textContent=""; body.appendChild(el("p","cs-cf-note","Проверяю настройки JIRA…"));
  get("customer-form.jiraShip?session="+S).then(function(j){ if(mode!=="jira")return; jlast=j; var st=j.progress&&j.progress.status;
    if(!pick && st==="running") jwatch(); else if(!pick && (st==="failed"||st==="unknown") && !j.shipped) renderJiraProgress(j); else renderJira(j); })
    .catch(function(e){ body.textContent=""; body.appendChild(el("p","cs-cf-err",e.message)); });
}
function connect(){
  if(!project) return; var b=document.getElementById("csJiraGo")||document.getElementById("csJiraRetry"); if(b) b.disabled=true;
  cfFetch("customer-form.jiraShip", {method:"POST", credentials:"same-origin", headers:{"content-type":"application/json", accept:"application/json"}, body:JSON.stringify({session:decodeURIComponent(S), project:project})})
    .then(function(){ label("◌ Отгрузка…"); jwatch(); })
    .catch(function(e){ if(b) b.disabled=false; var err=el("div","cs-cf-err",e.message); err.id="csJiraErr"; body.insertBefore(err, body.firstChild); });
}
// Отправка или заведение идёт (или только что прошло) — панель открыта сразу: после перезагрузки ход виден.
// «#confluence» в адресе — кнопка «Опубликовать в Confluence» во вкладке «Информация»: окно открыто
// сразу, раздел «Confluence» (тот же выбор родителя, тот же ход и та же отправка, что по кнопке здесь).
var want=location.hash==="#confluence";
get("customer-form.confluenceProgress?session="+S).then(function(r){ last=r; var st=r.progress&&r.progress.status;
  if(st==="running"){ open(); label("◌ Отгрузка…"); show("cf"); } else { if(r.published) label("✓ Отгрузить в прод"); if(want){ open(); show("cf"); } } })
  .catch(function(){ if(want){ open(); show("cf"); } });
get("customer-form.jiraShip?session="+S).then(function(j){ jlast=j; info=j; var st=j.progress&&j.progress.status;
  if(st==="running"){ open(); label("◌ Отгрузка…"); show("jira"); } }).catch(function(){});
})();</script>`
}

/** Страница полного БФТ + вкладка/кнопка «Отгрузить в прод» и панель (Confluence, JIRA). */
export function withConfluence(page: string, sessionId: string): string {
  let out = page
  const rail = out.indexOf('<nav class="cs-rail"')
  const railEnd = rail < 0 ? -1 : out.indexOf('</nav>', rail)
  if (railEnd > 0) {
    const tab = '<button type="button" class="cs-rail-tab cf" data-cs-cf title="Опубликовать БФТ в Confluence и завести эпик в JIRA">⇪ Отгрузить в прод</button>'
    out = out.slice(0, railEnd) + tab + out.slice(railEnd)
  } else {
    // Без рейки (нет формы вопросов) — кнопкой под «Скачать».
    const dl = out.indexOf('id="customer-download-deep"')
    const end = dl < 0 ? -1 : out.indexOf('</div>', dl)
    const btn = '<button type="button" class="cs-cf-btn" data-cs-cf>⇪ Отгрузить в прод</button>'
    if (end > 0) out = out.slice(0, end + 6) + btn + out.slice(end + 6)
    else {
      const h1 = out.indexOf('</h1>')
      out = h1 < 0 ? btn + out : out.slice(0, h1 + 5) + btn + out.slice(h1 + 5)
    }
  }
  const html = STYLE + drawer(sessionId)
  const at = out.lastIndexOf('</body>')
  return at < 0 ? out + html : out.slice(0, at) + html + out.slice(at)
}
