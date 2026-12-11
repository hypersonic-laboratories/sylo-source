/**
 * One frame of the egg, painted through a tiny painter that both renderers implement: Skia's canvas on iOS and
 * Android (EggCanvas.native.tsx, on the UI thread inside a recorded picture) and the browser's 2D canvas on the
 * web and the desktop window (EggCanvas.web.tsx). The same calls, so the same look everywhere. No blur anywhere:
 * every soft thing (the shadow, the highlight, the bloom) is a radial gradient, which both draw identically and
 * cheaply.
 *
 * Layers, back to front: the bloom · the contact shadow (and each piece's) · the ring of light · the egg (or
 * its pieces) · flakes. The creature itself is the app's own drawn character, a view over this canvas.
 */
import { bloomAt, creatureAt, eggAlphaAt } from "./choreo";
import { partial } from "./cracks";
import { type EggGeo, rng } from "./geometry";
import { stagesOf } from "./machine";
import type { EggLook } from "./palette";
import type { Sim } from "./sim";

/** The drawing calls both renderers provide (a current path, as the 2D canvas has it). Angles in radians. */
export type Painter = {
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(rad: number): void;
  scale(x: number, y: number): void;
  /** The opacity every later fill and stroke is multiplied by (saved and restored with save/restore). */
  alpha(a: number): void;
  path(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadTo(cx: number, cy: number, x: number, y: number): void;
  close(): void;
  rect(x: number, y: number, w: number, h: number): void;
  oval(cx: number, cy: number, rx: number, ry: number): void;
  arc(cx: number, cy: number, r: number, start: number, sweep: number): void;
  fill(color: string, a: number): void;
  stroke(color: string, a: number, width: number): void;
  /** Fill the current path with a radial gradient (hex colours with their own stop opacities). */
  fillRadial(cx: number, cy: number, r: number, colors: string[], stops: number[]): void;
  clip(): void;
};

/** Where things are on the canvas (pt): the point the egg touches the ground; the creature's box (pt; its feet on the ground there). */
export type Stage = { bx: number; gy: number; creature: number };

/** The creature's own contact shadow: half its width in its 200-unit box (the rig's) and how fast it shrinks with height (pt). */
const CREATURE_FOOT = 58 / 200;
const CREATURE_REACH = 110;

/** A hex colour with an opacity, as rgba() (both Skia and the 2D canvas read it). */
export function hexA(hex: string, a: number): string {
  "worklet";
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

function clamp01(v: number): number {
  "worklet";
  return Math.max(0, Math.min(1, v));
}

function outCubic(k: number): number {
  "worklet";
  return 1 - (1 - k) ** 3;
}

/** A closed smooth curve through a ring of points (quadratics through the midpoints). */
function smooth(p: Painter, pts: number[]): void {
  "worklet";
  const n = pts.length / 2;
  const mx = (i: number) => (pts[(i % n) * 2] + pts[((i + 1) % n) * 2]) / 2;
  const my = (i: number) => (pts[(i % n) * 2 + 1] + pts[((i + 1) % n) * 2 + 1]) / 2;
  p.moveTo(mx(0), my(0));
  for (let i = 1; i <= n; i++) p.quadTo(pts[(i % n) * 2], pts[(i % n) * 2 + 1], mx(i), my(i));
  p.close();
}

function polygon(p: Painter, pts: number[]): void {
  "worklet";
  p.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
  p.close();
}

function polyline(p: Painter, pts: number[]): void {
  "worklet";
  p.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) p.lineTo(pts[i], pts[i + 1]);
}

/**
 * What the shell looks like inside whatever clip is set (the outline, or one piece): its gradient body, the light
 * bounced up from the ground, speckles, the cracks (glowing with the creature's light), and the highlight.
 * `hx, hy`: where the highlight sits (it drifts as the egg rocks). `glow`: how bright the cracks' light is. `cull`: a piece's
 * centre and reach, to skip what can't show in it.
 */
function shellBody(p: Painter, s: Sim, look: EggLook, geo: EggGeo, hx: number, hy: number, glow: number, cull?: { cx: number; cy: number; r: number }): void {
  "worklet";
  const { W, H } = geo;
  p.path();
  p.rect(-W, -H * 1.5, W * 2, H * 2);
  // the body: lit from the upper left, deepening to the rim (this gradient alone gives it its form)
  p.fillRadial(-W * 0.2, -H * 0.68, H * 1.08, [look.shellHi, look.shellMid, look.shellRim], [0, 0.55, 1]);
  // light bounced up off the ground onto its underside
  p.fillRadial(0, H * 0.06, H * 0.42, [hexA(look.bounce, 0.32), hexA(look.bounce, 0)], [0, 1]);
  // the shell turning away from the light all round its rim (light mode), so its lit side keeps an edge on white
  if (look.rimShadeAlpha > 0) {
    p.save();
    p.translate(0, -H / 2);
    p.scale(W / H, 1);
    p.path();
    p.rect(-H, -H, H * 2, H * 2);
    p.fillRadial(0, 0, H / 2, [hexA(look.rimShade, 0), hexA(look.rimShade, 0), hexA(look.rimShade, look.rimShadeAlpha)], [0, 0.74, 1]);
    p.restore();
  }

  for (let i = 0; i < geo.speckles.length; i++) {
    const d = geo.speckles[i];
    // a piece draws only the speckles that can fall inside it (the clip would hide the rest anyway)
    if (cull && Math.hypot(d.x - cull.cx, d.y - cull.cy) > cull.r + d.rx) continue;
    p.path();
    p.oval(d.x, d.y, d.rx, d.ry);
    p.fill(look.speck[d.ink], d.a);
  }

  const calm = s.twin === "calm";
  for (let c = 0; c < s.cracks.length; c++) {
    const cr = s.cracks[c];
    const age = s.t - cr.born;
    // full: each crack runs out from the point in 160 ms; calm: it is simply there, cross-fading in over 200 ms
    const grow = calm ? 1 : outCubic(clamp01(age / 0.16));
    const fade = calm ? clamp01(age / 0.2) : 1;
    for (let l = 0; l < cr.lines.length; l++) {
      // the branch starts once the main arm has passed it
      const k = l < 2 ? grow : clamp01((grow - 0.35) / 0.65);
      if (k <= 0) continue;
      const pts = partial(cr.lines[l], cr.lens[l], k);
      if (pts.length < 4) continue;
      const w = l === 0 ? 1 : 0.8;
      p.path();
      polyline(p, pts);
      p.stroke(look.glow, fade * glow, 3.2 * w);
      p.stroke(look.crack, fade * 0.92, 1.5 * w);
      // the broken lip catching the light, just below the line
      p.save();
      p.translate(0.6, 0.9);
      p.path();
      polyline(p, pts);
      p.stroke("#FFFFFF", fade * 0.5, 0.8 * w);
      p.restore();
    }
  }

  // the highlight: a soft sheen and, inside it, a small glint
  p.path();
  p.rect(-W, -H * 1.5, W * 2, H * 2);
  p.fillRadial(hx, hy, H * 0.27, ["rgba(255,255,255,0.63)", "rgba(255,255,255,0)"], [0, 1]);
  p.fillRadial(hx - W * 0.03, hy - H * 0.035, H * 0.06, ["rgba(255,255,255,0.85)", "rgba(255,255,255,0)"], [0, 1]);
}

/** A soft contact shadow on the ground at (x, gy): narrower, fainter and softer the higher the thing above it (fully so at `reach` pt). */
function contactShadow(p: Painter, look: EggLook, x: number, gy: number, width: number, height: number, a: number, reach = 420): void {
  "worklet";
  const lift = clamp01(height / reach);
  const rx = width * (1 - 0.45 * lift);
  // sharper (a denser core) as it nears the ground
  const core = 0.5 * (1 - lift);
  p.save();
  p.translate(x, gy + 1);
  p.scale(1, 0.2);
  p.alpha(a * (1 - 0.72 * lift));
  p.path();
  p.rect(-rx, -rx, rx * 2, rx * 2);
  p.fillRadial(0, 0, rx, [hexA(look.shadow, look.shadowAlpha), hexA(look.shadow, look.shadowAlpha * 0.8), hexA(look.shadow, 0)], [0, core, 1]);
  p.restore();
}

/** The egg's pose this frame: offset, rocking (rad), and scale about its base. */
export function eggPose(s: Sim): { x: number; y: number; rot: number; sx: number; sy: number } {
  "worklet";
  if (s.twin === "calm") return { x: 0, y: 0, rot: 0, sx: 1, sy: 1 };
  const tr = s.trem;
  const deg = s.rot.x + tr * (1.1 + 1.8 * s.damage) * Math.sin(s.phase);
  const rot = (deg * Math.PI) / 180;
  // breathing, only while it sits: taller and a touch narrower, every 3.3 s
  const breath = s.landed && !s.air && s.hatchAt < 0 ? Math.sin((s.t / 3.3) * Math.PI * 2) : 0;
  const sx = (1 + 0.62 * s.sq.x) * (1 - 0.006 * breath);
  const sy = (1 - s.sq.x) * (1 + 0.014 * breath);
  // it rolls a little on its round base as it rocks, and the tremble shivers it sideways
  const x = rot * s.W * 0.3 + tr * (0.6 + 1.2 * s.damage) * Math.sin(s.phase * 1.37 + 1);
  return { x, y: s.y, rot, sx, sy };
}

/** Paint one frame. */
export function paintEgg(p: Painter, s: Sim, look: EggLook, geo: EggGeo, st: Stage): void {
  "worklet";
  const { W, H } = geo;
  const { bx, gy } = st;
  const calm = s.twin === "calm";
  const since = s.hatchAt >= 0 ? s.t - s.hatchAt : -1;
  // the calm twin's entrance is a fade, where the full one falls
  const enter = calm ? clamp01(s.t / 0.25) : 1;

  // ── the bloom, behind everything
  if (since >= 0) {
    const b = bloomAt(since, s.twin);
    if (b.alpha > 0.001) {
      const r = H * b.radius;
      p.save();
      p.alpha(b.alpha);
      p.path();
      p.rect(bx - r, gy - H * 0.5 - r, r * 2, r * 2);
      p.fillRadial(bx, gy - H * 0.5, r, [look.bloom, hexA(look.bloom, 0.5), hexA(look.bloom, 0)], [0, 0.4, 1]);
      p.restore();
    }
  }

  const pose = eggPose(s);
  const eggA = eggAlphaAt(since, s.twin) * enter;
  const whole = !s.broke || calm;

  // ── the contact shadow (under the egg while it's whole; it fades with a calm hatch)
  if (whole && eggA > 0) contactShadow(p, look, bx + pose.x, gy, W * 0.46 * pose.sx, -pose.y, eggA);
  for (let i = 0; i < s.pieces.length; i++) {
    const pc = s.pieces[i];
    if (pc.k < 1) continue;
    contactShadow(p, look, bx + pc.x, gy, pc.sz * 0.7, pc.floor - pc.y, pc.alpha * 0.7);
  }
  // the creature's, on the ground where it stands: it stays down there as the creature hops, shrinking and fading
  // (the rig's own shadow rides in its box, so the screen turns that one off)
  if (since >= 0 && st.creature > 0) {
    const c = creatureAt(since, s.twin, H);
    if (c.opacity > 0.001) contactShadow(p, look, bx, gy, st.creature * CREATURE_FOOT * c.sx, -c.y, c.opacity, CREATURE_REACH);
  }

  // ── the ring of light: fills as the cracks spread, while a hold is on
  if (s.ring > 0.01 && since < 0) {
    const cx = bx;
    const cy = gy - H * 0.5;
    const R = H * 0.66;
    p.save();
    p.alpha(s.ring);
    p.path();
    p.arc(cx, cy, R, 0, Math.PI * 2);
    p.stroke(look.ring, 0.18, 2);
    const sweep = Math.max(0.0001, Math.PI * 2 * s.damage);
    p.path();
    p.arc(cx, cy, R, -Math.PI / 2, sweep);
    p.stroke(look.ring, 0.25, 9);
    p.stroke(look.ring, 1, 2.5);
    p.restore();
  }

  // the light through the cracks: brighter with each stage, flaring in the moment before it breaks
  const stages = stagesOf(s.twin);
  const glow = 0.18 + 0.45 * (s.stage / stages) + (since >= 0 ? 0.5 * clamp01(since / 0.12) : 0);
  // the highlight stays where the light is: as the egg rocks one way, it slides the other way across the shell
  const hx = -W * 0.27 - pose.rot * W * 0.5 + 2 * Math.sin(s.t / 4.7);
  const hy = -H * 0.7 + 1.5 * Math.sin(s.t / 5.9);

  // ── the egg
  if (whole && eggA > 0) {
    p.save();
    p.alpha(eggA);
    p.translate(bx + pose.x, gy + pose.y);
    p.rotate(pose.rot);
    p.scale(pose.sx, pose.sy);
    p.save();
    p.path();
    smooth(p, geo.outline);
    p.clip();
    shellBody(p, s, look, geo, hx, hy, glow);
    p.restore();
    p.path();
    smooth(p, geo.outline);
    p.stroke(look.edge, look.edgeAlpha, look.edgeWidth);
    p.restore();
  }

  // ── its pieces, once it breaks
  for (let i = 0; i < s.pieces.length; i++) {
    const pc = s.pieces[i];
    if (pc.alpha <= 0) continue;
    if (pc.k < 0) {
      // a flake: a small chip of shell, its outside up
      const r = rng(pc.sd);
      p.save();
      p.alpha(pc.alpha);
      p.translate(bx + pc.x, gy + pc.y);
      p.rotate(pc.a);
      p.path();
      for (let v = 0; v < 3; v++) {
        const ang = (v / 3) * Math.PI * 2 + r() * 1.2;
        const rad = pc.sz * (0.7 + r() * 0.5);
        if (v === 0) p.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
        else p.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      }
      p.close();
      p.fill(look.shellMid, 1);
      p.stroke(look.inner, 0.9, 0.8);
      // its edge, so a cream chip still shows against a white canvas
      p.stroke(look.edge, look.edgeAlpha * 0.7, 0.5);
      p.restore();
      continue;
    }
    const g = geo.pieces[pc.k];
    p.save();
    p.alpha(pc.alpha);
    p.translate(bx + pc.x, gy + pc.y);
    p.rotate(pc.a);
    p.translate(-g.cx, -g.cy);
    p.save();
    p.path();
    polygon(p, g.pts);
    p.clip();
    shellBody(p, s, look, geo, hx, hy, glow * 0.6, g);
    // as it tumbles past side-on, more of its pale inside shows
    const inside = Math.max(0, -Math.cos(pc.a));
    if (inside > 0.02) {
      p.path();
      p.rect(-W, -H * 1.5, W * 2, H * 2);
      p.fill(look.inner, 0.55 * inside);
    }
    p.restore();
    // the shell's thickness along its broken edges
    p.path();
    polygon(p, g.pts);
    p.stroke(look.inner, 0.85, 1.4);
    p.stroke(look.edge, look.edgeAlpha * 0.6, 0.6);
    p.restore();
  }
}
