// Mepedia graph: clay images in ringed circles, organic layout found by a seeded search that keeps labels clear of edges, nodes and each other.
import { SRC } from "./data.mjs";

const CAT = { people: "#8F63C9", pet: "#B4BAC8", place: "#2FA874", thing: "#E5603E", you: "#2F7EC0" };
const TINT = { people: "#EFE6F8", pet: "#F3F4F8", place: "#DDF3E8", thing: "#FDE6DE", you: "#E2EEF9" };
const IMG = {
  maya: "people",
  sam: "people",
  emily: "people",
  tokyo: "place",
  dan: "people",
  mom: "people",
  pepper: "pet",
  miso: "pet",
  home: "place",
  work: "place",
  lisbon: "place",
  montreal: "place",
  casalume: "place",
  cello: "thing",
  marathon: "thing",
  oatmilk: "thing",
  aisle: "thing",
};
export const NAMES = {
  maya: "Maya",
  sam: "Sam",
  emily: "Emily",
  tokyo: "Tokyo",
  dan: "Dan",
  mom: "Mom",
  pepper: "Pepper",
  lisbon: "Lisbon",
  montreal: "Montreal",
  casalume: "Casa Lume",
  cello: "Cello",
  marathon: "Marathon",
  oatmilk: "Oat milk",
  aisle: "Aisle seat",
  miso: "Miso",
  home: "Home",
  work: "Brightside Co.",
};
export const SUBS = { maya: "Sister", sam: "Best friend", dan: "Coworker", pepper: "Dog", miso: "Cat", work: "Work", lisbon: "Trip", tokyo: "Trip" };
const RING = 9;
const RG = (n) => RING + (n.isNew ? 8 : 0);
function rng(seed) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}
const lab = (n, fs) => {
  const nm = n.you ? "You" : NAMES[n.id];
  const sb = n.sub ? SUBS[n.id] : "";
  return { w: Math.max(nm.length * fs * 0.5, sb.length * fs * 0.7 * 0.55), h: fs * 1.15 + (sb ? fs * 0.88 : 0) };
};
const lpOf = (n, nodes) => {
  const y = nodes.find((m) => m.you);
  return "b";
};
const rect = (n, fs, nodes) => {
  if (n.noLabel) return { x0: -9e5, x1: -9e5 + 1, y0: -9e5, y1: -9e5 + 1 };
  const l = lab(n, fs);
  if (lpOf(n, nodes) === "t") return { x0: n.x - l.w / 2, x1: n.x + l.w / 2, y1: n.y - n.r - RG(n) - 6, y0: n.y - n.r - RG(n) - 6 - l.h };
  return { x0: n.x - l.w / 2, x1: n.x + l.w / 2, y0: n.y + n.r + RG(n) + 6, y1: n.y + n.r + RG(n) + 6 + l.h };
};
const segRect = (a, b, R, pad = 4) => {
  // segment vs rect, sampled
  for (let t = 0; t <= 1; t += 0.02) {
    const x = a.x + (b.x - a.x) * t,
      y = a.y + (b.y - a.y) * t;
    if (x > R.x0 - pad && x < R.x1 + pad && y > R.y0 - pad && y < R.y1 + pad) return true;
  }
  return false;
};
const segCircle = (a, b, c, rad) => {
  for (let t = 0; t <= 1; t += 0.02) {
    const x = a.x + (b.x - a.x) * t,
      y = a.y + (b.y - a.y) * t;
    if (Math.hypot(x - c.x, y - c.y) < rad) return true;
  }
  return false;
};
const rr = (A, B, pad) => !(A.x1 + pad < B.x0 || B.x1 + pad < A.x0 || A.y1 + pad < B.y0 || B.y1 + pad < A.y0);
export function violations(nodes, edges, W, H, fs) {
  let v = 0;
  const dbg = globalThis.DBG;
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const R = nodes.map((n) => [n, rect(n, fs, nodes)]);
  for (const [n, r] of R) {
    if (dbg && (r.x0 < 6 || r.x1 > W - 6 || r.y1 > H - 4 || r.y0 < 4)) console.log("bound", n.id, r);
    if (r.x0 < 6 || r.x1 > W - 6 || n.x - n.r - RING < 6 || n.x + n.r + RING > W - 6 || r.y1 > H - 4 || r.y0 < 4 || n.y - n.r - RING < 6) v += 10;
  }
  for (let i = 0; i < nodes.length; i++)
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i],
        b = nodes[j];
      if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + RG(a) + RG(b) + 30) {
        v += 10;
        if (dbg) console.log("nn", a.id, b.id);
      }
      if (rr(R[i][1], R[j][1], 20)) {
        v += 10;
        if (dbg) console.log("ll", a.id, b.id);
      }
      const cr = (c) => ({ x0: c.x - c.r - RG(c), x1: c.x + c.r + RG(c), y0: c.y - c.r - RG(c), y1: c.y + c.r + RG(c) });
      if (rr(R[i][1], cr(b), 10) || rr(R[j][1], cr(a), 10)) {
        v += 10;
        if (dbg) console.log("ln", a.id, b.id);
      }
    }
  for (const [a, b] of edges) {
    const A = byId[a],
      B = byId[b];
    for (const [n, r] of R) {
      if (n.id !== b && segRect(A, B, r, 10)) {
        v += 10;
        if (dbg) console.log("edge-label", a, b, n.id);
      }
      if (n.id !== a && n.id !== b && segCircle(A, B, n, n.r + RG(n) + 8)) {
        v += 10;
        if (dbg) console.log("edge-node", a, b, n.id);
      }
    }
  }
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++) {
      const [a, b] = edges[i],
        [c, d] = edges[j];
      if (a === c || a === d || b === c || b === d) continue;
      const P = byId[a],
        Q = byId[b],
        S = byId[c],
        T = byId[d];
      const o = (p, q, r) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
      if (o(P, Q, S) !== o(P, Q, T) && o(S, T, P) !== o(S, T, Q)) v += 3;
    }
  return v;
}
// Search: fixed `you`, free others inside given regions. Returns best nodes.
export function layout(spec, edges, W, H, fs, seed = 1, tries = 40) {
  const rand = rng(seed);
  let best = null,
    bv = 1e9;
  const gauss = () => (rand() + rand() + rand() - 1.5) * 2;
  for (let k = 0; k < tries && bv > 0; k++) {
    const nodes = spec.map((s) => (s.fixed ? { ...s } : { ...s, x: s.box[0] + rand() * (s.box[2] - s.box[0]), y: s.box[1] + rand() * (s.box[3] - s.box[1]) }));
    let v = violations(nodes, edges, W, H, fs);
    for (let it = 0; it < 2500 && v > 0; it++) {
      const i = Math.floor(rand() * nodes.length);
      if (nodes[i].fixed) continue;
      const n = nodes[i],
        b = n.box;
      const nx = Math.min(b[2], Math.max(b[0], n.x + gauss() * 40)),
        ny = Math.min(b[3], Math.max(b[1], n.y + gauss() * 40));
      const old = [n.x, n.y];
      n.x = nx;
      n.y = ny;
      const v2 = violations(nodes, edges, W, H, fs);
      if (v2 <= v) v = v2;
      else {
        n.x = old[0];
        n.y = old[1];
      }
    }
    if (v < bv) {
      bv = v;
      best = nodes;
    }
  }
  return { nodes: best, v: bv };
}
const edgeLen = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export function svg({ nodes, edges, W, H, fs, ghosts = [], showYouLabel = true, subs = false }) {
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const col = (n) => CAT[n.cat];
  const ed = edges
    .map(([a, b, strong]) => {
      const A = byId[a],
        B = byId[b];
      return `<line x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}" stroke="${B.cat === "pet" ? "#9AA1B2" : CAT[B.cat]}" stroke-opacity="${strong ? 0.5 : 0.55}" stroke-width="${strong ? 4 : 3.5}" stroke-linecap="round"${strong ? "" : ' stroke-dasharray="1 10"'}/>`;
    })
    .join("");
  const gh = ghosts
    .map(
      ([x, y, r, a]) =>
        `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" stroke="rgba(17,18,23,.22)" stroke-width="3" stroke-dasharray="2 8" stroke-linecap="round"/>${a ? `<line x1="${a[0]}" y1="${a[1]}" x2="${x}" y2="${y}" stroke="rgba(17,18,23,.16)" stroke-width="3" stroke-dasharray="1 10" stroke-linecap="round"/>` : ""}`,
    )
    .join("");
  const defs = nodes.map((n, i) => `<clipPath id="c${i}"><circle cx="${n.x}" cy="${n.y}" r="${n.r}"/></clipPath>`).join("");
  const dots = nodes
    .map((n, i) => {
      const c = col(n),
        href = n.you ? `file://${SRC}/art/you.webp` : `file://${SRC}/art/${n.id}.webp`;
      const s = n.r * 2 * (n.you ? 1.12 : 1.12);
      const glow = n.isNew
        ? `<circle cx="${n.x}" cy="${n.y}" r="${n.r + RING + 12}" fill="${c}" opacity=".2"/><circle cx="${n.x}" cy="${n.y}" r="${n.r + RING + 4}" fill="${c}" opacity=".16"/>`
        : `<circle cx="${n.x}" cy="${n.y}" r="${n.r + RING}" fill="${c}" opacity=".13"/>`;
      const pip = n.isNew ? `<circle cx="${n.x + n.r * 0.78}" cy="${n.y - n.r * 0.78}" r="11" fill="#2F7EC0" stroke="#fff" stroke-width="3.5"/>` : "";
      const rc = rect(n, fs, nodes),
        ty = rc.y0 + fs * 0.9;
      const t =
        n.you && (n.noLabel || !showYouLabel)
          ? ""
          : `<text x="${n.x}" y="${ty}" text-anchor="middle" font-family="Inter" font-weight="${n.you || n.isNew ? 700 : 600}" font-size="${fs}" fill="#111217" stroke="#fff" stroke-width="7" stroke-linejoin="round" paint-order="stroke">${n.you ? "You" : NAMES[n.id]}</text>${subs && n.sub && SUBS[n.id] ? `<text x="${n.x}" y="${ty + fs * 0.88}" text-anchor="middle" font-family="Inter" font-weight="500" font-size="${fs * 0.7}" fill="#6B6F7B">${SUBS[n.id]}</text>` : ""}`;
      if (n.you)
        return `<circle cx="${n.x}" cy="${n.y}" r="${n.r + 30}" fill="url(#yglow)"/><circle cx="${n.x}" cy="${n.y}" r="${n.r}" fill="#fff"/><image href="${href}" x="${n.x - s / 2}" y="${n.y - s / 2 + n.r * 0.06}" width="${s}" height="${s}" clip-path="url(#c${i})" preserveAspectRatio="xMidYMid slice"/><circle cx="${n.x}" cy="${n.y}" r="${n.r + 3}" fill="none" stroke="url(#ygrad)" stroke-width="8"/>${t}`;
      return `${glow}<circle cx="${n.x}" cy="${n.y}" r="${n.r}" fill="${TINT[n.cat]}"/><image href="${href}" x="${n.x - s / 2}" y="${n.y - s / 2 + (n.you ? 0 : n.r * 0.04)}" width="${s}" height="${s}" clip-path="url(#c${i})" preserveAspectRatio="xMidYMid slice"/><circle cx="${n.x}" cy="${n.y}" r="${n.r + 2}" fill="none" stroke="${c}" stroke-opacity=".7" stroke-width="5"/>${pip}${t}`;
    })
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;display:block"><defs>${defs}<linearGradient id="ygrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2f7ec0"/><stop offset=".5" stop-color="#e8b7e2"/><stop offset="1" stop-color="#e5603e"/></linearGradient><radialGradient id="yglow"><stop offset=".55" stop-color="#e8b7e2" stop-opacity=".55"/><stop offset="1" stop-color="#e8b7e2" stop-opacity="0"/></radialGradient></defs>${gh}${ed}${dots}</svg>`;
}
export const CATS = IMG;
