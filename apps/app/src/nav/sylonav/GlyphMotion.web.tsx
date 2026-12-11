/**
 * The sidebar's icons move what they stand for when the pointer comes onto them, once per arrival, about 3 s:
 *
 *   Chat     the three dots ripple, a reply forming (a typing indicator)
 *   Code     the prompt types: its chevron steps forward and the caret after it blinks
 *   Feed     the page is written again: its three lines draw in, one after another
 *   Today    the sun rises a touch above the horizon, its rays breathing (my call: the founder named none)
 *   Things   the front card is swiped away, done, and the next comes forward from the pile and is checked
 *   Drive    the folder is picked up and set down, and its keyhole turns, a lock opening and closing
 *   Ideas    the bulb comes on: it dips, swells and rocks as it catches, and three sparks flash round its glass
 *   Mepedia  the globe swings round and back, its piece lifting well clear of the sphere and settling in again
 *   Hub      its four tiles press in and spring back, one after another round the grid
 *
 * - Web only, a mouse only (a finger doesn't hover); keyboard focus plays it once too.
 * - It plays to its end even if the pointer leaves (it finishes where it started, never snaps), and
 *   plays again on the next arrival once it's done.
 * - Inside the glyph's own box (the svg clips), so nothing around it moves; the bulb's sparks and the globe's piece reach a few pixels past
 *   it, into the air every icon has round it (`data-g` names those two). The parts are the generator's own paths taken
 *   apart (glyphParts.ts), so at rest the icon is exactly the static one.
 * - Reduce Motion: nothing moves.
 *
 *   <GlyphParts parts={glyphParts(id, paths, 'idle')} uid="…" />   // inside the layer's <svg>
 *   playGlyph(anchorElement, reduced)                              // on pointerenter / focus-visible
 */
// the stylesheet below asks the root attribute the gate sets (design/useReducedMotion.ts): loading the gate first means it is set before this CSS exists
import "@/design/useReducedMotion";
import { nav } from "@/design";
import { NAV_GLYPH_VIEWBOX } from "@/design/glyphs/sylo-nav";

import type { Parts, Shape } from "./glyphParts";
import { pathOf } from "./glyphParts";

/** How long each glyph's movement runs (ms), its last part's delay included: data-play comes off after it. */
const LENGTH: Record<Parts["id"] | "hub", number> = {
  chat: 2960,
  feed: 2720,
  today: 3000,
  things: 3000,
  library: 2400,
  ideas: 2140,
  mepedia: 3000,
  remote: 2400,
  hub: 1830,
};

