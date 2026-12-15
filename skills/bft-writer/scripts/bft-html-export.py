#!/usr/bin/env python3
"""Генерирует read-only HTML-версию БФТ-документа рядом с исходным .md.

Использование:
    python3 bft-html-export.py <путь-к-epic.md> [-o output.html]

Без стороннего рендера PlantUML: диаграмма из ```plantuml блока раздела
"План демонстрации" конвертируется в Mermaid sequenceDiagram (ограниченный
диалект PlantUML, который предписывают bft_standards.md/hard_gates.md —
actor-level, только ->/-->/alt/else/end/note right of, без message-схем).

Страница — статичный документ (ч/б, без промо-палитры): нумерованные ID
требований (БТ-1/ПТ-1/ИТ-1/ФТ-N/НФТ-N) становятся якорями и авто-ссылками
на первое упоминание; голый ключ трекера («PROJ-123») и pageId вики
(«confluence:1000000002») становятся ссылками в корпоративные системы.
Слева — рейка из двух выезжающих панелей: оглавление
по реальным <h2>/<h3> и быстрый обход всех [УТОЧНИТЬ]. Клик по точке или по
выделению текста открывает форму комментария; прокомментированная точка
становится зелёной и показывает оставленный текст по наведению. Все
комментарии собираются в промт для ИИ в правой верхней панели.
"""
import argparse
import hashlib
import html as htmlmod
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import bft_matrix  # noqa: E402 — разбор матрицы исполнения, общий со страницей Confluence

ID_PREFIX_SLUG = {
    "бт": "bt",
    "пт": "pt",
    "ит": "it",
    "фт": "ft",
    "нфт": "nft",
    "ex": "ex",   # строка матрицы исполнения (EX-01)
}
ID_RE = re.compile(r"\b(БТ|ПТ|ИТ|НФТ|ФТ|EX)-(\d+)\b")


def slug_for(id_text: str) -> str:
    m = ID_RE.fullmatch(id_text.strip())
    if not m:
        return None
    prefix, num = m.group(1).lower(), m.group(2)
    return f"{ID_PREFIX_SLUG[prefix]}-{num}"


# ---------- frontmatter ----------

def parse_frontmatter(text: str):
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end == -1:
        return {}, text
    fm_raw = text[3:end].strip("\n")
    rest = text[end + 4:].lstrip("\n")
    meta = {}
    for line in fm_raw.splitlines():
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        meta[k.strip()] = v.strip().strip('"')
    return meta, rest


# ---------- inline markdown ----------

# Базовые адреса корпоративных систем — те же, что в bft_standards.md,
# bft-lint.py (гейт LN001/LN002) и bft-deliver-check.py.
JIRA_BROWSE = os.environ.get("BFT_JIRA_BROWSE_URL", "https://jira.example.com/browse/")
WIKI_PAGE = os.environ.get(
    "BFT_WIKI_PAGE_URL", "https://confluence.example.com/pages/viewpage.action?pageId="
)

# Ключ трекера: 2–10 заглавных латинских символов, дефис, номер. ID требований
# БФТ кириллические (БТ-1, ПТ-1), поэтому не пересекаются.
TRACKER_KEY_RE = re.compile(r"\b([A-Z][A-Z0-9]{1,9})-\d+\b")

# Стандарты и кодировки той же формы, что ключ трекера. Держится в паре со
# списком в bft-lint.py: там правило, здесь его отображение на странице.
NOT_TRACKER_PREFIX = frozenset({
    "UTF", "ISO", "RFC", "SHA", "MD", "HTTP", "HTTPS", "TLS", "SSL", "AES", "RSA",
    "IPV", "UTC", "GMT", "MSK", "ISBN", "ANSI", "IEEE", "PCI", "DSS", "GOST", "EN",
    "CP", "WIN", "KOI", "BASE", "SLA", "SLO", "API", "CSV", "JSON", "XML", "HTML",
    "CSS", "SQL", "PDF", "PNG", "JPEG", "GIF", "SVG",
    "INI",  # номер инициативы портала (например INI-177)
})

# «confluence:1000000002», «Confluence 1000000002», «pageId 1000000002» — одной
# альтернативой, а не двумя проходами: второй проход поймал бы «pageId=» внутри
# ссылки, которую только что поставил первый, и вложил ссылку в ссылку.
WIKI_REF_RE = re.compile(r"\b(?:confluence\s*[:#]?\s*|pageid\s*[:=]?\s*)(\d{4,})\b", re.IGNORECASE)

# Куда линковщик не заходит: уже готовая ссылка, код-литерал и пометка
# `[УТОЧНИТЬ …]` — за последней объекта ещё нет, ссылка была бы выдуманной (ЗМ-009).
KEEP_AS_IS_RE = re.compile(
    r'(<a\b[^>]*>.*?</a>|<mark class="unc">.*?</mark>|<code>.*?</code>)', re.S)


# Дополняется в main() под вид документа: в матрице исполнения EX-NN — её строки.
EXTRA_NOT_TRACKER: set[str] = set()


