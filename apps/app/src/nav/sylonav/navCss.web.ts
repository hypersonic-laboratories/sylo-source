/**
 * The bar's rules and the glyphs' motion, as one stylesheet: the bar (SyloNav.web.tsx) and the rail (Rail.web.tsx) draw the same links, so both put the same
 * rules in (`injectCSS` keeps one copy).
 */
import { duration, knockout, nav, navMaterial, typeScale } from "@/design";
import { GLYPH_MOTION_CSS } from "./GlyphMotion.web";
import { DIVIDER_W } from "./layout";

const label = typeScale.caption2;
// The badge's count is the one text the bar draws on the first frame, before Inter is in (SessionBridge loads it a moment after): set in Inter it would be a
// red circle with no digit until the face arrives. The system's face is always there, and the digits are tabular.
const BADGE_FACE = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

const CSS = `
.sn-dock { position: absolute; display: flex; justify-content: center; padding: 0 ${nav.side}px; pointer-events: none; z-index: 10; --sn-dir: 1; }
.sn-dock[dir="rtl"] { --sn-dir: -1; }
.sn-dock[data-hidden="true"] { display: none; }
.sn-col { width: 100%; max-width: var(--sn-row, ${nav.maxRow}px); display: flex; flex-direction: column; gap: ${nav.accessoryGap}px; }
.sn-row { display: flex; align-items: center; gap: ${nav.gap}px; width: 100%; min-height: ${nav.bar}px; max-width: var(--sn-row, ${nav.maxRow}px); align-self: center; pointer-events: none; }

.sn-glass { position: relative; border-radius: 999px; background: var(--sn-tint);
  -webkit-backdrop-filter: blur(${navMaterial.blur}px) saturate(${navMaterial.saturate * 100}%); backdrop-filter: blur(${navMaterial.blur}px) saturate(${navMaterial.saturate * 100}%);
  box-shadow: inset 0 0 0 1px var(--sn-edge), var(--sn-inner), var(--sn-shadow); pointer-events: auto; }
.sn-glass::before { content: ''; position: absolute; inset: 0; border-radius: inherit; padding: 1px; pointer-events: none;
  background: linear-gradient(135deg, rgba(255,255,255,var(--sn-rim-a)) 0%, rgba(255,255,255,var(--sn-rim-b)) 45%, rgba(255,255,255,var(--sn-rim-c)) 100%);
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); }
.sn-dock[data-tier="tonal"] .sn-glass { background: var(--sn-tonal); -webkit-backdrop-filter: none; backdrop-filter: none; }
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
  .sn-glass { background: var(--sn-tonal); -webkit-backdrop-filter: none; backdrop-filter: none; }
}

/* ☰ */
.sn-menu { flex: none; width: ${nav.circle}px; height: ${nav.circle}px; padding: 0; border: 0; display: flex; align-items: center; justify-content: center;
  color: var(--sn-fg1); cursor: pointer; outline: none; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
.sn-menu:focus-visible { box-shadow: 0 0 0 2px var(--sn-focus), inset 0 0 0 1px var(--sn-edge), var(--sn-shadow); outline: 2px solid transparent; outline-offset: 2px; }
.sn-menu > svg { position: relative; }
/* the dot wears a knockout ring in the colour behind it (design/tokens.ts knockout.dot) */
.sn-menu .sn-badge { top: 11px; inset-inline-end: 11px; inset-inline-start: auto; background: var(--sn-accent); box-shadow: 0 0 0 ${knockout.dot}px var(--sn-canvas); }

.sn-capsule { flex: 1; min-width: 0; height: ${nav.bar}px; }
.sn-items { position: relative; display: flex; height: 100%; padding: 0 ${nav.pad}px; margin: 0; list-style: none; }
.sn-items > li { flex: 1; display: flex; min-width: 0; position: relative; }
.sn-items > li[data-after-divider="true"] { margin-inline-start: ${DIVIDER_W}px; }
.sn-items > li[data-after-divider="true"]::after { content: ''; position: absolute; inset-inline-start: ${-DIVIDER_W / 2 - 0.5}px; top: ${(nav.bar - 20) / 2}px;
  width: 1px; height: 20px; background: var(--sn-sep); pointer-events: none; }

.sn-item { position: relative; flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; min-width: 0;
  border-radius: 999px; text-decoration: none; color: var(--sn-fg1); outline: none; cursor: pointer;
  -webkit-tap-highlight-color: transparent; touch-action: manipulation; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
/* the selected app's pill, and a faint platter under a fine pointer */
.sn-item::before { content: ''; position: absolute; inset: ${nav.pad}px 0; border-radius: 999px; background: var(--sn-ind); opacity: 0; pointer-events: none;
  transition: opacity ${duration.quick}ms var(--sn-out); }
.sn-item[aria-current="page"]::before { opacity: 1; box-shadow: var(--sn-ind-rim); transition: none; }
.sn-item-in { position: relative; display: flex; flex-direction: column; align-items: center; transition: transform ${duration.pressIn}ms var(--sn-out); }
.sn-item:active .sn-item-in { transform: scale(${navMaterial.bulge}); }
/* the ring is a box-shadow; the transparent outline is what forced-colors paints instead */
.sn-item:focus-visible { box-shadow: 0 0 0 2px var(--sn-focus); outline: 2px solid transparent; outline-offset: 2px; }
.sn-glyph { position: relative; width: ${nav.icon}px; height: ${nav.icon}px; display: flex; align-items: center; justify-content: center; }
/* a glyph's two layers: the outline at rest, the solid one while its app is in front (nothing fades: the swap lands in the selecting commit) */
.sn-glyph svg.sn-off, .sn-glyph svg.sn-on { position: absolute; inset: 0; }
.sn-glyph .sn-off { fill: var(--sn-fg1); } .sn-glyph .sn-on { fill: var(--sn-accent); opacity: 0; }
[aria-current="page"] .sn-glyph .sn-on { opacity: 1; } [aria-current="page"] .sn-glyph .sn-off { opacity: 0; }
@media (hover: hover) and (pointer: fine) {
  .sn-item:not([aria-current]):hover::before { opacity: .55; }
}

.sn-badge { position: absolute; background: var(--sn-badge); color: ${navMaterial.badgeText}; border-radius: 999px; pointer-events: none; }
.sn-badge[data-dot="true"] { top: -1px; inset-inline-end: -3px; width: ${nav.badgeDot + 2}px; height: ${nav.badgeDot + 2}px; }
.sn-badge[data-dot="false"] { top: -5px; inset-inline-start: 12px; min-width: ${nav.badge}px; height: ${nav.badge}px; padding: 0 4px; box-sizing: border-box;
  font: 600 ${label.fontSize}px/${nav.badge}px ${BADGE_FACE}; text-align: center; font-variant-numeric: tabular-nums; }

.sn-pill { height: ${nav.accessory}px; display: flex; transition: transform ${duration.fast}ms var(--sn-out); }
.sn-pill :focus-visible { outline: 2px solid var(--sn-focus); outline-offset: -2px; border-radius: 999px; }
.sn-pill[data-visible="false"] { opacity: 0; visibility: hidden; transform: translateY(${nav.accessoryGap}px) scale(.98); pointer-events: none; transition: none; }

.sn-dock[data-rm="true"] .sn-pill, .sn-dock[data-rm="true"] .sn-item-in { transition: none; }
:root[data-reduce-motion] .sn-pill, :root[data-reduce-motion] .sn-item-in { transition: none; }

@media (forced-colors: active) {
  .sn-glass { background: Canvas; border: 1px solid CanvasText; -webkit-backdrop-filter: none; backdrop-filter: none; }
  .sn-glass::before, .sn-item::before { display: none; }
  .sn-item[aria-current="page"] { outline: 2px solid Highlight; outline-offset: -4px; }
  .sn-item:focus-visible, .sn-menu:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
  .sn-glyph svg, .sn-glyph svg path, .sn-menu svg path { fill: CanvasText; }
  .sn-menu svg path { stroke: CanvasText; }
  [aria-current="page"] .sn-glyph .sn-on, [aria-current="page"] .sn-glyph .sn-on path { fill: Highlight; }
  /* a solid glyph's marks are holes cut by a mask (Chat's dots, the page's lines, the keyhole, the prompt): its paths stay black, or the holes fill in */
  .sn-glyph svg mask path, [aria-current="page"] .sn-glyph .sn-on mask path { fill: #000; }
}
`;

export const NAV_CSS = CSS + GLYPH_MOTION_CSS;
