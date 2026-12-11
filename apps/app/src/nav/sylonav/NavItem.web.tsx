/**
 * One app's link on the web, as the bar (SyloNav.web.tsx) and the rail (Rail.web.tsx) both draw it: a real link (middle-click and open-in-new-tab work,
 * `aria-current="page"` on the one in front), its glyph in outline and solid layers, a badge, and a menu (a long press, a right click or the menu key).
 */

import { type MouseEvent, type ReactNode, type PointerEvent as ReactPointerEvent, useEffect, useId, useMemo, useRef } from "react";
import { nav } from "@/design";
import { NAV_GLYPH_VIEWBOX, type NavGlyphId } from "@/design/glyphs/sylo-nav";
import { useLanguageUpdates } from "@/i18n/updates";
import { useNavGlyphs } from "@/nav/glyphSet";
import { SELECTED_INK } from "@/nav/selectedInk";
import { chord } from "@/nav/shortcuts";
import { spokenTab } from "@/nav/tab-badge";
import { type AppId, isPageApp } from "@/nav/tab-table";
import { AppGlyph } from "./AppGlyph";
import { GlyphParts, HubGlyph, playGlyph } from "./GlyphMotion.web";
import { boxOf, glyphParts } from "./glyphParts";
import type { BarEntry } from "./useBar";

/** The long press that opens an icon's menu (ms), and how far a finger may drift before it is a scroll or a drag instead (px). */
const HOLD = 350;
const SLOP = 10;