def linkify_external(esc: str) -> str:
    """Голый ключ трекера и pageId вики → кликабельная ссылка (ЗМ-041).

    Гейт `LN001`/`LN002` не даёт голым упоминаниям попасть в новый документ, но
    страницу ревью собирают и по уже написанным — там они есть. Читателю нужен
    переход, а не сверка ключа глазами, поэтому страница линкует их сама.
    """
    parts = KEEP_AS_IS_RE.split(esc)
    for i in range(0, len(parts), 2):          # нечётные — защищённые куски
        chunk = parts[i]
        chunk = WIKI_REF_RE.sub(
            lambda m: f'<a href="{WIKI_PAGE}{m.group(1)}" class="ext-link" '
                      f'target="_blank" rel="noopener">{m.group(0)}</a>', chunk)

        def tracker(m):
            if m.group(1) in NOT_TRACKER_PREFIX or m.group(1) in EXTRA_NOT_TRACKER:
                return m.group(0)
            return (f'<a href="{JIRA_BROWSE}{m.group(0)}" class="ext-link" '
                    f'target="_blank" rel="noopener">{m.group(0)}</a>')

        parts[i] = TRACKER_KEY_RE.sub(tracker, chunk)
    return "".join(parts)


def inline(text: str, skip_id_links=False, id_map=None) -> str:
    # quote=True (default): a literal `"` in source text must become `&quot;`
    # before the link regex below builds an href="..." attribute out of it —
    # otherwise a `"` in a URL or link text breaks out of the attribute and
    # lets arbitrary markup/attributes be injected into the exported page.
    esc = htmlmod.escape(text)

    # `[УТОЧНИТЬ ...]` (with or without surrounding backticks) -> <mark>, single pass
    esc = re.sub(r"`?(\[УТОЧНИТЬ[^\]]*\])`?", r'<mark class="unc">\1</mark>', esc)

    # links [text](url)
    esc = re.sub(r"\[([^\]]+)\]\((https?://[^\s)]+)\)", r'<a href="\2">\1</a>', esc)
    # bold **text**
    esc = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", esc)
    # remaining inline code `x`
    esc = re.sub(r"`([^`]+)`", r"<code>\1</code>", esc)
    # Голые ключи JIRA и pageId вики — после ссылок и кода: те защищают себя сами.
    esc = linkify_external(esc)

    if not skip_id_links and id_map:
        def repl(m):
            full = m.group(0)
            target = id_map.get(full)
            if not target:
                return full
            href = target if ".html#" in target else f"#{target}"
            return f'<a href="{href}" class="anchor-link">{full}</a>'
        esc = ID_RE.sub(repl, esc)

    return esc


# ---------- block parsing ----------

class Table:
    def __init__(self, header, rows):
        self.header = header
        self.rows = rows


def parse_blocks(body: str):
    lines = body.splitlines()
    blocks = []
    i = 0
    while i < len(lines):
        line = lines[i]
        if not line.strip():
            i += 1
            continue
        if line.startswith("```"):
            lang = line[3:].strip()
            j = i + 1
            code_lines = []
            while j < len(lines) and not lines[j].startswith("```"):
                code_lines.append(lines[j])
                j += 1
            blocks.append(("code", lang, "\n".join(code_lines)))
            i = j + 1
            continue
        if line.strip().startswith("<!--"):
            # HTML-комментарий. В markdown он читателю невидим — невидим и здесь.
            # Иначе служебные леса (строка-граница BFT-HEAD-END, комментарии
            # шаблона) вылезают на страницу ревью абзацем escape-текста.
            # Комментарий внутри ``` сюда не доходит: fenced-блок съеден выше.
            j = i
            while j < len(lines) and "-->" not in lines[j]:
                j += 1
            i = j + 1
            continue
        stripped_tag = line.strip()
        # <details>/<summary> — часть скелета открытого поля (open_field.md).
        # Без этой ветки теги уезжали на страницу видимым текстом
        # «&lt;details&gt; &lt;summary&gt;…», а блок не сворачивался вовсе.
        # Пропускаются только эти три формы: остальной HTML по-прежнему
        # экранируется, чтобы разметка из документа не ломала страницу.
        if stripped_tag in ("<details>", "</details>"):
            blocks.append(("raw", None, stripped_tag))
            i += 1
            continue
        if stripped_tag.startswith("<summary>") and stripped_tag.endswith("</summary>"):
            blocks.append(("summary", None, stripped_tag[len("<summary>"):-len("</summary>")]))
            i += 1
            continue
        if line.startswith("#"):
            level = len(line) - len(line.lstrip("#"))
            text = line[level:].strip()
            blocks.append(("heading", level, text))
            i += 1
            continue
        # Заголовок-подчёркивание (setext): корпоративный канон размечает свои разделы
        # именно так — «Функциональные требования*», а под ним строка «====».
        # Без этой ветки раздел канона уезжал на страницу абзацем вместе с
        # подчёркиванием («План демонстрации ====…»), не попадал в оглавление
        # и не опознавался как секция при подписи комментария — замечание к
        # требованию подписывалось «Шапка».
        # Уровень 2, а не 1: H1 занят заголовком документа и рендерится отдельно.
        # Вариант с «----» намеренно не поддержан — он неотличим от
        # горизонтальной черты и от разделителя строк таблицы.
        underline = lines[i + 1].strip() if i + 1 < len(lines) else ""
        if (not line.startswith(("|", ">")) and underline
                and set(underline) == {"="} and len(underline) >= 3):
            blocks.append(("heading", 2, line.strip()))
            i += 2
            continue
        if line.startswith(">"):
            blocks.append(("quote", None, line.lstrip(">").strip()))
            i += 1
            continue
        if line.strip().startswith("|"):
            j = i
            table_lines = []
            while j < len(lines) and lines[j].strip().startswith("|"):
                table_lines.append(lines[j])
                j += 1
            if len(table_lines) >= 2:
                header = [c.strip() for c in table_lines[0].strip().strip("|").split("|")]
                rows = []
                for row_line in table_lines[2:]:
                    rows.append([c.strip() for c in row_line.strip().strip("|").split("|")])
                blocks.append(("table", header, rows))
            i = j
            continue
        if re.match(r"^\d+\.\s", line.strip()) or line.strip().startswith(("* ", "- ")):
            j = i
            item_lines = []
            ordered = re.match(r"^\d+\.\s", line.strip()) is not None
            # only continue matching the same list type the block started with —
            # an adjacent numbered/bulleted line with no blank line between them
            # starts a new block, it doesn't silently join this one under the
            # first line's type.
            while j < len(lines) and (
                re.match(r"^\d+\.\s", lines[j].strip()) if ordered
                else lines[j].strip().startswith(("* ", "- "))
            ):
                item_lines.append(re.sub(r"^(\d+\.\s|\*\s|-\s)", "", lines[j].strip()))
                j += 1
            blocks.append(("list", ordered, item_lines))
            i = j
            continue
        # paragraph: gather until blank line
        j = i
        para_lines = []
        while j < len(lines) and lines[j].strip():
            para_lines.append(lines[j].strip())
            j += 1
        blocks.append(("para", None, " ".join(para_lines)))
        i = j
    return blocks