/** The motion's CSS (one sheet, injected by SyloNav). Transforms only, in the glyph's 24-unit box (1 unit = 1 px). */
export const GLYPH_MOTION_CSS = `
.gm-next { opacity: 0; }
.gm[data-play] .gm-dot { animation: gm-dot 900ms cubic-bezier(.45,0,.55,1) 3; }
.gm[data-play] .gm-dot-1 { animation-delay: 130ms; } .gm[data-play] .gm-dot-2 { animation-delay: 260ms; }
@keyframes gm-dot { 0%, 55%, 100% { transform: none; opacity: 1; } 24% { transform: translateY(-2.6px); opacity: .55; } }

.gm[data-play] .gm-sun { animation: gm-sun 3000ms cubic-bezier(.33,0,.2,1) both; }
@keyframes gm-sun { 0%, 100% { transform: none; } 28%, 66% { transform: translateY(-2.5px); } }
.gm .gm-ray { transform-origin: 12px 14.6px; }
.gm[data-play] .gm-ray { animation: gm-ray 1500ms cubic-bezier(.45,0,.55,1) 2; }
.gm[data-play] .gm-ray-1, .gm[data-play] .gm-ray-2 { animation-delay: 90ms; }
@keyframes gm-ray { 0%, 100% { transform: none; opacity: 1; } 50% { transform: scale(1.1); opacity: .6; } }

.gm[data-play] .gm-card { animation: gm-card 3000ms both; }
@keyframes gm-card {
  0% { transform: none; opacity: 1; animation-timing-function: cubic-bezier(.4,0,.6,1); }
  15% { transform: translateX(20px); opacity: 0; }
  15.1%, 99.9% { transform: none; opacity: 0; }
  100% { transform: none; opacity: 1; }
}
.gm .gm-next { transform-origin: 12px 8.5px; }
.gm[data-play] .gm-next { animation: gm-next 3000ms both; }
@keyframes gm-next {
  0%, 18% { opacity: 0; transform: translateY(-3.25px) scale(.92); animation-timing-function: cubic-bezier(.23,1,.32,1); }
  40%, 99.9% { opacity: 1; transform: none; }
  100% { opacity: 0; transform: none; }
}
.gm .gm-tick { transform-box: fill-box; transform-origin: center; }
.gm[data-play] .gm-tick { animation: gm-tick 3000ms both; }
@keyframes gm-tick { 0%, 42% { opacity: 0; transform: scale(.6); } 52% { opacity: 1; transform: scale(1.08); animation-timing-function: cubic-bezier(.23,1,.32,1); } 60%, 100% { opacity: 1; transform: none; } }


/* these two reach a little past the glyph's box, into the air round it */
.gm[data-g="ideas"] svg, .gm[data-g="mepedia"] svg { overflow: visible; }

.gm .gm-bulb { transform-origin: 12px 18px; }
.gm[data-play] .gm-bulb { animation: gm-bulb 2000ms cubic-bezier(.4,0,.3,1) both; }
@keyframes gm-bulb {
  0%, 100% { transform: none; } 12% { transform: scale(.9); } 32% { transform: scale(1.12) rotate(-6deg); }
  48% { transform: scale(1.04) rotate(5deg); } 64% { transform: scale(1.1) rotate(-3deg); } 82% { transform: scale(1.01); }
}
.gm .gm-spark { opacity: 0; transform-box: fill-box; transform-origin: center; }
.gm[data-play] .gm-spark { animation: gm-spark 2000ms cubic-bezier(.33,0,.2,1) both; }
.gm[data-play] .gm-spark-1 { animation-delay: 70ms; } .gm[data-play] .gm-spark-2 { animation-delay: 140ms; }
@keyframes gm-spark {
  0%, 20% { opacity: 0; transform: scale(.3); } 34% { opacity: 1; transform: scale(1.15); } 48% { opacity: .45; transform: scale(.85); }
  62% { opacity: 1; transform: scale(1.1); } 80%, 100% { opacity: 0; transform: scale(.5); }
}

.gm .gm-globe { transform-origin: 11.15px 12.95px; }
.gm[data-play] .gm-globe { animation: gm-globe 3000ms cubic-bezier(.45,0,.55,1) both; }
@keyframes gm-globe { 0%, 100% { transform: none; } 30% { transform: rotate(-30deg) scale(1.06); } 60% { transform: rotate(12deg) scale(1.02); } 80% { transform: rotate(-4deg); } }
.gm .gm-piece { transform-box: fill-box; transform-origin: center; }
.gm[data-play] .gm-piece { animation: gm-piece 3000ms cubic-bezier(.45,0,.55,1) both; }
@keyframes gm-piece { 0%, 100% { transform: none; } 22%, 50% { transform: translate(2.4px, -2.4px) rotate(10deg); } 70% { transform: translate(-.3px, .3px); } }

.gm .gm-line { transform-box: fill-box; transform-origin: left center; }
.gm[dir="rtl"] .gm-line, [dir="rtl"] .gm .gm-line { transform-origin: right center; }
.gm[data-play] .gm-line { animation: gm-line 2400ms cubic-bezier(.33,0,.2,1) both; }
.gm[data-play] .gm-line-1 { animation-delay: 160ms; } .gm[data-play] .gm-line-2 { animation-delay: 320ms; }
@keyframes gm-line { 0% { transform: none; } 10%, 22% { transform: scaleX(0); } 46%, 100% { transform: none; } }

.gm .gm-folder { transform-origin: 12px 20px; }
.gm[data-play] .gm-folder { animation: gm-folder 2400ms cubic-bezier(.4,0,.3,1) both; }
@keyframes gm-folder {
  0%, 56%, 100% { transform: none; } 14% { transform: translateY(-1.8px) rotate(-5deg); } 30% { transform: none; } 42% { transform: translateY(-.8px) rotate(2deg); }
}
.gm .gm-key { transform-box: fill-box; transform-origin: 50% 32%; }
.gm[data-play] .gm-key { animation: gm-key 2400ms cubic-bezier(.45,0,.55,1) both; }
@keyframes gm-key { 0%, 34%, 100% { transform: none; } 50%, 76% { transform: rotate(90deg); } }

.gm[data-play] .gm-chev { animation: gm-chev 800ms cubic-bezier(.45,0,.55,1) 3; }
@keyframes gm-chev { 0%, 100% { transform: none; } 40% { transform: translateX(3px); } }
.gm[data-play] .gm-caret { animation: gm-caret 600ms steps(1, end) 4; }
@keyframes gm-caret { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }

.gm .gm-tile { transform-box: fill-box; transform-origin: center; }
.gm[data-play] .gm-tile { animation: gm-tile 1500ms cubic-bezier(.4,0,.3,1) both; }
.gm[data-play] .gm-tile-1 { animation-delay: 110ms; } .gm[data-play] .gm-tile-3 { animation-delay: 220ms; } .gm[data-play] .gm-tile-2 { animation-delay: 330ms; }
@keyframes gm-tile { 0%, 78%, 100% { transform: none; } 18% { transform: scale(.7); } 42% { transform: scale(1.16); } 62% { transform: scale(.97); } }

.sb[data-rm="true"] .gm[data-play] * { animation: none !important; }
:root[data-reduce-motion] .gm[data-play] * { animation: none !important; }
`;

