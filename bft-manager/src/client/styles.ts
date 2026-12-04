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
  flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px;
  padding: 10px 20px; border-bottom: 0.5px solid var(--dsw-alias-border-l1);
}
.bm-title { font-size: 16px; font-weight: 600; margin: 0 6px 0 0; white-space: nowrap; }
.bm-spacer { flex: 1; }
.bm-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.bm-search { width: 240px; max-width: 100%; }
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

/* Сводка над доской */
.bm-boardwrap { height: 100%; display: flex; flex-direction: column; min-height: 0; }
.bm-stats { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 18px; padding: 12px 20px 0; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.bm-stats b { color: var(--dsw-alias-label-primary); font-weight: 600; font-variant-numeric: tabular-nums; margin-right: 2px; }
.bm-stat { display: inline-flex; align-items: center; gap: 6px; }
.bm-stat[data-tone]::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--bm-tone); }
.bm-stat[data-tone] b { color: var(--bm-tone); }

/* Канбан */
.bm-board { flex: 1; min-height: 0; height: 100%; display: flex; align-items: stretch; gap: 10px; padding: 12px 20px 20px; overflow-x: auto; box-sizing: border-box; }
.bm-lane {
  flex: 0 0 284px; width: 284px; min-height: 0; display: flex; flex-direction: column;
  border-radius: 14px; background: var(--dsw-alias-bg-layer-1); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l1);
  transition: box-shadow .15s, background-color .15s;
}
.bm-lane--final .bm-lane-title { color: var(--dsw-alias-label-secondary); }
.bm-lane.bm-drop { background: color-mix(in srgb, var(--bm-tone) 8%, var(--dsw-alias-bg-layer-1)); box-shadow: inset 0 0 0 1.5px var(--bm-tone); }
.bm-board[data-dragging] .bm-lane:not(.bm-drop) { outline: 1px dashed var(--dsw-alias-border-l3); outline-offset: -1px; }
.bm-lane-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 12px 8px 8px 14px; font-size: 13px; font-weight: 600; }
.bm-lane-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-lane-count { flex: none; min-width: 20px; height: 20px; padding: 0 6px; box-sizing: border-box; border-radius: 10px; display: inline-grid; place-items: center;
  font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-3); }
.bm-lane-fold { flex: none; width: 24px; height: 24px; border: 0; border-radius: 6px; background: none; color: var(--dsw-alias-label-tertiary); cursor: pointer; font-size: 16px; line-height: 1; opacity: 0; transition: opacity .15s; }
.bm-lane:hover .bm-lane-fold, .bm-lane-fold:focus-visible { opacity: 1; }
.bm-lane-fold:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.bm-lane-body { flex: 1; min-height: 60px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 4px 8px 10px; }
.bm-lane-empty { padding: 14px 6px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-tertiary); border-radius: 10px; box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1); }

/* Свёрнутая колонка — узкая полоса с вертикальным названием */
.bm-lane--collapsed { flex: 0 0 44px; width: 44px; background: transparent; }
.bm-lane-strip { width: 100%; height: 100%; display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 14px 0; border: 0; border-radius: 14px;
  background: none; color: var(--dsw-alias-label-secondary); cursor: pointer; font: inherit; }
.bm-lane-strip:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.bm-lane-vtitle { writing-mode: vertical-rl; font-size: 13px; font-weight: 500; white-space: nowrap; }

