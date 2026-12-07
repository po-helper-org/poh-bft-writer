/**
 * Стили страницы — только токены темы DSH (`--dsw-alias-*`), те же, что у
 * доски poh-bft-plugin: светлая и тёмная темы приходят от оболочки.
 */
export const CSS = `
.bm-trigger { position: fixed; top: 10px; left: 12px; z-index: 35; pointer-events: auto; }
/* Администратор портала видит сайдбар dsh: его кнопка и логотип — в левом углу, «Меню» — справа. */
html[data-portal-role="admin"] .bm-trigger { left: auto; right: 52px; }
/* Пункты «Меню» у администратора — строками левого меню dsh (nav.tsx): плавающая кнопка не нужна. */
html[data-portal-role="admin"] .bm-trigger { display: none; }
.bm-ico { display: inline-flex; }
.bm-ico--board, html[data-portal-role="admin"] .bm-ico--panel { display: none; }
html[data-portal-role="admin"] .bm-ico--board { display: inline-flex; }
.bm-page {
  position: fixed; inset: 0; z-index: 40; display: flex; flex-direction: column;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  pointer-events: auto; font-size: 14px;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.bm-header {
  flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px;
  padding: 8px 20px; border-bottom: 0.5px solid var(--dsw-alias-border-l1);
}
.bm-title { font-size: 16px; font-weight: 600; margin: 0 6px 0 0; white-space: nowrap; }
.bm-spacer { flex: 1; }
.bm-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.bm-admin { display: none; align-items: center; height: 24px; padding: 0 10px; border-radius: 999px; font-size: 12px; text-decoration: none; white-space: nowrap;
  color: var(--dsw-alias-label-caption); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3); }
.bm-admin:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
html[data-portal-role="admin"] .bm-admin { display: inline-flex; }
.bm-search { width: 220px; max-width: 100%; }
.bm-banner { margin: 10px 16px 0; padding: 8px 12px; border-radius: 10px; font-size: 13px;
  color: var(--dsw-alias-state-error-primary); box-shadow: 0 0 0 0.5px var(--dsw-alias-state-error-primary); }
.bm-muted { color: var(--dsw-alias-label-caption); font-size: 12px; }
.bm-body { flex: 1; min-height: 0; overflow: auto; }

/* Тона статусов и SLA: --bm-tone ставит data-tone (статус колонки, SLA карточки). */
[data-tone="neutral"] { --bm-tone: var(--dsw-alias-label-tertiary); }
[data-tone="info"] { --bm-tone: var(--dsw-alias-brand-primary); }
[data-tone="warning"] { --bm-tone: var(--dsw-alias-state-warn-primary); }
[data-tone="danger"] { --bm-tone: var(--dsw-alias-state-error-primary); }
[data-tone="success"] { --bm-tone: var(--dsw-alias-state-success-primary); }
.bm-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--bm-tone, var(--dsw-alias-label-tertiary)); }
.bm-banner { display: flex; align-items: center; gap: 8px; }
.bm-banner-x { margin-left: auto; border: 0; background: none; color: inherit; cursor: pointer; font-size: 16px; line-height: 1; padding: 0 2px; }
.bm-empty { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 48px 16px; text-align: center; color: var(--dsw-alias-label-caption); }
.bm-empty b { color: var(--dsw-alias-label-primary); font-weight: 600; font-size: 15px; }

/* Сводка над доской — она же быстрые фильтры */
.bm-boardwrap { height: 100%; display: flex; flex-direction: column; min-height: 0; }
.bm-stats { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 10px 20px 0; font-size: 13px; }
.bm-stats > span { color: var(--dsw-alias-label-secondary); }
.bm-stats > span b { color: var(--dsw-alias-label-primary); font-weight: 600; font-variant-numeric: tabular-nums; }
.bm-stat { display: inline-flex; align-items: center; gap: 6px; }
.bm-stat-total { color: var(--dsw-alias-label-secondary); padding: 0 2px; }
.bm-stat-total b { color: var(--dsw-alias-label-primary); font-weight: 600; font-variant-numeric: tabular-nums; }
.bm-stat-sep { width: 1px; height: 14px; margin: 0 4px; background: var(--dsw-alias-border-l2); }
.bm-stat[data-tone] b { color: var(--bm-tone); }
.bm-qf { gap: 6px; }
.bm-qf b { font-weight: 600; font-variant-numeric: tabular-nums; }
.bm-qf[data-tone] b { color: var(--bm-tone); }
.bm-reset { border: 0; background: none; padding: 4px 6px; font: inherit; font-size: 12px; color: var(--dsw-alias-label-caption); cursor: pointer; border-radius: 6px; }
.bm-reset:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }

/* Канбан: колонки делят ширину экрана, пустые — узкие полосы */
.bm-board { flex: 1; min-height: 0; height: 100%; display: flex; align-items: stretch; gap: 8px; padding: 10px 20px 16px; overflow-x: auto; box-sizing: border-box; }
.bm-lane {
  flex: 1 0 264px; max-width: 380px; min-height: 0; display: flex; flex-direction: column;
  border-radius: 12px; background: var(--dsw-alias-bg-layer-1);
  transition: box-shadow .15s, background-color .15s;
}
.bm-lane--final .bm-lane-title { color: var(--dsw-alias-label-secondary); }
.bm-lane.bm-drop { background: color-mix(in srgb, var(--bm-tone) 8%, var(--dsw-alias-bg-layer-1)); box-shadow: inset 0 0 0 1.5px var(--bm-tone); }
.bm-board[data-dragging] .bm-lane:not(.bm-drop) { outline: 1px dashed var(--dsw-alias-border-l3); outline-offset: -1px; }
.bm-lane-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 6px 6px 12px; font-size: 13px; font-weight: 600; }
.bm-lane-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-lane-count { flex: none; min-width: 18px; font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-caption); text-align: center; }
.bm-lane-fold { flex: none; width: 24px; height: 24px; border: 0; border-radius: 6px; background: none; color: var(--dsw-alias-label-tertiary); cursor: pointer; font-size: 16px; line-height: 1; opacity: .35; transition: opacity .15s; }
.bm-lane:hover .bm-lane-fold, .bm-lane-fold:focus-visible { opacity: 1; }
.bm-lane-fold:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.bm-lane-body { flex: 1; min-height: 60px; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; padding: 2px 6px 8px; }
.bm-lane-empty { padding: 14px 6px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-tertiary); }

.bm-lane--collapsed { flex: 0 0 36px; width: 36px; max-width: 36px; background: transparent; }
.bm-lane-strip { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px 0; border: 0; border-radius: 12px;
  background: none; color: var(--dsw-alias-label-caption); cursor: pointer; font: inherit; }
.bm-lane-strip:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.bm-lane-vtitle { writing-mode: vertical-rl; font-size: 12px; font-weight: 500; white-space: nowrap; }
/* Пустая колонка — серая: цвет на доске только у сроков и статусов, где что-то есть. */
.bm-lane--collapsed[data-empty] .bm-dot { width: 6px; height: 6px; background: var(--dsw-alias-border-l3); }
.bm-lane--collapsed[data-empty] .bm-lane-strip { color: var(--dsw-alias-label-tertiary); }
/* Итоговые колонки — за чертой с подписью «Итог». */
.bm-lane-sep { flex: 0 0 auto; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 12px 0; }
.bm-lane-sep::after { content: ""; flex: 1; width: 1px; background: var(--dsw-alias-border-l2); }
.bm-lane-sep span { writing-mode: vertical-rl; transform: rotate(180deg); font-size: 10px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--dsw-alias-label-tertiary); }

/* Карточка: номер, название, стадия; снизу — только то, что есть */
.bm-card {
  flex: none; position: relative; display: flex; flex-direction: column; gap: 4px; padding: 9px 10px 10px 12px; border-radius: 10px; cursor: pointer;
  background: var(--dsw-alias-bg-base); box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2);
  transition: box-shadow .15s, transform .15s, opacity .15s; outline: none;
}
.bm-card:hover { box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l4), 0 4px 14px rgba(0, 0, 0, .08); }
.bm-card:focus-visible { box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary); }
.bm-card[draggable="true"] { cursor: grab; }
.bm-card--dragging { opacity: .4; transform: scale(.98); }
.bm-card[data-tone="danger"]::before {
  content: ""; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 0 2px 2px 0; background: var(--bm-tone);
}
.bm-card-top { display: flex; align-items: center; gap: 6px; min-height: 22px; margin: -2px -4px -2px 0; }
.bm-card-id { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-caption); white-space: nowrap; }
.bm-card-top .bm-menu { opacity: 0; transition: opacity .15s; }
.bm-card:hover .bm-menu, .bm-card:focus-within .bm-menu { opacity: 1; }
@media (hover: none) { .bm-card-top .bm-menu { opacity: 1; } }
.bm-card-title { font-size: 14px; font-weight: 500; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.bm-card-stage { flex: 1; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-caption); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Ход за владельцем доски — цветом бренда с точкой. */
.bm-card-stage[data-mine] { color: var(--dsw-alias-brand-primary); font-weight: 600; }
.bm-card-stage[data-mine]::before { content: ""; display: inline-block; width: 6px; height: 6px; margin: 0 6px 1px 0; border-radius: 50%; background: currentColor; vertical-align: middle; }
.bm-card-foot { display: flex; align-items: center; gap: 6px; min-height: 20px; }
.bm-faces { display: inline-flex; align-items: center; min-width: 0; }
.bm-faces .bm-face + .bm-face { margin-left: -4px; }
.bm-faces .bm-avatar { box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-base); }
.bm-face { display: inline-flex; align-items: center; gap: 3px; }
.bm-face i { font-style: normal; font-size: 10px; font-weight: 600; letter-spacing: .03em; color: var(--dsw-alias-label-tertiary); }
.bm-chip { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: 4px; max-width: 190px; height: 20px; padding: 0 7px; border: 0; border-radius: 6px; box-sizing: border-box;
  font: inherit; font-size: 11px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-3); text-decoration: none; }
button.bm-chip { cursor: pointer; }
.bm-chip--bft { color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
button.bm-chip--bft:hover { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); }
.bm-chip--missing { color: var(--dsw-alias-state-warn-primary); background: none; box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 60%, transparent); }

/* SLA: бейдж только при внимании или просрочке */
.bm-sla { display: inline-flex; align-items: center; height: 20px; font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; color: var(--bm-tone); }
/* Заливка — только у просрочки: «подходит к сроку» — тихий текст, иначе оранжевым залита вся доска. */
.bm-sla[data-tone="danger"] { padding: 0 7px; border-radius: 6px; font-size: 11px; font-weight: 600; background: color-mix(in srgb, var(--bm-tone) 14%, transparent); }

/* Аватары */
.bm-avatar {
  flex: none; width: 20px; height: 20px; border-radius: 50%; display: inline-grid; place-items: center; box-sizing: border-box;
  font-size: 9px; font-weight: 600; letter-spacing: .02em;
  /* Цвет — от имени, яркость — от темы: смесь с цветом текста оболочки. */
  background: hsl(var(--bm-hue, 220) 60% 50% / .2); color: color-mix(in srgb, hsl(var(--bm-hue, 220) 65% 50%) 65%, var(--dsw-alias-label-primary));
}
.bm-avatar--none { background: none; border: 1px dashed var(--dsw-alias-border-l3); opacity: .8; }

/* Скелет загрузки */
.bm-skel { display: block; height: 12px; border-radius: 6px; background: var(--dsw-alias-bg-layer-3); animation: bm-pulse 1.4s ease-in-out infinite; }
.bm-card--skel { gap: 8px; cursor: default; }
@keyframes bm-pulse { 50% { opacity: .45; } }

/* Детальная страница — на всю ширину: шапка + вкладки «Документ БФТ» / «Сведения» */
.bm-detail { height: 100%; min-height: 0; display: flex; flex-direction: column; }
.bm-dh { flex: none; padding: 8px 20px 0; border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
.bm-dh-row { display: flex; align-items: center; gap: 8px; min-width: 0; margin-left: -8px; }
.bm-crumb { color: var(--dsw-alias-label-tertiary); font-size: 13px; }
.bm-dh-title { flex: 0 1 auto; min-width: 0; margin: 0 0 0 4px; font-size: 18px; line-height: 1.3; font-weight: 600; letter-spacing: -.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-facts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 8px 0 2px; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.bm-facts .bm-chip { max-width: 420px; }
.bm-fact { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.bm-fact[data-mine] { color: var(--dsw-alias-brand-primary); font-weight: 500; }
.bm-fact--role i { font-style: normal; font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-caption); }
.bm-sep { width: 1px; height: 14px; background: var(--dsw-alias-border-l2); }
.bm-linkbtn { border: 0; background: none; padding: 2px 4px; font: inherit; font-size: 13px; color: var(--dsw-alias-brand-primary); cursor: pointer; border-radius: 6px; text-decoration: none; white-space: nowrap; }
.bm-linkbtn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.bm-status-btn { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 2px; margin-left: -2px; border: 0; border-radius: 8px; background: none; cursor: pointer; color: var(--dsw-alias-label-caption); font: inherit; }
.bm-status-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.bm-caret { font-size: 10px; }
.bm-dh-tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 8px 0 10px; }
.bm-docbar { margin-left: auto; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.bm-docbar .bm-chip { text-transform: uppercase; }
.bm-docbar .bm-chip:hover { color: var(--dsw-alias-label-primary); }
.bm-dbody { flex: 1; min-height: 0; }
.bm-dbody--doc { display: flex; background: var(--dsw-alias-bg-layer-1); }
/* Документ — страница портала со своей (светлой) темой: во всю ширину и высоту; от 1180 px его
   панели «Вопросы/Планирование» сдвигают текст, а не ложатся поверх (ADR-0029). */
.bm-docframe { flex: 1; width: 100%; height: 100%; min-height: 420px; border: 0; display: block; background: #fff; }
.bm-dbody--info { overflow-y: auto; padding: 16px 20px 32px; box-sizing: border-box; }
.bm-info { display: grid; grid-template-columns: minmax(0, 1fr) minmax(300px, 380px); gap: 16px; max-width: 1240px; margin: 0 auto; align-items: start; }
.bm-info-main, .bm-info-side { min-width: 0; display: flex; flex-direction: column; gap: 12px; }
.bm-info-side { position: sticky; top: 0; }
.bm-panel { padding: 12px 16px 14px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.bm-panel-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 0 0 8px; font-size: 13px; font-weight: 600; }
.bm-panel-title .bm-muted { font-weight: 400; }
.bm-p { margin: 0; }
.bm-prose { font-size: 14px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.bm-kv { display: grid; grid-template-columns: 150px minmax(0, 1fr); align-items: center; gap: 8px; padding: 4px 0; font-size: 13px; min-height: 28px; }
.bm-kv-k { color: var(--dsw-alias-label-caption); }
.bm-kv-v { min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.bm-kv-v .bm-select { max-width: 100%; }
.bm-role-pick { min-width: 0; max-width: 100%; }
.bm-a { color: var(--dsw-alias-label-primary); font-weight: 500; text-decoration: none; overflow-wrap: anywhere; }
.bm-a:hover { text-decoration: underline; }
.bm-rows, .bm-links, .bm-timeline { list-style: none; margin: 0; padding: 0; }
.bm-row { display: flex; align-items: center; gap: 10px; padding: 8px 0; font-size: 13px; }
.bm-row + .bm-row { border-top: 0.5px solid var(--dsw-alias-border-l1); }
.bm-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.bm-row-main b { font-weight: 500; }
.bm-row-act { flex: none; }
.bm-doc-ico { flex: none; width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.bm-progress { display: block; height: 4px; border-radius: 4px; background: var(--dsw-alias-bg-layer-3); overflow: hidden; margin: 4px 0 2px; }
.bm-progress i { display: block; height: 100%; border-radius: 4px; background: var(--dsw-alias-state-success-primary); }
.bm-link { width: 100%; display: flex; align-items: center; gap: 8px; padding: 6px 8px; margin: 0 -8px; border: 0; border-radius: 8px; background: none; cursor: pointer;
  color: inherit; font: inherit; font-size: 13px; text-align: left; box-sizing: content-box; }
.bm-link:hover { background: var(--dsw-alias-interactive-bg-hover); }
.bm-link-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-timeline li { position: relative; display: flex; gap: 10px; padding: 0 0 10px; font-size: 13px; }
.bm-timeline li:not(:last-child)::after { content: ""; position: absolute; left: 3.5px; top: 14px; bottom: 0; width: 1px; background: var(--dsw-alias-border-l2); }
.bm-tl-dot { flex: none; width: 8px; height: 8px; margin-top: 5px; border-radius: 50%; background: var(--dsw-alias-border-l4); }
.bm-tl-dot--now { background: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); }
.bm-tl-dot--role { background: var(--dsw-alias-brand-primary); opacity: .55; }
.bm-tl-body { min-width: 0; display: flex; flex-direction: column; gap: 2px; }

/* Окно «Ожидает PO» */
.bm-modal { width: min(520px, 100%); }
.bm-field { display: flex; flex-direction: column; gap: 6px; margin: 0 0 14px; }
.bm-field > span { font-size: 12px; color: var(--dsw-alias-label-caption); }
.bm-select { justify-content: flex-start; width: 100%; }

@media (max-width: 1100px) {
  .bm-info { grid-template-columns: minmax(0, 1fr); }
  .bm-info-side { position: static; }
}
@media (max-width: 760px) {
  .bm-search { flex: 1; width: auto; }
  .bm-tools:has(.bm-search) { width: 100%; }
  .bm-board { padding: 8px 12px 16px; scroll-snap-type: x mandatory; }
  .bm-lane { flex-basis: 82vw; max-width: none; scroll-snap-align: start; }
  .bm-lane--collapsed { flex-basis: 36px; }
  .bm-stats { padding: 8px 12px 0; }
  .bm-dh { padding: 8px 12px 0; }
  .bm-dh-row { flex-wrap: wrap; }
  .bm-dh-title { flex-basis: 100%; white-space: normal; margin: 2px 0 0 8px; font-size: 17px; }
  .bm-docbar { margin-left: 0; }
  .bm-dbody--info { padding: 12px; }
  .bm-kv { grid-template-columns: 120px minmax(0, 1fr); }
}

/* «Классификация» (ADR-0033): воронка инициатив — те же колонки и карточки, карточка раскрывается. */
.bm-pill { margin-left: auto; padding: 1px 8px; border-radius: 999px; font-size: 11px; line-height: 18px; white-space: nowrap;
  color: var(--bm-tone, var(--dsw-alias-label-secondary)); box-shadow: inset 0 0 0 0.5px var(--bm-tone, var(--dsw-alias-border-l2)); }
.bm-icard { cursor: default; gap: 6px; }
.bm-icard[data-gone] { opacity: .6; }
.bm-icard-main { display: flex; flex-direction: column; gap: 4px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.bm-icard-reason { font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-secondary); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.bm-icard[data-open] .bm-icard-reason { -webkit-line-clamp: unset; }
.bm-icard-reason[data-tone="danger"] { color: var(--dsw-alias-state-error-primary); }
.bm-icard-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-icard-more { display: flex; flex-direction: column; gap: 6px; padding-top: 6px; border-top: 0.5px solid var(--dsw-alias-border-l1); }
.bm-icard-text { margin: 0; max-height: 220px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/16px inherit; font-family: inherit; color: var(--dsw-alias-label-secondary); }
.bm-icard-actions { display: flex; flex-wrap: wrap; gap: 4px; }
.bm-icard-actions:empty { display: none; }
.bm-dot--pulse { display: inline-block; vertical-align: middle; animation: bmPulse 1s infinite; }
@keyframes bmPulse { 50% { opacity: .25; } }
.bm-stats a.bm-muted { text-decoration: none; }
.bm-stats a.bm-muted:hover { text-decoration: underline; }
`