# ---------- PlantUML -> Mermaid ----------

# ---------- Wireloom (StepByStep-раскадровка UI, HowToDemo) ----------
# Рендер — сосед-навык `bft-wireframing`: опциональный, ставится и вызывается
# отдельно, bft-writer его не тянет как зависимость и не проверяет наличие
# заранее. Есть по соседству — рендерит; нет — блок остаётся честным
# `[УТОЧНИТЬ]`, документ всё равно собирается (тот же принцип деградации,
# что у run_lint выше).

WIRELOOM_UNC = '<p><mark class="unc">[УТОЧНИТЬ: {}]</mark></p>'


def render_wireloom_storyboard(code: str, device: str) -> str:
    """```wireloom-storyboard[:device]``` -> один составной SVG в рамке
    браузера или телефона. Сама раскадровка и рендер экранов — зона
    `../bft-wireframing/scripts/wireloom-render.py`; этот вызов — только
    диспетчеризация по соседнему навыку."""
    script = Path(__file__).resolve().parents[2] / "bft-wireframing" / "scripts" / "wireloom-render.py"
    if not script.exists():
        return WIRELOOM_UNC.format("навык bft-wireframing не установлен — раскадровка не отрендерена")
    try:
        res = subprocess.run(["python3", str(script), "--device", device],
                              input=code, capture_output=True, text=True, timeout=60)
    except Exception as e:
        return WIRELOOM_UNC.format(f"bft-wireframing не запустился — {e}")
    if res.returncode != 0:
        return WIRELOOM_UNC.format(res.stderr.strip()[:200] or "ошибка рендера Wireloom")
    return res.stdout


def plantuml_to_mermaid(src: str) -> str:
    lines = [l.rstrip() for l in src.splitlines()]
    out = ["sequenceDiagram"]
    in_note = False
    note_target = None
    note_buf = []

    def flush_note():
        nonlocal in_note, note_target, note_buf
        if in_note and note_target:
            text = " ".join(x.strip() for x in note_buf if x.strip())
            text = text.replace("[УТОЧНИТЬ", "УТОЧНИТЬ").replace("]", "")
            out.append(f"    Note right of {note_target}: {text}")
        in_note = False
        note_target = None
        note_buf = []

    for raw in lines:
        line = raw.strip()
        if not line or line in ("@startuml", "@enduml"):
            continue
        m = re.match(r'^(actor|participant)\s+"([^"]+)"\s+as\s+(\S+)$', line)
        if m:
            kind, label, alias = m.groups()
            out.append(f"    {kind} {alias} as {label}")
            continue
        m = re.match(r"^(actor|participant)\s+(\S+)$", line)
        if m:
            kind, alias = m.groups()
            out.append(f"    {kind} {alias}")
            continue
        if line.startswith("note right of"):
            note_target = line.split("of", 1)[1].strip()
            in_note = True
            note_buf = []
            continue
        if line == "end note":
            flush_note()
            continue
        if in_note:
            note_buf.append(line)
            continue
        m = re.match(r"^(\S+)\s*-->\s*(\S+)\s*:\s*(.+)$", line)
        if m:
            a, b, txt = m.groups()
            out.append(f"    {a}-->>{b}: {txt}")
            continue
        m = re.match(r"^(\S+)\s*->\s*(\S+)\s*:\s*(.+)$", line)
        if m:
            a, b, txt = m.groups()
            out.append(f"    {a}->>{b}: {txt}")
            continue
        m = re.match(r"^(alt|else)\s*(.*)$", line)
        if m:
            kw, rest = m.groups()
            out.append(f"    {kw} {rest}".rstrip())
            continue
        if line == "end":
            out.append("    end")
            continue
        # unrecognised line — keep visible as a comment, don't drop silently
        out.append(f"    %% {line}")
    return "\n".join(out)