/** One state's parts, drawn in the glyph's <svg> (fill comes from the svg: ink or gradient). */
export function GlyphParts({ parts, uid }: { parts: Parts; uid: string }) {
  switch (parts.id) {
    case "chat": {
      // idle: the dots are ink; solid: they're holes, so they ripple inside a mask
      const solid = parts.body.holes.length === 0;
      return solid ? (
        <>
          <defs>
            <mask id={`${uid}d`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
              <rect width="24" height="24" fill="#fff" />
              {parts.dots.map((d, i) => (
                <path key={i} className={`gm-dot gm-dot-${i}`} d={d} fill="#000" />
              ))}
            </mask>
          </defs>
          <path d={pathOf(parts.body)} mask={`url(#${uid}d)`} />
        </>
      ) : (
        <>
          <path d={pathOf(parts.body)} />
          {parts.dots.map((d, i) => (
            <path key={i} className={`gm-dot gm-dot-${i}`} d={d} />
          ))}
        </>
      );
    }
    case "today":
      return (
        <>
          {parts.rays.map((d, i) => (
            <path key={i} className={`gm-ray gm-ray-${i}`} d={d} />
          ))}
          {parts.split ? (
            // idle: the dome and the horizon are one outline, so the dome is that outline above the
            // horizon's edge (its clip rises with it) and the horizon the rest (its clip stays)
            <>
              <defs>
                <clipPath id={`${uid}a`} clipPathUnits="userSpaceOnUse">
                  <rect x="0" y="-4" width="24" height={parts.horizonY + 4} />
                </clipPath>
                <clipPath id={`${uid}b`} clipPathUnits="userSpaceOnUse">
                  <rect x="0" y={parts.horizonY} width="24" height={24 - parts.horizonY} />
                </clipPath>
              </defs>
              <path className="gm-sun" d={pathOf(parts.sun)} clipPath={`url(#${uid}a)`} />
              <path d={pathOf(parts.sun)} clipPath={`url(#${uid}b)`} />
            </>
          ) : (
            <>
              <path className="gm-sun" d={pathOf(parts.sun)} />
              {parts.horizon ? <path d={pathOf(parts.horizon)} /> : null}
            </>
          )}
          <path d={pathOf(parts.sea)} />
        </>
      );
    case "things": {
      // the solid card's check is a hole: a mask that travels with its card
      const solid = parts.card.holes.length === 0;
      const card = (cls: string, tickCls: string, maskId: string) =>
        solid ? (
          <g className={cls}>
            <defs>
              <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
                <rect width="24" height="24" fill="#fff" />
                <path className={tickCls} d={parts.check} fill="#000" />
              </mask>
            </defs>
            <path d={pathOf(parts.card)} mask={`url(#${maskId})`} />
          </g>
        ) : (
          <g className={cls}>
            <path d={pathOf(parts.card)} />
            <path className={tickCls} d={parts.check} />
          </g>
        );
      return (
        <>
          {parts.edges.map((d, i) => (
            <path key={i} d={d} />
          ))}
          {card("gm-card", "", `${uid}c`)}
          {card("gm-next", "gm-tick", `${uid}n`)}
        </>
      );
    }
    case "ideas":
      return (
        <>
          {SPARKS.map((d, i) => (
            <path key={i} className={`gm-spark gm-spark-${i}`} d={d} />
          ))}
          <path className="gm-bulb" d={pathOf(parts.bulb)} />
          <path d={pathOf(parts.base)} />
        </>
      );
    case "feed":
      return <Marked body={parts.body} solid={parts.solid} uid={uid} marks={parts.lines.map((d, i) => ({ d, cls: `gm-line gm-line-${i}` }))} />;
    case "library":
      return (
        <g className="gm-folder">
          <Marked body={parts.body} solid={parts.solid} uid={uid} marks={[{ d: parts.key, cls: "gm-key" }]} />
        </g>
      );
    case "remote":
      return (
        <Marked
          body={parts.body}
          solid={parts.solid}
          uid={uid}
          marks={[
            { d: parts.chevron, cls: "gm-chev" },
            { d: parts.caret, cls: "gm-caret" },
          ]}
        />
      );
    case "mepedia":
      return (
        <g className="gm-globe">
          {parts.globe.map((s, i) => (
            <path key={i} d={pathOf(s)} />
          ))}
          <path className="gm-piece" d={pathOf(parts.piece)} />
        </g>
      );
  }
}

/**
 * A body with marks on it (the page's lines, the folder's keyhole, the prompt): at rest the marks are ink beside the outline; in the solid glyph they are
 * holes, so they move inside a mask over the body, as Chat's dots do.
 */
function Marked({ body, marks, solid, uid }: { body: Shape; marks: readonly { d: string; cls: string }[]; solid: boolean; uid: string }) {
  if (!solid) {
    return (
      <>
        <path d={pathOf(body)} />
        {marks.map((mark) => (
          <path key={mark.cls} className={mark.cls} d={mark.d} />
        ))}
      </>
    );
  }
  return (
    <>
      <defs>
        <mask id={`${uid}m`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
          <rect width="24" height="24" fill="#fff" />
          {marks.map((mark) => (
            <path key={mark.cls} className={mark.cls} d={mark.d} fill="#000" />
          ))}
        </mask>
      </defs>
      <path d={pathOf(body)} mask={`url(#${uid}m)`} />
    </>
  );
}

/** A short stroke with round ends from one point to another, as a filled path (the glyphs are filled, never stroked). */
function stroke(x1: number, y1: number, x2: number, y2: number, width = 1.6): string {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const r = width / 2;
  const [nx, ny] = [(-(y2 - y1) / len) * r, ((x2 - x1) / len) * r];
  const at = (x: number, y: number) => `${x.toFixed(2)} ${y.toFixed(2)}`;
  // each end bulges away from the stroke's middle (the other sweep bites a half circle out of it)
  return `M${at(x1 + nx, y1 + ny)}L${at(x2 + nx, y2 + ny)}A${r} ${r} 0 0 0 ${at(x2 - nx, y2 - ny)}L${at(x1 - nx, y1 - ny)}A${r} ${r} 0 0 0 ${at(x1 + nx, y1 + ny)}Z`;
}

/** The bulb's three sparks: off its glass at the top and at each shoulder, drawn only while it comes on. */
const SPARKS = [stroke(3.5, 2.3, 1.8, 0.6, 1.75), stroke(12, -0.6, 12, -2.9, 1.75), stroke(20.5, 2.3, 22.2, 0.6, 1.75)];

/**
 * The Hub's mark on the web: HubMark's four tiles (./AppGlyph.tsx: one of them round, the accent at rest and when selected, solid when selected), drawn
 * as parts so each can press in and spring back.
 */
export function HubGlyph({ selected }: { selected: boolean }) {
  const tile = { fill: selected ? "var(--sn-accent)" : "none", stroke: "var(--sn-accent)", strokeWidth: 1.75, strokeLinejoin: "round" as const };
  return (
    <span className="sn-glyph gm" data-g="hub" aria-hidden>
      <svg viewBox={NAV_GLYPH_VIEWBOX} width={nav.icon} height={nav.icon} focusable="false">
        <rect className="gm-tile gm-tile-0" x={4} y={4} width={6} height={6} rx={1.75} {...tile} />
        <circle className="gm-tile gm-tile-1" cx={17} cy={7} r={3} {...tile} />
        <rect className="gm-tile gm-tile-2" x={4} y={14} width={6} height={6} rx={1.75} {...tile} />
        <rect className="gm-tile gm-tile-3" x={14} y={14} width={6} height={6} rx={1.75} {...tile} />
      </svg>
    </span>
  );
}

const playing = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** Play the movement of the glyph inside `host` once (a no-op while it plays, or under Reduce Motion). */
export function playGlyph(host: Element, id: string, reduced: boolean) {
  const gm = host.querySelector(".gm");
  if (!gm || reduced || playing.has(gm) || !(id in LENGTH)) return;
  gm.setAttribute("data-play", "");
  playing.set(
    gm,
    setTimeout(
      () => {
        gm.removeAttribute("data-play");
        playing.delete(gm);
      },
      LENGTH[id as keyof typeof LENGTH] + 60,
    ),
  );
}