/* Карточка */
.bm-card {
  flex: none; position: relative; display: flex; flex-direction: column; gap: 6px; padding: 10px 10px 10px 12px; border-radius: 10px; cursor: pointer;
  background: var(--dsw-alias-bg-base); box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2), 0 1px 2px rgba(0, 0, 0, .04);
  transition: box-shadow .15s, transform .15s, opacity .15s; outline: none;
}
.bm-card:hover, .bm-card:focus-visible { box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l4), 0 4px 14px rgba(0, 0, 0, .08); }
.bm-card:focus-visible { box-shadow: 0 0 0 2px var(--dsw-alias-brand-primary); }
.bm-card[draggable="true"] { cursor: grab; }
.bm-card--dragging { opacity: .4; transform: scale(.98); }
.bm-card[data-tone="warning"]::before, .bm-card[data-tone="danger"]::before {
  content: ""; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 0 2px 2px 0; background: var(--bm-tone);
}
.bm-card-top { display: flex; align-items: center; gap: 6px; min-height: 24px; margin: -2px -4px -2px 0; }
.bm-card-id { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-caption); }
.bm-card-top .bm-menu { opacity: 0; transition: opacity .15s; }
.bm-card:hover .bm-menu, .bm-card:focus-within .bm-menu { opacity: 1; }
@media (hover: none) { .bm-card-top .bm-menu { opacity: 1; } }
.bm-card-title { font-size: 14px; font-weight: 500; line-height: 1.35; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.bm-card-stage { font-size: 12px; color: var(--dsw-alias-label-caption); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-card-foot { display: flex; align-items: center; gap: 6px; min-height: 22px; }
.bm-owner { flex: none; max-width: 48%; display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.bm-owner > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-chip { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: 4px; max-width: 170px; height: 20px; padding: 0 7px; border-radius: 6px; box-sizing: border-box;
  font-size: 11px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-3); text-decoration: none; }
.bm-chip--bft { color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.bm-chip--none { background: none; color: var(--dsw-alias-label-tertiary); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2); }

/* SLA: «12 дн» */
.bm-sla { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px; font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-caption); background: var(--dsw-alias-bg-layer-3); white-space: nowrap; }
.bm-sla[data-tone="warning"], .bm-sla[data-tone="danger"] { color: var(--bm-tone); background: color-mix(in srgb, var(--bm-tone) 14%, transparent); }

/* Аватары */
.bm-person { display: inline-flex; align-items: center; gap: 8px; min-width: 0; max-width: 100%; }
.bm-person > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-person.bm-none { color: var(--dsw-alias-label-tertiary); }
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

/* Детальная страница */
.bm-detail { max-width: 1180px; margin: 0 auto; padding: 8px 24px 40px; box-sizing: border-box; }
.bm-detail-bar { display: flex; align-items: center; gap: 4px; margin: 0 0 8px -8px; }
.bm-crumb { color: var(--dsw-alias-label-tertiary); font-size: 13px; }
.bm-detail-head { padding: 4px 0 18px; border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
.bm-detail-kicker { display: flex; align-items: baseline; gap: 10px; margin-bottom: 6px; }
.bm-detail-title { margin: 0 0 14px; font-size: 24px; line-height: 1.25; font-weight: 600; letter-spacing: -.01em; overflow-wrap: anywhere; }
.bm-detail-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.bm-status-btn { display: inline-flex; align-items: center; gap: 4px; padding: 2px 4px 2px 2px; border: 0; border-radius: 8px; background: none; cursor: pointer; color: var(--dsw-alias-label-caption); font: inherit; }
.bm-status-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.bm-caret { font-size: 10px; }
.bm-detail-grid { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 28px; padding-top: 20px; align-items: start; }
.bm-detail-main { min-width: 0; display: flex; flex-direction: column; gap: 26px; }
.bm-detail-side { display: flex; flex-direction: column; gap: 12px; position: sticky; top: 0; }
.bm-section-title { display: flex; align-items: center; gap: 10px; margin: 0 0 10px; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-secondary); text-transform: none; }
.bm-prose { font-size: 15px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.bm-p { margin: 0; }
.bm-docs, .bm-events, .bm-links, .bm-timeline { list-style: none; margin: 0; padding: 0; }
.bm-doc { display: flex; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 10px; box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2); }
.bm-doc + .bm-doc { margin-top: 8px; }
.bm-doc-ico { flex: none; width: 32px; height: 32px; border-radius: 8px; display: grid; place-items: center; color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); }
.bm-doc-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.bm-doc-main a { color: var(--dsw-alias-label-primary); font-weight: 500; text-decoration: none; }
.bm-doc-main a:hover { text-decoration: underline; }
.bm-doc-main .bm-muted { font-size: 12px; }
.bm-doc-dl { display: flex; gap: 4px; }
.bm-doc-dl .bm-chip { text-transform: uppercase; }
.bm-doc-dl .bm-chip:hover { color: var(--dsw-alias-label-primary); }
.bm-docview { display: flex; flex-direction: column; gap: 10px; }
.bm-docview-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; }
.bm-docview-bar .bm-doc-main b { font-weight: 600; }
.bm-docview-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-left: auto; }
/* Документ — страница портала со своей (светлой) темой: рамка и подложка, чтобы в тёмной теме он читался листом. */
.bm-docframe { width: 100%; height: min(78vh, 900px); min-height: 420px; border: 0; border-radius: 12px; display: block;
  background: #fff; box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2), 0 0 0 0.5px var(--dsw-alias-border-l2); resize: vertical; }
.bm-doc .bm-chip { flex: none; }
.bm-doc-main > span:first-child { overflow-wrap: anywhere; }
.bm-card-roles { display: flex; flex-wrap: wrap; gap: 6px; }
.bm-role { display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 2px 0 6px; border-radius: 10px; background: var(--dsw-alias-bg-layer-3); }
.bm-role i { font-style: normal; font-size: 10px; font-weight: 600; letter-spacing: .03em; color: var(--dsw-alias-label-caption); }
.bm-role-pick { min-width: 0; max-width: 100%; }
.bm-tl-dot--role { background: var(--dsw-alias-brand-primary); opacity: .55; }
.bm-form-link { display: flex; align-items: baseline; gap: 10px; margin: 0 0 8px; font-size: 13px; }
.bm-form-link a { color: var(--dsw-alias-brand-primary); font-weight: 500; text-decoration: none; }
.bm-form-link a:hover { text-decoration: underline; }
.bm-progress { height: 4px; border-radius: 4px; background: var(--dsw-alias-bg-layer-3); overflow: hidden; margin: 0 0 12px; }
.bm-progress i { display: block; height: 100%; border-radius: 4px; background: var(--dsw-alias-state-success-primary); }
.bm-events li { display: flex; flex-direction: column; gap: 2px; padding: 10px 0; font-size: 13px; }
.bm-events li + li { border-top: 0.5px solid var(--dsw-alias-border-l1); }
.bm-events b { font-weight: 500; }
.bm-panel { padding: 14px 16px; border-radius: 14px; background: var(--dsw-alias-bg-layer-1); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l1); }
.bm-panel-title { margin: 0 0 10px; font-size: 13px; font-weight: 600; }
.bm-kv { display: grid; grid-template-columns: 128px minmax(0, 1fr); align-items: center; gap: 8px; padding: 5px 0; font-size: 13px; }
.bm-kv-k { color: var(--dsw-alias-label-caption); }
.bm-kv-v { min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.bm-kv-v .bm-select { max-width: 100%; }
.bm-link { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px; margin: 0 -8px; border: 0; border-radius: 8px; background: none; cursor: pointer;
  color: inherit; font: inherit; font-size: 13px; text-align: left; box-sizing: content-box; }
.bm-link:hover { background: var(--dsw-alias-interactive-bg-hover); }
.bm-link-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bm-timeline li { position: relative; display: flex; gap: 10px; padding: 0 0 12px; font-size: 13px; }
.bm-timeline li:not(:last-child)::after { content: ""; position: absolute; left: 3.5px; top: 14px; bottom: 0; width: 1px; background: var(--dsw-alias-border-l2); }
.bm-tl-dot { flex: none; width: 8px; height: 8px; margin-top: 5px; border-radius: 50%; background: var(--dsw-alias-border-l4); }
.bm-tl-dot--now { background: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 20%, transparent); }
.bm-tl-body { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.bm-tl-body .bm-muted { font-size: 12px; }

/* Окно «Ожидает PO» */
.bm-modal { width: min(520px, 100%); }
.bm-field { display: flex; flex-direction: column; gap: 6px; margin: 0 0 14px; }
.bm-field > span { font-size: 12px; color: var(--dsw-alias-label-caption); }
.bm-select { justify-content: flex-start; width: 100%; }

@media (max-width: 900px) {
  .bm-detail-grid { grid-template-columns: minmax(0, 1fr); }
  .bm-detail-side { position: static; }
}
@media (max-width: 760px) {
  .bm-search { width: 100%; }
  .bm-tools { width: 100%; }
  .bm-board { padding: 10px 12px 16px; scroll-snap-type: x mandatory; }
  .bm-lane { flex-basis: 82vw; width: 82vw; scroll-snap-align: start; }
  .bm-lane--collapsed { flex-basis: 44px; width: 44px; }
  .bm-stats { padding: 10px 12px 0; }
  .bm-stats > .bm-muted { display: none; }
  .bm-detail { padding: 8px 14px 32px; }
  .bm-detail-title { font-size: 20px; }
  .bm-docview-actions { margin-left: 0; }
  .bm-docframe { height: 70vh; }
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