# ---------- rendering ----------

# Колонка-источник в таблице требований и разделы-подвалы, где источникам и
# положено лежать: там сноска не нужна, они и так внизу.
SOURCE_COL_RE = re.compile(r"^\s*Источник", re.IGNORECASE)
FOOTER_SECTIONS = ("Якоря истины", "Источники")


MX_TEAM_COLS = bft_matrix.TEAM_COLS
mx_team = bft_matrix.team_of


def mx_status_chip(cell: str) -> str:
    """Статус строки матрицы → знак и класс. Страница ч/б: состояние читается формой знака
    и рамкой, возврат — единственный инвертированный, его видно сразу."""
    kind = bft_matrix.status_kind(cell)
    if not kind:
        return inline(cell)
    glyph, name = kind
    return f'<span class="st st-{name}">{glyph} {inline(cell)}</span>'


def render_table(header, rows, id_map, notes=None, src_idx=None):
    is_id_table = header and header[0].strip().lower() in ("идентификатор", "id")
    # Строки матрицы исполнения: фильтр по команде и знак статуса.
    is_mx = bool(header) and all(c in header for c in MX_TEAM_COLS + ("Статус",))
    team_idx = [header.index(c) for c in MX_TEAM_COLS] if is_mx else []
    status_idx = header.index("Статус") if is_mx else None
    thead = "<thead><tr>" + "".join(f"<th>{htmlmod.escape(h)}</th>" for h in header) + "</tr></thead>"
    body_rows = []
    seen_slugs = set()
    for row in rows:
        row = row + [""] * (len(header) - len(row))
        tr_id = ""
        cells = []
        for idx, cell in enumerate(row):
            if is_id_table and idx == 0:
                slug = slug_for(cell)
                # A duplicated requirement ID in the source table (data-quality
                # slip) must not produce two <tr id="..."> with the same id —
                # invalid HTML, and anchors/CSS :target would only ever resolve
                # to the first one. Only the first occurrence gets the id.
                if slug and slug not in seen_slugs:
                    tr_id = f' id="{slug}"'
                    seen_slugs.add(slug)
                cells.append(f'<td class="rid">{htmlmod.escape(cell)}</td>')
            elif idx == status_idx:
                cells.append(f'<td class="st-cell">{mx_status_chip(cell)}</td>')
            elif notes is not None and idx == src_idx and cell.strip():
                # Источник уезжает в подвал страницы, в теле остаётся сноска:
                # цитата длиной в абзац в каждой строке таблицы мешает читать
                # сами требования, а не помогает (ЗМ-045). Ссылка двусторонняя.
                n = len(notes) + 1
                notes.append((n, inline(cell, id_map=id_map)))
                plain = htmlmod.escape(re.sub(r"\s+", " ", cell).strip())
                cells.append(
                    f'<td class="src-cell"><a class="src-ref" id="src-ref-{n}" '
                    f'href="#src-note-{n}" title="{plain}">[{n}]</a></td>')
            else:
                cells.append(f"<td>{inline(cell, id_map=id_map)}</td>")
        if is_mx:
            teams = "|".join(sorted({mx_team(row[i]) for i in team_idx if row[i].strip()}))
            tr_id += f' data-teams="{htmlmod.escape(teams)}"'
        body_rows.append(f"<tr{tr_id}>" + "".join(cells) + "</tr>")
    cls = ' class="mx-rows"' if is_mx else ""
    return f'<div class="table-wrap"><table{cls}>{thead}<tbody>{"".join(body_rows)}</tbody></table></div>'


def collect_id_map(blocks):
    id_map = {}
    for kind, a, b in blocks:
        if kind == "table" and a and a[0].strip().lower() in ("идентификатор", "id"):
            for row in b:
                if row:
                    slug = slug_for(row[0])
                    if slug:
                        id_map[row[0].strip()] = slug
    return id_map


SRC_LEAD_RE = re.compile(r"^Источник[а-я]*\s*\(цитат[аы]\)\s*([А-Я]{2,3}-\d+)?\s*:\s*(.*)$", re.S)
SRC_ID_RE = re.compile(r"^\s*([А-Я]{2,3}-\d+(?:\s*,\s*[А-Я]{2,3}-\d+)*)\s*[—-]\s*(.+)$", re.S)
SRC_SPLIT_RE = re.compile(r";\s*(?=[А-Я]{2,3}-\d+(?:\s*,\s*[А-Я]{2,3}-\d+)*\s*[—-])")