/** One app's link: a press switches (a plain click; modified clicks open a new tab), a long press, right click or the menu key opens its menu. */
export function Item({
  entry,
  go,
  onMenu,
  reduced,
  shortcuts,
  sortable = false,
  inBar = false,
}: {
  entry: BarEntry;
  go: () => void;
  /** Its menu, opened by a long press or a right click (`pointer`) or by the menu key (`keyboard`, which may offer moves a pointer makes by dragging). */
  onMenu: (el: Element, via: "pointer" | "keyboard") => void;
  reduced: boolean;
  shortcuts: boolean;
  /** The rail sorts it by holding and dragging (./useRailDrag.web.ts): a hold lifts it there, so the link's own long press stays out of it. */
  sortable?: boolean;
  /** Drawn in the bottom bar (a narrow window), not the rail: its tooltip stands above it. */
  inBar?: boolean;
}) {
  useLanguageUpdates();
  const { spec, selected, actions, badge } = entry;
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  // the long press opened the menu: the click that may follow its release is not a press
  const held = useRef(false);
  const menu = actions.length > 0;
  const clear = () => {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  };
  useEffect(() => clear, []);
  const onDown = (e: ReactPointerEvent<HTMLAnchorElement>) => {
    held.current = false;
    if (!menu || e.button !== 0 || sortable) return;
    const el = e.currentTarget;
    clear();
    hold.current = {
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        hold.current = null;
        held.current = true;
        onMenu(el, "pointer");
      }, HOLD),
    };
  };
  const onMove = (e: ReactPointerEvent<HTMLAnchorElement>) => {
    const h = hold.current;
    if (h && Math.hypot(e.clientX - h.x, e.clientY - h.y) > SLOP) clear();
  };
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    // modified clicks open a new tab, as links should
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    if (held.current) {
      held.current = false;
      return;
    }
    go();
  };
  const spoken = spokenTab(spec.a11yLabel, spec.badge, badge);
  return (
    <a
      className="sn-item"
      href={String(spec.href)}
      aria-current={selected ? "page" : undefined}
      aria-label={spoken}
      aria-haspopup={menu ? "menu" : undefined}
      aria-keyshortcuts={shortcuts && spec.shortcut !== "" ? `Meta+${spec.shortcut} Control+${spec.shortcut}` : undefined}
      // the shell's own tooltip (./ShellTip.web.tsx): beside the rail's apps, above the bar's, with the app's shortcut
      data-tip={spec.label}
      data-tip-keys={shortcuts && spec.shortcut !== "" ? chord(spec.shortcut) : undefined}
      data-tip-side={inBar ? "top" : undefined}
      onClick={onClick}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={clear}
      onPointerCancel={clear}
      onPointerLeave={clear}
      // a link's own drag (its address, to another tab) never starts: the rail's hold sorts it instead
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      onPointerEnter={(e) => {
        // the glyphs keep still while an app is carried over them, and while the rail ignores hover after the sidebar moved (./RailHighlight.web.tsx)
        if (e.pointerType === "mouse" && glyphOf(spec.id) !== "app" && !e.currentTarget.closest(".sr-sorting, [data-quiet]"))
          playGlyph(e.currentTarget, spec.id, reduced);
      }}
      onContextMenu={(e) => {
        if (!menu) return;
        e.preventDefault();
        clear();
        held.current = true;
        onMenu(e.currentTarget, "pointer");
      }}
      onKeyDown={(e) => {
        if (!menu || !(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return;
        e.preventDefault();
        onMenu(e.currentTarget, "keyboard");
      }}
    >
      <span className="sn-item-in">
        {glyphOf(spec.id) === "hub" ? (
          <HubGlyph selected={selected} />
        ) : glyphOf(spec.id) === "app" ? (
          <AppGlyph id={spec.id} selected={selected} />
        ) : (
          <Glyph id={spec.id as NavGlyphId} motion>
            {badge !== null ? (
              <span className="sn-badge" data-dot={badge === ""}>
                {badge}
              </span>
            ) : null}
          </Glyph>
        )}
      </span>
    </a>
  );
}

/**
 * How an app's glyph is drawn here. A tab draws Sylo's own glyph in its two layers, which moves on hover; so does Code (id `remote`), whose glyph is one of
 * that set. The Hub has its own mark, drawn in parts so it moves too. Any other page app, and a pod app (`a-…`, whether or not the registry still lists it),
 * draws through AppGlyph: no tab glyph exists for them, and they keep still.
 */
function glyphOf(id: AppId): "tab" | "hub" | "app" {
  if (id === "hub") return "hub";
  if (id === "remote") return "tab";
  return isPageApp(id) || id.startsWith("a-") ? "app" : "tab";
}

/**
 * Outline + solid paths stacked (src/design/glyphs/sylo-nav.ts); CSS swaps them by the link's aria-current. The solid one is the selected ink: the accent
 * blue turning to the brand's pink at its far corner (nav/selectedInk.ts), over the glyph's own box. `motion`: each layer is drawn from the glyph's
 * parts, so it can move what it stands for on hover (GlyphMotion.web.tsx); at rest it draws exactly the same.
 */
function Glyph({ id, motion = false, children }: { id: NavGlyphId; motion?: boolean; children?: ReactNode }) {
  const g = useNavGlyphs()[id];
  // why stripped: an SVG id inside url(#…) can't carry React's punctuation
  const ink = `sn-ink-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const parts = useMemo(() => (motion ? { idle: glyphParts(id, g, "idle"), selected: glyphParts(id, g, "selected") } : null), [motion, id, g]);
  // the gradient spans the glyph's own box in user space, so every part of it shares one gradient
  const [x0, y0, x1, y1] = useMemo(() => boxOf(g.selected), [g]);
  return (
    <span className={parts ? "sn-glyph gm" : "sn-glyph"} data-g={id} aria-hidden>
      <svg className="sn-off" viewBox={NAV_GLYPH_VIEWBOX} width={nav.icon} height={nav.icon}>
        {parts?.idle ? <GlyphParts parts={parts.idle} uid={`${ink}i`} /> : <path d={g.idle} />}
      </svg>
      <svg className="sn-on" viewBox={NAV_GLYPH_VIEWBOX} width={nav.icon} height={nav.icon} style={{ fill: `url(#${ink})` }}>
        <defs>
          <linearGradient id={ink} gradientUnits="userSpaceOnUse" x1={x0} y1={y0} x2={x1} y2={y1}>
            <stop offset="0" style={{ stopColor: "var(--sn-ink-a)" }} />
            <stop offset={SELECTED_INK.hold} style={{ stopColor: "var(--sn-ink-a)" }} />
            <stop offset="1" style={{ stopColor: "var(--sn-ink-b)" }} />
          </linearGradient>
        </defs>
        {parts?.selected ? <GlyphParts parts={parts.selected} uid={`${ink}s`} /> : <path d={g.selected} />}
      </svg>
      {children}
    </span>
  );
}
