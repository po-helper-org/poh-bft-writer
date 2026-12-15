import { createHash } from 'node:crypto'
import { FAVICON_TAG } from './links.js'

export function assistantPage(account: string): string {
  const storageKey = 'bft-assistant-' + createHash('sha256').update(account).digest('hex').slice(0, 20)
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${FAVICON_TAG}
<title>Помощник по БФТ</title><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#202326;--muted:#5c646b;--line:#d8dcdf;--soft:#f4f6f7;--accent:#235747}
@media(prefers-color-scheme:dark){:root{--bg:#181b1d;--fg:#eef0ee;--muted:#adb7bb;--line:#42494d;--soft:#252a2d;--accent:#a3d4bc}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
main{margin:auto;max-width:850px;padding:20px;min-height:100dvh;display:flex;flex-direction:column}
nav{display:flex;gap:16px;align-items:center;flex-wrap:wrap;font-size:14px}nav a:first-child{margin-right:auto}
a{color:var(--accent)}h1{font-size:clamp(24px,4vw,36px);margin:36px 0 12px}button,textarea{font:inherit}
#chat{flex:1;overflow-wrap:anywhere}article{white-space:pre-wrap;margin:12px 0;padding:12px 16px;border-left:3px solid var(--line)}
article.user{background:var(--soft);border:0;border-radius:10px;margin-left:10%}article b{color:var(--muted);font-size:13px;display:block}
form{position:sticky;bottom:0;background:var(--bg);padding:14px 0;border-top:1px solid var(--line);display:flex;align-items:end;gap:8px}
textarea{width:100%;resize:vertical;background:var(--soft);color:inherit;border:1px solid var(--line);border-radius:8px;padding:10px}
button{cursor:pointer;border:1px solid var(--line);color:inherit;background:var(--bg);border-radius:8px;padding:7px 12px}
button.primary{background:var(--fg);color:var(--bg)}button:disabled{opacity:.55;cursor:wait}#examples{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 24px}#status{font-size:14px;color:var(--muted)}#actions button{margin:4px}
@media(max-width:520px){main{padding:14px}form{flex-wrap:wrap}form button{margin-left:auto}}
</style></head><body><main><nav><a href="../">← Портал</a><a target="_blank" rel="noopener" href="../?settings=integrations">Jira и Confluence</a><a target="_blank" rel="noopener" href="../?settings=initiatives">Источники Google Sheets</a></nav>
<h1>Помощник по БФТ</h1><div id="examples"><button>Какие инициативы ждут классификации?</button><button>Запусти классификацию</button><button>Найди похожие заявки</button></div>
<button type="button" hidden id="reset" style="align-self:flex-end">Новый диалог</button>
<section id="chat" aria-label="Диалог" aria-live="polite"></section><div id="actions"></div><div id="status" role="status"></div>
<form><textarea id="message" maxlength="8000" rows="2" required aria-label="Сообщение помощнику" placeholder="Спросите о требованиях или укажите номер заявки"></textarea><button class="primary">Отправить</button></form></main>
<script>const storageKey = ${JSON.stringify(storageKey)};
${SCRIPT}</script></body></html>`
}

const SCRIPT = String.raw`
const el = id => document.getElementById(id);
const form = document.querySelector('form'), input = el('message'), messages = [];
let busy = false, polling = false;
function append(role, text, save = true) {
  messages.push({ role, text });
  el('reset').hidden = false;
  if (save) try { sessionStorage.setItem(storageKey, JSON.stringify(messages.slice(-60))); } catch {}
  const article = document.createElement('article'), label = document.createElement('b');
  article.className = role; label.textContent = role === 'user' ? 'Вы' : 'Помощник';
  article.append(label);
  // Only actual HTTP(S) links become elements. Model and source text stays text.
  for (const piece of text.split(/(https?:\/\/[^\s<>"()\]]+)/g)) {
    if (/^https?:\/\//.test(piece)) {
      const url = piece.replace(/[.,;!?]+$/, ''), link = document.createElement('a');
      link.href = url; link.textContent = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      article.append(link, piece.slice(url.length));
    } else article.append(piece);
  }
  el('chat').append(article); article.scrollIntoView({block:'nearest'});
}
async function progress() {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const res = await fetch('?progress=1', {cache:'no-store'});
      const state = await res.json();
      if (!res.ok) throw Error(state.error || 'Не удалось получить ход классификации');
      if (!state.running) {
        const run = state.lastRun;
        append('assistant', run ? 'Классификация завершена. Прочитано строк: '+run.fetched+'. Классифицировано инициатив: '+run.classified+'. Осталось на разбор: '+state.pending+'.'+(run.errors.length ? '\n'+run.errors.join('\n') : '') : 'Активного разбора нет.');
        const link = document.createElement('a');
        link.href = '../#bft/classify'; link.textContent = 'Открыть результаты на доске';
        link.target = '_blank'; link.rel = 'noopener';
        el('chat').lastElementChild.append(document.createElement('br'),link);
        return;
      }
      el('status').textContent = state.phase || 'Идёт классификация…';
      await new Promise(resolve => setTimeout(resolve, 2500));
    }
  } catch(e) { append('assistant', e.message); }
  finally { el('reset').disabled = busy; polling = false; if (!busy) el('status').textContent = ''; }
}
async function send(body) {
  if (busy) return;
  el('reset').disabled = true; busy = true; input.disabled = true; form.querySelector('button').disabled = true;
  el('actions').replaceChildren(); el('examples').hidden = true; el('examples').style.display = 'none';
  el('status').textContent = 'Обрабатываю запрос…';
  try {
    const res = await fetch(location.pathname, {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const data = await res.json();
    if (!res.ok) throw Error(data.error || 'Не удалось выполнить запрос');
    append('assistant', data.text);
    if (data.action) {
      const confirm = document.createElement('button'), cancel = document.createElement('button');
      confirm.textContent = 'Подтвердить'; confirm.className = 'primary';
      confirm.onclick = () => { append('user','Подтверждаю'); void send({action:data.action}); };
      cancel.textContent = 'Отмена';
      cancel.onclick = () => { el('actions').replaceChildren(); append('user','Отменяю действие'); };
      el('actions').append(confirm,cancel);
    }
    if (data.classification) void progress();
  } catch(e) { append('assistant', e.message); }
  finally { el('reset').disabled = polling; busy = false; input.disabled = false; form.querySelector('button').disabled = false; if (!polling) el('status').textContent = ''; input.focus(); }
}
form.onsubmit = event => {
  event.preventDefault();
  const message = input.value.trim();
  if (!message || busy) return;
  const history = messages.slice(-16);
  append('user',message); input.value = ''; void send({message,history});
};
input.onkeydown = event => { if(event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); } };
try {
  const saved = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
  for (const m of saved) if (m && ['assistant','user'].includes(m.role) && typeof m.text === 'string') append(m.role,m.text,false);
  if (messages.length) el('examples').style.display = 'none';
} catch {}
el('reset').onclick = () => {
  if (busy || polling) return;
  try { sessionStorage.removeItem(storageKey); } catch {}
  messages.length = 0; el('chat').replaceChildren(); el('actions').replaceChildren(); el('reset').hidden = true;
  el('examples').hidden = false; el('examples').style.display = ''; input.focus();
};
for (const button of el('examples').querySelectorAll('button')) button.onclick = () => { input.value = button.textContent; form.requestSubmit(); };
`