def render_source_block(text, last_table_ids, id_map):
    """Render an 'Источник (цитата) ...' paragraph, attributing each quote to
    its requirement ID when the text names one (`ФТ-1 — PO: «...»; ФТ-2 — ...`),
    falling back to the single row of the preceding table when unambiguous,
    and never inventing an attribution otherwise."""
    m = SRC_LEAD_RE.match(text)
    lead_id, rest = (m.group(1), m.group(2)) if m else (None, text)

    segments = SRC_SPLIT_RE.split(rest)
    parsed = []
    any_matched = False
    for seg in segments:
        seg = seg.strip()
        mm = SRC_ID_RE.match(seg)
        if mm:
            any_matched = True
            ids = [x.strip() for x in mm.group(1).split(",")]
            parsed.append((ids, mm.group(2).strip()))
        else:
            parsed.append((None, seg))

    if any_matched:
        parts = []
        for ids, body in parsed:
            if ids:
                parts.append(f'<p class="src"><b>Источник для {", ".join(ids)}:</b> {inline(body, id_map=id_map)}</p>')
            else:
                parts.append(f'<p class="src">{inline(body, id_map=id_map)}</p>')
        return "\n".join(parts)

    if lead_id:
        return f'<p class="src"><b>Источник для {lead_id}:</b> {inline(rest, id_map=id_map)}</p>'

    if last_table_ids and len(last_table_ids) == 1:
        return f'<p class="src"><b>Источник для {last_table_ids[0]}:</b> {inline(rest, id_map=id_map)}</p>'

    return f'<p class="src">{inline(text, id_map=id_map)}</p>'


# Разделы, которые адресованы следующему прогону, а не читателю документа:
# открытое поле стадии fast и его пост-deep продолжение. На странице ревью они
# сворачиваются — PO раскрывает их, только если собирается продолжать работу.
FOLDABLE_SECTIONS = ("Продолжить / уточнить БФТ", "Полный БФТ — в проработке")


def fold_service_sections(body_html: str) -> str:
    """Сворачивает служебные разделы в <details>, оставляя заголовок видимым.

    H1-заголовок остаётся внутри <summary> вместе со своим id: по нему ведёт
    оглавление, и подмена его на голый текст оборвала бы навигацию.
    Вложенный <details> с промтом раскрывается сразу — иначе до промта пришлось
    бы кликать дважды.
    """
    for name in FOLDABLE_SECTIONS:
        m = re.search(r'<h2 id="sec-\d+">[^<]*' + re.escape(name) + r'[^<]*</h2>', body_html)
        if not m:
            continue
        nxt = body_html.find("<h2 ", m.end())
        end = nxt if nxt != -1 else len(body_html)
        inner = body_html[m.end():end].replace("<details>", "<details open>")
        body_html = (body_html[:m.start()]
                     + f'<details class="fold"><summary>{m.group(0)}</summary>{inner}</details>'
                     + body_html[end:])
    return body_html


def sources_section(notes):
    """Подвал страницы: полные источники со ссылкой обратно к своей строке."""
    if not notes:
        return ""
    items = "".join(
        f'<li id="src-note-{n}">{html_text} '
        f'<a class="src-back" href="#src-ref-{n}" title="Вернуться к требованию">↩</a></li>'
        for n, html_text in notes)
    return f'<h2 id="sec-sources">Источники</h2>\n<ol class="src-notes">{items}</ol>'


def insert_sources(body_html: str, section_html: str) -> str:
    """Подвал источников — перед служебным разделом, а не после него.

    Служебный раздел сворачивается и адресован следующему прогону; источники
    читает человек, и им место последними в самом документе.
    """
    if not section_html:
        return body_html
    for name in FOLDABLE_SECTIONS:
        m = re.search(r'<h2 id="sec-\d+">[^<]*' + re.escape(name), body_html)
        if m:
            return body_html[:m.start()] + section_html + "\n" + body_html[m.start():]
    return body_html + "\n" + section_html


TASK_RE = re.compile(r"^\[([ xX])\]\s+")


def list_item(text, id_map):
    """Пункт списка; «[ ] …» / «[x] …» (чеклист паузы матрицы) — галочкой, а не скобками."""
    m = TASK_RE.match(text)
    if not m:
        return f"<li>{inline(text, id_map=id_map)}</li>"
    done = m.group(1) != " "
    box = "☑" if done else "☐"
    cls = "task done" if done else "task"
    return f'<li class="{cls}"><span class="chk">{box}</span> {inline(text[m.end():], id_map=id_map)}</li>'


def render_body(blocks, id_map, notes=None):
    out = []
    last_table_ids = []
    section = ""
    for kind, a, b in blocks:
        if kind == "heading":
            level, text = a, b
            if level == 2:
                section = text
            if level == 1:
                continue  # title rendered separately
            if level in (2, 3):
                out.append(f'<h{level} id="">{inline(text, skip_id_links=True)}</h{level}>')
            else:
                out.append(f"<h{level}>{inline(text, skip_id_links=True)}</h{level}>")
        elif kind == "raw":
            out.append(b)
        elif kind == "summary":
            out.append(f"<summary>{inline(b, skip_id_links=True)}</summary>")
        elif kind == "quote":
            out.append(f'<blockquote class="quote">{inline(b, id_map=id_map)}</blockquote>')
        elif kind == "table":
            # В разделах-подвалах источник уже внизу — сноска только запутает.
            src_idx = None
            if notes is not None and not any(s in section for s in FOOTER_SECTIONS):
                src_idx = next((i for i, h in enumerate(a or []) if SOURCE_COL_RE.match(h)), None)
            out.append(render_table(a, b, id_map, notes=notes, src_idx=src_idx))
            if a and a[0].strip().lower() in ("идентификатор", "id"):
                last_table_ids = [row[0].strip() for row in b if row and slug_for(row[0])]
            else:
                last_table_ids = []
        elif kind == "list":
            tag = "ol" if a else "ul"
            items = "".join(list_item(x, id_map) for x in b)
            out.append(f"<{tag}>{items}</{tag}>")
        elif kind == "code":
            lang, code = a, b
            if lang == "plantuml":
                mermaid = plantuml_to_mermaid(code)
                out.append(f'<pre class="mermaid">\n{htmlmod.escape(mermaid)}\n</pre>')
            elif lang == "mermaid":
                out.append(f'<pre class="mermaid">\n{htmlmod.escape(code)}\n</pre>')
            elif lang == "svg" and "<script" not in code.lower():
                # Wireframe-раскадровка сценария: разметка отдаётся на страницу
                # как есть — иначе фреймы приезжают текстом. Скрипт внутри блока
                # закрывает эту ветку: рисунок обязан быть инертным.
                out.append(f'<figure class="wireframe">{code}</figure>')
            elif lang == "wireloom-storyboard" or lang.startswith("wireloom-storyboard:"):
                # StepByStep-раскадровка HowToDemo (навык bft-wireframing,
                # опционален). Суффикс после ":" — рамка кадра: browser (дефолт)
                # или mobile. Нет навыка по соседству — честный [УТОЧНИТЬ], а не
                # тихая пропажа картинки.
                device = lang.split(":", 1)[1] if ":" in lang else "browser"
                out.append(f'<figure class="wireframe">{render_wireloom_storyboard(code, device)}</figure>')
            else:
                out.append(f'<pre><code>{htmlmod.escape(code)}</code></pre>')
        elif kind == "para":
            if b.startswith("Источник"):
                out.append(render_source_block(b, last_table_ids, id_map))
            else:
                out.append(f"<p>{inline(b, id_map=id_map)}</p>")
    return "\n".join(out)


TEMPLATE_HEAD = """<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title>
<script src="https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js"></script>
<style>
{css}
</style>
</head>
<body class="{body_class}">

<div class="promptbox">
  <button class="shipbtn" id="shipBtn" type="button">{ship_label}</button>
  <button id="panelToggle">Комментарии (<span id="cCount">0</span>)</button>
  <p class="shiphint" id="shipHint"></p>
  <div class="panel" id="panel">
    <h4>Комментарии к доработке</h4>
    <div id="itemsList"><p class="empty">Комментариев нет.</p></div>
    <h4 style="margin-top:1rem">Промт для ИИ</h4>
    <textarea id="promptOut" readonly></textarea>
    <button class="copybtn" id="copyBtn">Скопировать промт</button>
  </div>
</div>

<div class="rail">
  <button id="navToggle" class="rail-tab nav-tab" type="button">☰ Содержание</button>
  <button id="uncToggle" class="rail-tab unc-tab" type="button">⟩ УТОЧНИТЬ (<span id="uncCount">0/0</span>)</button>
</div>

<div class="drawer nav-drawer" id="navDrawer">
  <div class="drawer-head"><h4>Содержание</h4><button id="navClose" class="drawer-close" type="button" title="Закрыть">×</button></div>
  <div id="tocList"></div>
</div>

<div class="drawer unc-drawer" id="uncDrawer">
  <div class="drawer-head"><h4>Быстрый обход «УТОЧНИТЬ»</h4><button id="uncClose" class="drawer-close" type="button" title="Закрыть">×</button></div>
  <div id="uncList"></div>
</div>

<div class="layout">
<main>

<h1 id="top">{title}</h1>
"""

TEMPLATE_TAIL = """
<footer>
Документ: <code>{doc_name}</code>{lint_status}
</footer>

</main>
</div>

{scripts}
</body>
</html>
"""

CSS = (Path(__file__).parent / "bft-html-export.css").read_text(encoding="utf-8")
SCRIPTS = (Path(__file__).parent / "bft-html-export.js").read_text(encoding="utf-8")


def find_lint_scripts_dir(md_path: Path) -> Path:
    """Prefer the bft-lint.py that ships with the consumer project next to the
    document (it's the authoritative template version for that document) over
    the copy bundled with this exporter — the two can drift (root vs submodule
    vs project-local skill copies), and running the wrong one produces a FAIL
    that has nothing to do with the document's actual quality."""
    rel_candidates = (
        Path(".claude/skills/bft-writer/scripts"),
        Path("skills/bft-writer/scripts"),
    )
    cur = md_path.resolve().parent
    for _ in range(12):
        for rel in rel_candidates:
            candidate = cur / rel
            if (candidate / "bft-lint.py").exists():
                return candidate
        if cur.parent == cur:
            break
        cur = cur.parent
    return Path(__file__).parent


def run_lint(md_path: Path, gates=(("bft-lint.py", "17"), ("bft-style-lint.py", "18"))) -> str:
    scripts_dir = find_lint_scripts_dir(md_path)
    parts = []
    for name, gate in gates:
        script = scripts_dir / name
        if not script.exists():
            continue
        try:
            res = subprocess.run(["python3", str(script), str(md_path)], capture_output=True, text=True, timeout=30)
            ok = res.returncode == 0
            parts.append(f"гейт {gate} — {'OK' if ok else 'FAIL'}")
        except Exception:
            parts.append(f"гейт {gate} — не прогнан")
    return " · " + " · ".join(parts) if parts else ""


# ---------- матрица исполнения (stage: matrix) ----------

MATRIX_FILTER_JS = """
<script>
(function(){
  // Фильтр строк матрицы по команде: поставщик, потребитель или проверяющий.
  var rows = document.querySelectorAll("table.mx-rows tbody tr");
  var btns = document.querySelectorAll(".mx-team");
  var hint = document.getElementById("mxFilterHint");
  function apply(team){
    Array.prototype.forEach.call(btns, function(b){ b.classList.toggle("on", b.getAttribute("data-team") === team); });
    Array.prototype.forEach.call(rows, function(r){
      var t = (r.getAttribute("data-teams") || "").split("|");
      r.hidden = !!team && t.indexOf(team) < 0;
    });
    if(hint) hint.textContent = team ? "Показаны строки, где «" + team + "» — поставщик, потребитель или проверяющий." : "";
  }
  Array.prototype.forEach.call(btns, function(b){
    b.addEventListener("click", function(){
      var team = b.getAttribute("data-team");
      apply(team);
      var t = document.querySelector("table.mx-rows");
      if(team && t && !b.closest(".mx-filterbar")) t.scrollIntoView({behavior: "smooth", block: "start"});
    });
  });
})();
</script>
"""


def matrix_summary(text: str) -> str:
    """Сводка исполнения по командам — над документом, только на странице (см. bft_matrix)."""
    lines, total = bft_matrix.summary(bft_matrix.parse(text))
    if not lines:
        return ""
    body = []
    for line in lines:
        cells = [htmlmod.escape(c) for c in bft_matrix.summary_cells(line)]
        cells[0] = (f'<button class="mx-team" type="button" data-team="{cells[0]}">{cells[0]}</button>')
        if line.returned_now:
            cells[7] = f'<span class="st st-returned">↩ {line.returned_now}</span> / {line.returned_all}'
        cells[8] = inline(line.agreed)
        body.append("<tr>" + "".join(f"<td>{c}</td>" for c in cells) + "</tr>")
    return (
        '<div class="mx-summary">'
        '<p class="mx-total"><b>Сводка исполнения</b> — считается по строкам и журналу при сборке страницы. '
        + htmlmod.escape(total) + ". Клик по команде — её строки в матрице.</p>"
        '<div class="table-wrap"><table><thead><tr>'
        + "".join(f"<th>{htmlmod.escape(h)}</th>" for h in bft_matrix.SUMMARY_HEAD)
        + "</tr></thead><tbody>" + "".join(body) + "</tbody></table></div></div>"
    )


def matrix_req_links(meta, md_path: Path, out_path: Path) -> dict:
    """ФТ-N/ИТ-N/НФТ-N в матрице → строка требования на странице БФТ."""
    src = meta.get("source", "")
    if not src:
        return {}
    source = (md_path.parent / src).resolve()
    if not source.is_file():
        return {}
    html = os.path.relpath(source.with_suffix(".html"), out_path.resolve().parent)
    text = source.read_text(encoding="utf-8")
    links = {}
    for m in re.finditer(r"^\|\s*((?:БТ|ПТ|ИТ|ФТ|НФТ)-\d+)\s*\|", text, re.M):
        links[m.group(1)] = f"{html}#{slug_for(m.group(1))}"
    return links


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("md_path")
    ap.add_argument("-o", "--output")
    args = ap.parse_args()

    md_path = Path(args.md_path)
    text = md_path.read_text(encoding="utf-8")
    meta, body = parse_frontmatter(text)
    blocks = parse_blocks(body)

    title = ""
    for kind, a, b in blocks:
        if kind == "heading" and a == 1:
            title = re.sub(r"^(\[БФТ\] )zayavka-\d+:\s*", r"\1", b)
            break

    out_path = Path(args.output) if args.output else md_path.with_suffix(".html")
    is_matrix = meta.get("stage") == "matrix"
    if is_matrix:
        EXTRA_NOT_TRACKER.add("EX")

    id_map = collect_id_map(blocks)
    if is_matrix:
        id_map = {**matrix_req_links(meta, md_path, out_path), **id_map}
    notes: list[tuple[int, str]] = []
    body_html = render_body(blocks, id_map, notes=notes)
    if is_matrix:
        # Сводка — под строкой-пояснением, перед первым разделом: читатель сначала
        # узнаёт, что за документ, потом видит, как идёт исполнение.
        summary = matrix_summary(text)
        pos = body_html.find("<h2")
        body_html = body_html[:pos] + summary + body_html[pos:] if pos >= 0 else summary + body_html
        body_html = body_html.replace(
            '<div class="table-wrap"><table class="mx-rows">',
            '<div class="mx-filterbar"><button class="mx-team" type="button" data-team="">Все команды</button>'
            ' <span id="mxFilterHint"></span></div><div class="table-wrap"><table class="mx-rows">', 1)

    # Сквозная нумерация якорей по h2 и h3 разом: оглавление в левой панели
    # строится из обоих уровней, а на подзаголовок без id сослаться нечем.
    counter = {"n": 0}

    def head_id(m):
        counter["n"] += 1
        return f'<h{m.group(1)} id="sec-{counter["n"]}">'

    body_html = re.sub(r'<h([23]) id="">', head_id, body_html)
    body_html = insert_sources(body_html, sources_section(notes))
    body_html = fold_service_sections(body_html)

    epic_slug = meta.get("epic_slug") or md_path.stem

    if is_matrix:
        lint_status = run_lint(md_path, (("bft-matrix-lint.py", "23"), ("bft-style-lint.py", "18")))
        prompt_head = f"Доработай матрицу исполнения {md_path.name} с учётом следующей обратной связи по разделам:"
        prompt_steps = [
            f"python3 <skills_path>/bft-writer/scripts/bft-matrix-lint.py {md_path.name}"
            "  (гейт 23; ненулевой код — исправить, матрицу с ошибками не сохранять)",
            f"python3 <skills_path>/bft-writer/scripts/bft-html-export.py {md_path.name}"
            "  (пересобрать страницу — без этого замечания придут повторно)",
        ]
        ship_cmd = f"/bft-deliver {epic_slug} --matrix"
        ship_label = "Всё ок — отгружай матрицу в Confluence"
        store_key = f"bft-matrix-comments-{epic_slug}"
    else:
        lint_status = run_lint(md_path)
        prompt_head = f"Доработай БФТ-документ {md_path.name} с учётом следующей обратной связи по разделам:"
        prompt_steps = [
            f"python3 <skills_path>/bft-writer/scripts/bft-lint.py {md_path.name}"
            "  (ненулевой код — исправить, документ с ошибками не сохранять)",
            f"python3 <skills_path>/bft-writer/scripts/bft-html-export.py {md_path.name}"
            "  (пересобрать страницу ревью — без этого замечания придут повторно)",
        ]
        ship_cmd = f"/bft-deliver {epic_slug}"
        ship_label = "Всё ок — отгружай в Confluence/Jira"
        store_key = f"bft-comments-{epic_slug}"

    # json.dumps, not str.replace with an f-string: epic_slug (frontmatter,
    # user-editable) and the filename can contain a `"`/`\`/newline, which
    # would otherwise break out of the `var X = "...";` JS string literal.
    # Ревизия документа — хэш его содержимого. Версия из frontmatter и дата
    # синка меняются не на каждой доработке, а страница обязана отличить
    # пересобранный документ от того же самого: по этому и закрывается круг
    # правок, иначе комментарии прошлой итерации уезжают в промт повторно.
    doc_rev = hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]

    scripts = SCRIPTS.replace(
        "__STORE_KEY_JSON__", json.dumps(store_key)
    ).replace(
        "__PROMPT_HEAD_JSON__", json.dumps(prompt_head, ensure_ascii=False)
    ).replace(
        "__PROMPT_STEPS_JSON__", json.dumps(prompt_steps, ensure_ascii=False)
    ).replace(
        "__SHIP_CMD_JSON__", json.dumps(ship_cmd, ensure_ascii=False)
    ).replace(
        "__DOC_NAME_JSON__", json.dumps(md_path.name)
    ).replace(
        "__DOC_REV_JSON__", json.dumps(doc_rev)
    ).replace(
        "__EPIC_JSON__", json.dumps(epic_slug)
    )

    if is_matrix:
        scripts += MATRIX_FILTER_JS
    html_out = TEMPLATE_HEAD.format(title=htmlmod.escape(title), css=CSS, ship_label=ship_label,
                                    body_class="doc-matrix" if is_matrix else "doc-bft")
    html_out += body_html
    html_out += TEMPLATE_TAIL.format(doc_name=htmlmod.escape(md_path.name), lint_status=lint_status, scripts=scripts)

    out_path.write_text(html_out, encoding="utf-8")
    print(f"OK — записано {out_path}")


if __name__ == "__main__":
    main()
