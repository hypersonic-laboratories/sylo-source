import fs from "node:fs";
import { svg as graphSvg2 } from "./graph.mjs";

const GL = JSON.parse(fs.readFileSync(new URL("./graph-layouts.json", import.meta.url)));
const GL3 = JSON.parse(fs.readFileSync(new URL("./graph-layouts-r3.json", import.meta.url)));
const R3 = { on: false };
const GR = { subs: true };

import { ANIMALS, BA, BLOCK, HEADS, ORDER_F, ORDER_R2, ORDER_R3, RAW, SCREENS, SRC, SUBS, SUBS_F, SUBS_R2, SUBS_R3 } from "./data.mjs";

const F = (p) => "file://" + p;
const K = 0.026; // bezel ratio
const RATIO = 2796 / 1290;
const FACTOR = RATIO * (1 - 2 * K) + 2 * K; // phone outer height / outer width
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const head = (s, accent) => {
  const t = esc(s);
  const r = accent ? t.replace(/\[\[(.+?)\]\]/g, '<span class="acc">$1</span>') : t.replace(/\[\[(.+?)\]\]/g, "$1");
  return r.replace(/\|/g, "<br>");
};

export const css = (style) => `
@font-face{font-family:Inter;font-weight:400;src:url('${F(BA + "/inter-regular.ttf")}')}
@font-face{font-family:Inter;font-weight:500;src:url('${F(BA + "/inter-medium.ttf")}')}
@font-face{font-family:Inter;font-weight:600 900;src:url('${F(BA + "/inter-semibold.ttf")}')}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden}
body{background:${style === 2 ? "#0B0B0E" : style === 1 ? "#F6F7FB" : "#fff"};font-family:Inter,-apple-system,system-ui,sans-serif;-webkit-font-smoothing:antialiased;position:relative}
.cv{position:absolute;inset:0;overflow:hidden}
.cap{position:absolute;z-index:5}
.cap h1{font-weight:700;letter-spacing:-0.035em;line-height:1.03;text-wrap:balance}
.cap p{font-weight:500;letter-spacing:-0.012em;line-height:1.28;text-wrap:balance}
.grp{position:absolute;transform-origin:50% 50%}
.phone{position:absolute;left:0;top:0}
.phone .edge{position:absolute;inset:0}
.phone .bz{position:absolute}
.phone img.scr{position:absolute;display:block}
.pet{position:absolute;display:block;filter:drop-shadow(0 10px 14px rgba(20,20,40,.28))}
.chip{position:absolute;display:flex;align-items:center;white-space:nowrap;font-weight:600;letter-spacing:-0.02em;z-index:9}
.chip svg{flex:none}
.acc{background:linear-gradient(90deg,#5FA8E8 0%,#E8B7E2 52%,#FF8A63 100%);-webkit-background-clip:text;background-clip:text;color:transparent}
${
  style === 1
    ? `
.cv{background:linear-gradient(135deg,#EDF5FF 0%,#FBF0FB 52%,#FFF2EC 100%)}
.cap{left:0;right:0;text-align:center;color:#111217}
.cap p{color:#5D5D68}
.chip{background:rgba(255,255,255,.82);backdrop-filter:blur(30px);color:#111217;box-shadow:0 14px 40px rgba(40,50,90,.18),0 0 0 1.5px rgba(17,18,23,.06)}
`
    : style === 2
      ? `
.cv{background:#0B0B0E}
.cap{left:0;right:0;text-align:center;color:#fff}
.cap p{color:#B0B0B8}
.chip{background:rgba(32,32,40,.78);backdrop-filter:blur(30px);color:#F5F5F6;box-shadow:0 18px 50px rgba(0,0,0,.55),0 0 0 1.5px rgba(255,255,255,.14),inset 0 1px 0 rgba(255,255,255,.12)}
`
      : `
.cap{text-align:left}
.cap h1{letter-spacing:-0.04em;line-height:1.0}
.cap p{font-weight:600}
.chip{background:#fff;color:#111217;box-shadow:0 10px 0 rgba(0,0,0,.16)}
`
}`;

// phone: returns html for a phone with outer width P at (x,y) inside a positioned parent
export function phone(P, src, { glow = false, dark = false, x = 0, y = 0, rot = 0, z = 2, shadow = true, style = 1, mask = 0, fixLine = 0, zoom = null } = {}) {
  const H = P * FACTOR,
    b = P * K,
    sw = P - 2 * b,
    sh = sw * RATIO;
  const R = P * 0.135,
    r = R - b * 0.9;
  const edge =
    dark || style === 2 ? "linear-gradient(145deg,#5a5a64,#26262c 40%,#4a4a54 70%,#1d1d22)" : "linear-gradient(145deg,#f3f4f7,#aeb1b9 38%,#e6e8ed 62%,#9a9da6)";
  const shad = shadow
    ? style === 2
      ? `0 ${P * 0.05}px ${P * 0.14}px rgba(0,0,0,.65),0 0 ${P * 0.25}px rgba(95,168,232,.16)`
      : style === 3
        ? `0 ${P * 0.035}px 0 rgba(0,0,0,.14),0 ${P * 0.06}px ${P * 0.12}px rgba(0,0,0,.22)`
        : `0 ${P * 0.04}px ${P * 0.12}px rgba(40,50,100,.22),0 ${P * 0.008}px ${P * 0.02}px rgba(40,50,100,.12)`
    : "none";
  const bw = P * 0.006;
  const shad2 = glow ? `${shad},0 0 ${P * 0.18}px ${P * 0.02}px rgba(143,99,201,.65)` : shad;
  return `<div class="phone" style="left:${x}px;top:${y}px;width:${P}px;height:${H}px;z-index:${z};transform:rotate(${rot}deg);transform-origin:50% 50%">
   <div class="edge" style="border-radius:${R}px;background:${edge};box-shadow:${shad2}"></div>
   <div class="bz" style="left:${bw}px;top:${bw}px;right:${bw}px;bottom:${bw}px;border-radius:${R - bw}px;background:#050507"></div>
   ${zoom ? `<div style="position:absolute;left:${b}px;top:${b}px;width:${sw}px;height:${sh}px;border-radius:${r}px;overflow:hidden;background:#fff"><img src="${F(src)}" style="position:absolute;width:${sw * zoom.s}px;left:${zoom.x * sw}px;top:${zoom.y * sh}px"></div>` : `<img class="scr" src="${F(src)}" style="left:${b}px;top:${b}px;width:${sw}px;height:${sh}px;border-radius:${r}px">`}
   ${mask ? `<div style="position:absolute;left:${b}px;top:${b + (sh * 2745) / 2796}px;width:${sw}px;height:${(sh * 51) / 2796 + 1}px;background:${dark ? "#0B0B0C" : "#fff"};border-radius:0 0 ${r}px ${r}px"></div>` : ""}
   ${
     fixLine
       ? (
           () => {
             const u = sw / 1290,
               bg = dark ? "#26262B" : "#F1F2F6";
             return `<div style="position:absolute;left:${b + 43 * u}px;top:${b + 305 * u}px;width:${1054 * u}px;height:${200 * u}px;background:linear-gradient(180deg,transparent 0,${bg} ${28 * u}px);overflow:hidden"><div style="position:absolute;left:${49 * u}px;top:${87 * u}px;font-size:${47 * u}px;line-height:${61 * u}px;color:${dark ? "#E8E8EC" : "#26262B"};white-space:nowrap">I\u2019ll always ask before I pay for anything or<br>send anything in your name.</div></div><div style="position:absolute;left:${b + 563 * u}px;top:${b + 318 * u}px;width:${164 * u}px;height:${65 * u}px;border-radius:99px;background:${dark ? "#1C1C20" : "#fff"};border:${2 * u}px solid ${dark ? "rgba(255,255,255,.1)" : "rgba(17,18,23,.09)"};display:grid;place-items:center;font-weight:600;font-size:${30 * u}px;color:${dark ? "#F5F5F6" : "#111217"};box-shadow:0 ${4 * u}px ${14 * u}px rgba(0,0,0,.1)">${R3.on ? "Max" : "Sylo"}</div>`;
           }
         )()
       : ""
   }
   <div style="position:absolute;left:${P * -0.007}px;top:${H * 0.2}px;width:${P * 0.01}px;height:${H * 0.055}px;border-radius:3px;background:${edge}"></div>
   <div style="position:absolute;right:${P * -0.007}px;top:${H * 0.26}px;width:${P * 0.01}px;height:${H * 0.09}px;border-radius:3px;background:${edge}"></div>
  </div>`;
}
const outerH = (P) => P * FACTOR;
const pForH = (h) => h / FACTOR;

const pet = (name, mode, w, left, top, extra = "") =>
  `<img class="pet" src="${F(`${SRC}/creatures/${name}-${extra.includes("idle") ? "idle" : "wave"}.${mode}.png`)}" style="width:${w}px;left:${left}px;top:${top}px;${extra.replace("idle", "")}">`;

const check = (s, c1 = "#2F7EC0", c2 = "#8F63C9") =>
  `<svg width="${s}" height="${s}" viewBox="0 0 40 40"><defs><linearGradient id="g${s}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><circle cx="20" cy="20" r="20" fill="url(#g${s})"/><path d="M11.5 20.5l5.8 5.8 11.2-12" fill="none" stroke="#fff" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function glows(style, i, W, H) {
  if (style === 1) {
    const sets = [
      ["#BFE0F7", "#F3C6EE", "#FFD2C0"],
      ["#F3C6EE", "#BFE0F7", "#FFE3B8"],
      ["#FFD2C0", "#F3C6EE", "#BFE0F7"],
      ["#C9F0DD", "#BFE0F7", "#F3C6EE"],
    ][i % 4];
    return `<div class="cv" style="background:radial-gradient(60% 40% at 15% 8%,${sets[0]}88,transparent 70%),radial-gradient(55% 40% at 90% 45%,${sets[1]}99,transparent 70%),radial-gradient(70% 40% at 20% 100%,${sets[2]}88,transparent 70%)"></div>`;
  }
  if (style === 2) {
    const c = [
      ["#2F7EC0", "#8F63C9", "#F27855"],
      ["#8F63C9", "#2F7EC0", "#F27855"],
      ["#F27855", "#8F63C9", "#2F7EC0"],
      ["#2F7EC0", "#E8B7E2", "#8F63C9"],
    ][i % 4];
    return `<div class="cv" style="background:radial-gradient(55% 32% at 50% 38%,${c[0]}55,transparent 72%),radial-gradient(50% 30% at 12% 72%,${c[1]}40,transparent 70%),radial-gradient(55% 30% at 95% 98%,${c[2]}44,transparent 70%)"></div>`;
  }
  const B = BLOCK[i % 8];
  const u = W / 1290;
  const dots = [
    [0.86, 0.04, 70],
    [0.1, 0.5, 44],
    [0.92, 0.7, 54],
    [0.06, 0.9, 80],
  ]
    .map(
      ([a, b2, s]) =>
        `<div style="position:absolute;left:${a * W}px;top:${b2 * H}px;width:${s * u}px;height:${s * u}px;border-radius:50%;background:${B.deco}"></div>`,
    )
    .join("");
  return `<div class="cv" style="background:${B.bg}"></div><div class="cv"><div style="position:absolute;left:${W * 0.5 - W * 0.62}px;top:${H * 0.33}px;width:${W * 1.24}px;height:${W * 1.24}px;border-radius:50%;background:${B.deco}"></div>${dots}</div>`;
}

// ---------- callout cards (pop-outs), em-based so they scale with the phone ----------
const TH = {
  light: {
    card: "#fff",
    fg: "#111217",
    fg2: "#5D5D68",
    sunk: "#F1F2F6",
    line: "rgba(17,18,23,.09)",
    pill: "#111217",
    pillfg: "#fff",
    accent: "#2F7EC0",
    coral: "#BA4628",
  },
  dark: {
    card: "#1C1C20",
    fg: "#F5F5F6",
    fg2: "#B0B0B8",
    sunk: "#2A2A30",
    line: "rgba(255,255,255,.12)",
    pill: "#F2F2F3",
    pillfg: "#111217",
    accent: "#5FA8E8",
    coral: "#FF8A63",
  },
};
const I = (p, c = "currentColor", w = 2) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" style="width:100%;height:100%">${p}</svg>`;
const ICON = {
  ad: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M8 15l2-6 2 6M8.8 13h2.4M15 9v6"/><path d="M4 20L20 4"/>',
  sold: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.3"/><path d="M4 20L20 4"/>',
  ai: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M4 20L20 4"/>',
  key: '<circle cx="8" cy="12" r="4"/><path d="M12 12h9M18 12v4M15 12v3"/>',
  bell: '<path d="M6 17V11a6 6 0 0112 0v6l1.5 2h-15z"/><path d="M10 21h4"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  rec: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
  cards: '<rect x="4" y="7" width="13" height="11" rx="2"/><path d="M8 4h11a1 1 0 011 1v10"/>',
};
const badge = (n, bg, fg = "#fff", size = 2.1) =>
  `<div style="width:${size}em;height:${size}em;border-radius:${size * 0.3}em;background:${bg};color:${fg};padding:${size * 0.24}em;flex:none">${I(ICON[n])}</div>`;

const FS = { v: 1 };
function coShell(m, style, P, extra = "") {
  const t = TH[m];
  extra = extra.replace(/font-size:([\d.]+)px/g, (_, n) => `font-size:${n * FS.v}px`);
  const shadow =
    style === 3
      ? "0 0.35em 0 rgba(0,0,0,.18),0 1em 2em rgba(0,0,0,.18)"
      : m === "dark"
        ? "0 1.6em 3.4em rgba(0,0,0,.7),0 0 0 1px rgba(255,255,255,.1)"
        : "0 1.6em 3.6em rgba(30,40,90,.26),0 0.15em 0.5em rgba(30,40,90,.12),0 0 0 1px rgba(17,18,23,.05)";
  return `position:absolute;z-index:8;font-size:${P * 0.039 * FS.v}px;color:${t.fg};background:${t.card};border-radius:1.1em;box-shadow:${shadow};${extra}`;
}
const pill = (t, txt, solid) =>
  `<span style="display:inline-block;font-weight:600;font-size:.9em;padding:.55em 1.2em;border-radius:99px;background:${solid ? t.pill : t.sunk};color:${solid ? t.pillfg : t.fg}">${txt}</span>`;

function graphSvg(m, grow) {
  const t = TH[m];
  const nodes = [
    ["You", 300, 200, 17, "#2F7EC0"],
    ["Maya", 440, 150, 12, "#E5603E"],
    ["Sam", 175, 130, 11, "#8F63C9"],
    ["Pepper", 188, 285, 11, "#F5A524"],
    ["Lisbon", 455, 285, 11, "#3FB67F"],
    ["Montreal", 330, 60, 10, "#6DBBE5"],
    ["Casa Lume", 80, 215, 9, "#E8B7E2"],
    ["Cello", 535, 70, 8, "#E5603E"],
    ["Dan", 85, 85, 8, "#8F63C9"],
  ];
  const edges = [
    [0, 1],
    [0, 2],
    [0, 3],
    [0, 4],
    [0, 5],
    [2, 6],
    [2, 8],
    [1, 7],
    [3, 6],
    [4, 1],
  ];
  const lines = edges
    .map(
      ([a, b]) =>
        `<line x1="${nodes[a][1]}" y1="${nodes[a][2]}" x2="${nodes[b][1]}" y2="${nodes[b][2]}" stroke="${m === "dark" ? "rgba(255,255,255,.22)" : "rgba(17,18,23,.18)"}" stroke-width="2"/>`,
    )
    .join("");
  const dots = nodes
    .map(
      ([n, x, y, r, c]) =>
        `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/><text x="${x}" y="${y + r + 26}" text-anchor="middle" font-family="Inter" font-weight="${r > 10 ? 600 : 500}" font-size="${r > 15 ? 30 : 25}" fill="${t.fg}">${n}</text>`,
    )
    .join("");
  let extra = "";
  if (grow) {
    const nn = [
      ["Aisle seat", 372, 252, 9, "#2F7EC0", 0],
      ["Vegan", 250, 255, 9, "#3FB67F", 0],
      ["Marathon", 120, 160, 9, "#E5603E", 2],
      ["Oat milk", 510, 175, 9, "#E8B7E2", 1],
      ["Mom", 245, 25, 9, "#8F63C9", 0],
      ["Trip Oct", 555, 270, 9, "#F5A524", 4],
    ];
    const par = [0, 0, 6, 1, 5, 4];
    const stroke = m === "dark" ? "rgba(255,255,255,.3)" : "rgba(17,18,23,.26)";
    extra =
      nn
        .map(([n, x, y, r, c], i) => {
          const p = i === 2 ? nodes[6] : i === 3 ? nodes[1] : i === 4 ? nodes[5] : i === 5 ? nodes[4] : nodes[0];
          return `<line x1="${p[1]}" y1="${p[2]}" x2="${x}" y2="${y}" stroke="${stroke}" stroke-width="2" stroke-dasharray="6 6"/>`;
        })
        .join("") +
      nn
        .map(
          ([n, x, y, r, c]) =>
            `<circle cx="${x}" cy="${y}" r="${r + 11}" fill="${c}" opacity=".22"/><circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/><circle cx="${x}" cy="${y}" r="${r + 5}" fill="none" stroke="${c}" stroke-width="2.5"/><text x="${x}" y="${y + r + 30}" text-anchor="middle" font-family="Inter" font-weight="600" font-size="25" fill="${t.fg}">${n}</text>`,
        )
        .join("");
  }
  return `<svg viewBox="0 0 600 340" style="width:100%;display:block">${lines}${extra}${dots}</svg>`;
}

function growSvg(m) {
  const t = TH[m];
  const base = [
    ["You", 300, 175, 17, "#2F7EC0"],
    ["Maya", 500, 105, 12, "#E5603E"],
    ["Sam", 110, 105, 11, "#8F63C9"],
    ["Pepper", 130, 285, 11, "#F5A524"],
    ["Lisbon", 480, 285, 11, "#3FB67F"],
  ];
  const nw = [
    ["Aisle seat", 300, 285, 10, "#2F7EC0", 0],
    ["Vegan", 300, 45, 10, "#3FB67F", 0],
    ["Marathon", 85, 200, 10, "#E5603E", 2],
    ["Oat milk", 540, 205, 10, "#E8B7E2", 1],
  ];
  const ln = (a, b, d) =>
    `<line x1="${a[1]}" y1="${a[2]}" x2="${b[1]}" y2="${b[2]}" stroke="${m === "dark" ? "rgba(255,255,255,.26)" : "rgba(17,18,23,.22)"}" stroke-width="2"${d ? ' stroke-dasharray="6 6"' : ""}/>`;
  const lines =
    [
      [0, 1],
      [0, 2],
      [0, 3],
      [0, 4],
      [1, 4],
    ]
      .map(([a, b]) => ln(base[a], base[b]))
      .join("") + nw.map((n) => ln(base[n[5]], n, 1)).join("");
  const lab = (n, x, y, r, w) =>
    `<text x="${x}" y="${y + r + 29}" text-anchor="middle" font-family="Inter" font-weight="${w}" font-size="26" fill="${t.fg}">${n}</text>`;
  const dots =
    base.map(([n, x, y, r, c]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/>${lab(n, x, y, r, 600)}`).join("") +
    nw
      .map(
        ([n, x, y, r, c]) =>
          `<circle cx="${x}" cy="${y}" r="${r + 11}" fill="${c}" opacity=".22"/><circle cx="${x}" cy="${y}" r="${r}" fill="${c}"/><circle cx="${x}" cy="${y}" r="${r + 5}" fill="none" stroke="${c}" stroke-width="2.5"/>${lab(n, x, y, r, 700)}`,
      )
      .join("");
  return `<svg viewBox="0 0 600 350" style="width:100%;display:block">${lines}${dots}</svg>`;
}

function callouts(idx, m, style, P, Ph, big, r2) {
  const t = TH[m];
  if (r2 && R2C[idx]) return R2C[idx](m, style, P, Ph, t);
  if (R3.on && R3C[idx]) return R3C[idx](m, style, P, Ph, t);
  const r3mask =
    false && R3.on && idx === 5
      ? `<div style="position:absolute;z-index:2;left:${P * 0.026}px;width:${P * 0.948}px;top:${0.118 * Ph}px;height:${0.8 * Ph}px;background:#F6F7FB"></div>`
      : "";
  if (idx === 1) {
    return `<div style="${coShell(m, style, P, `left:${-0.03 * P}px;top:${(r2 ? 0.14 : 0.115) * Ph}px;width:${1.06 * P}px;padding:1em 1.1em .6em`)}">
      <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:.1em"><b style="font-size:1.1em;letter-spacing:-.02em;white-space:nowrap">Your people and places</b><span style="color:${t.fg2};font-size:.72em;white-space:nowrap">58 facts, 22 pages</span></div>${r2 ? graph2(m) : graphSvg(m)}</div>
     ${
       big
         ? `<div style="${coShell(m, style, P, `left:${0.04 * P}px;top:${(r2 ? 0.14 : 0.115) * Ph + (r2 ? 0.84 : 0.86) * P}px;width:${0.98 * P}px;padding:1.1em 1.2em 1.15em;font-size:${P * 0.042}px`)}">
       <div style="display:flex;gap:.9em;align-items:center">${badge("chat", "linear-gradient(135deg,#2F7EC0,#8F63C9)", "#fff", 2.4)}<div><div style="font-weight:700;font-size:1.3em;letter-spacing:-.02em;line-height:1.15">Prefers aisle seats</div><div style="color:${t.fg2};font-size:.86em;margin-top:.15em">From your chat, Aug 14</div></div></div>
       <div style="display:flex;gap:.5em;margin-top:1em">${[
         ["Keep", 1],
         ["Fix", 0],
         ["Delete", 2],
       ]
         .map(
           ([x, k]) =>
             `<span style="flex:1;text-align:center;font-weight:700;font-size:1.05em;padding:.7em 0;border-radius:99px;${k === 1 ? `background:${t.pill};color:${t.pillfg}` : k === 2 ? `background:${m === "dark" ? "#3a1d1d" : "#FDE8E6"};color:${m === "dark" ? "#FF8A80" : "#C2332E"}` : `background:${t.sunk};color:${t.fg}`}">${x}</span>`,
         )
         .join("")}</div></div>`
         : `<div style="${coShell(m, style, P, `left:${0.2 * P}px;top:${0.115 * Ph + 0.74 * P}px;width:${0.86 * P}px;padding:1em 1.1em`)}">
       <div style="display:flex;gap:.9em;align-items:center">${badge("chat", "linear-gradient(135deg,#2F7EC0,#8F63C9)")}<div><div style="font-weight:700;font-size:1.3em;letter-spacing:-.02em;line-height:1.15">Prefers aisle seats</div><div style="color:${t.fg2};font-size:.88em;margin-top:.15em">From your chat, Aug 14</div></div></div>
       <div style="display:flex;gap:.5em;margin-top:.9em">${pill(t, "Keep", 1)}${pill(t, "Fix")}${pill(t, "Delete")}</div></div>`
     }`;
  }
  if (idx === 8) {
    return `<div style="${coShell(m, style, P, `left:${-0.03 * P}px;top:${0.6 * Ph}px;width:${1.06 * P}px;padding:1em 1.1em .5em`)}">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:.1em"><b style="font-size:1.25em;letter-spacing:-.02em">Mepedia, filling in</b><span style="background:linear-gradient(135deg,#2F7EC0,#8F63C9);color:#fff;font-weight:700;font-size:.82em;padding:.3em .8em;border-radius:99px">+142 facts</span></div>${growSvg(m)}</div>`;
  }
  if (idx === 3) {
    return `<div style="${coShell(m, style, P, `left:${-0.04 * P}px;top:${(r2 ? 0.14 : 0.118) * Ph}px;width:${1.08 * P}px;padding:1.2em 1.3em 1.15em`)}">
      <div style="display:flex;gap:.9em;align-items:center">${badge("bell", "linear-gradient(135deg,#E5603E,#F5A524)", "#fff", 2.5)}<div style="font-size:.8em;letter-spacing:.14em;font-weight:700;color:${t.coral}">HEADS UP</div></div>
      <div style="font-weight:700;font-size:1.75em;line-height:1.12;letter-spacing:-.03em;margin:.5em 0 .35em">Your LinguaPlus trial charges tomorrow</div>
      <div style="color:${t.fg2};font-size:1.02em;line-height:1.35">$12.99 on Nov 3. Want me to cancel it before then?</div>
      <div style="display:flex;gap:.6em;margin-top:1em">${pill(t, "Cancel it", 1)}${pill(t, "Keep it")}</div></div>
     <div style="${coShell(m, style, P, `left:${-0.04 * P}px;top:${(r2 ? 0.49 : 0.468) * Ph}px;width:${1.08 * P}px;padding:1em 1.2em 1.1em;font-size:${P * 0.036}px`)}">
       <div style="display:flex;gap:.8em;align-items:center">${badge("up", "#F5A524")}<div style="font-weight:700;font-size:1.35em;line-height:1.15;letter-spacing:-.02em">StreamBox is going up $3</div></div>
       <div style="color:${t.fg2};font-size:1em;line-height:1.35;margin:.7em 0 .8em">Your plan moves from $17.99 to $20.99 a month on Dec 1. The cheaper plan with ads is $8.99.</div>
       <div style="display:flex;gap:.6em">${pill(t, "Switch plan", 1)}${pill(t, "Discuss")}</div></div>`;
  }
  if (idx === 5) {
    const rows = [
      ["ad", "No ads"],
      ["sold", "Never sold"],
      ["ai", "Never trains AI"],
      ["key", "Encrypted with your keys"],
    ];
    return (
      r3mask +
      `<div style="${coShell(m, style, P, `left:${0.0 * P}px;top:${(r2 ? 0.21 : 0.3 - (big ? 0.064 : 0)) * Ph}px;width:${1.0 * P}px;padding:.6em 1.2em;font-size:${P * 0.042}px`)}">
      ${rows.map(([i, tx], k) => `<div style="display:flex;align-items:center;gap:.8em;padding:.8em 0;${k ? `border-top:1px solid ${t.line}` : ""}">${badge(i, ["#2F7EC0", "#8F63C9", "#E5603E", "#3FB67F"][k], "#fff", 2.3)}<div style="font-weight:700;font-size:1.22em;letter-spacing:-.025em;flex:1;line-height:1.15">${tx}</div><div style="width:1.5em;height:1.5em;border-radius:50%;background:#3FB67F;color:#fff;padding:.28em;flex:none">${I(ICON.check, "#fff", 3)}</div></div>`).join("")}</div>`
    );
  }
  if (idx === 6 && big) {
    const lv = [
      ["Conservative", "Asks before every step."],
      ["Proactive", "Gets on with it. Paying needs your yes."],
      ["Transcendence", "Handles routine tasks for you."],
    ];
    return `<div style="${coShell(m, style, P, `left:${-0.04 * P}px;top:${(r2 ? 0.315 : 0.12) * Ph}px;width:${1.08 * P}px;padding:1.1em 1.1em 1.2em;font-size:${P * 0.043}px`)}">
      <div style="font-weight:700;font-size:1.45em;letter-spacing:-.03em;line-height:1.12;margin-bottom:.8em">How much ${R3.on ? "Max" : "your Sylo"} does alone</div>
      ${lv.map(([a, b], k) => `<div style="display:flex;align-items:center;gap:.8em;padding:.85em .95em;border-radius:1em;margin-top:.5em;${k === 1 ? `background:${t.pill};color:${t.pillfg}` : `background:${t.sunk};color:${t.fg}`}"><div style="flex:1"><div style="font-weight:700;font-size:1.25em;letter-spacing:-.02em;line-height:1.1">${a}</div><div style="font-size:.9em;margin-top:.25em;opacity:${k === 1 ? 0.85 : 0.7}">${b}</div></div>${k === 1 ? `<div style="width:1.7em;height:1.7em;border-radius:50%;background:#3FB67F;color:#fff;padding:.32em;flex:none">${I(ICON.check, "#fff", 3)}</div>` : `<div style="width:1.5em;height:1.5em;border-radius:50%;border:.15em solid ${t.fg2};opacity:.5;flex:none"></div>`}</div>`).join("")}</div>
     <div style="${coShell(m, style, P, `left:${0.2 * P}px;top:${(r2 ? 0.83 : 0.84) * Ph}px;padding:.85em 1.6em .85em 1.2em;border-radius:99px;display:flex;align-items:center;gap:.6em;font-size:${P * 0.05}px;background:${m === "dark" ? "#3a1d1d" : "#FDE8E6"};color:${m === "dark" ? "#FF8A80" : "#C2332E"};font-weight:700`)}"><div style="width:1.4em;height:1.4em">${I(ICON.trash, "currentColor", 2.2)}</div>Hold to forget</div>`;
  }
  if (idx === 6) {
    const on = (txt, sel) =>
      `<div style="flex:1;text-align:center;padding:.65em 0;border-radius:.75em;font-weight:600;font-size:.82em;${sel ? `background:${t.pill};color:${t.pillfg}` : `color:${t.fg2}`}">${txt}</div>`;
    return `<div style="${coShell(m, style, P, `left:${-0.03 * P}px;top:${0.2 * Ph}px;width:${1.06 * P}px;padding:1.2em 1.2em 1.1em`)}">
      <div style="font-weight:700;font-size:1.55em;letter-spacing:-.03em;line-height:1.12">How much ${R3.on ? "Max" : "your Sylo"} does alone</div>
      <div style="color:${t.fg2};font-size:.98em;line-height:1.35;margin:.5em 0 .9em">Pick how far your Sylo goes before asking you.</div>
      <div style="display:flex;background:${t.sunk};border-radius:1em;padding:.25em">${on("Conservative")}${on("Proactive", 1)}${on("Transcendence")}</div>
      <div style="color:${t.fg2};font-size:.95em;line-height:1.35;margin-top:.9em">Gets on with it. Sending or paying still needs your yes.</div></div>
     <div style="${coShell(m, style, P, `left:${0.05 * P}px;top:${0.2 * Ph + 0.68 * P}px;padding:.8em 1.4em .8em 1em;border-radius:99px;display:flex;align-items:center;gap:.6em;font-size:${P * 0.046}px;background:${m === "dark" ? "#3a1d1d" : "#FDE8E6"};color:${m === "dark" ? "#FF8A80" : "#C2332E"};font-weight:700`)}"><div style="width:1.4em;height:1.4em">${I(ICON.trash, "currentColor", 2.2)}</div>Hold to forget</div>`;
  }
  if (idx === 7) {
    const tileRow = (n, bg, name, sub) =>
      `<div style="flex:1;background:${t.sunk};border-radius:1em;padding:.8em"><div style="display:flex;gap:.6em;align-items:center">${badge(n, bg, "#fff", 1.9)}<div style="font-weight:700;font-size:1.02em;line-height:1.1">${name}</div></div><div style="color:${t.fg2};font-size:.78em;margin:.5em 0 .7em;line-height:1.3">${sub}</div><div style="text-align:center">${pill(t, "Remix", 1)}</div></div>`;
    return `<div style="${coShell(m, style, P, `left:${0.04 * P}px;top:${0.62 * Ph}px;width:${1.0 * P}px;padding:1em 1.1em 1.1em;font-size:${P * 0.04}px`)}">
      <div style="font-weight:700;font-size:1.3em;letter-spacing:-.02em;margin-bottom:.15em">Apps people made</div><div style="color:${t.fg2};font-size:.88em;margin-bottom:.8em">Remix one and it becomes yours.</div>
      <div style="display:flex;gap:.7em">${tileRow("rec", "linear-gradient(135deg,#E5603E,#E8B7E2)", "Recorder", "Record and keep what was said")}${tileRow("cards", "linear-gradient(135deg,#2F7EC0,#3FB67F)", "Study Cards", "Flashcards for your classes")}</div></div>`;
  }
  return "";
}
const ICONS_OK = true;

export function frameHtml({ style, variant, idx: pos, target, subOverride = null, graphSubs = true }) {
  GR.subs = graphSubs;
  const isF = variant === "F",
    isR2 = variant === "R2",
    isR3 = variant === "R3";
  R3.on = isR3;
  const idx = isF ? ORDER_F[pos] : isR2 ? ORDER_R2[pos] : isR3 ? ORDER_R3[pos] : pos;
  const play = target === "play";
  const W = play ? 1080 : 1290,
    H = play ? 2160 : 2796;
  const dark = style === 2;
  const mode = dark ? "dark" : "light";
  const custom = { 0: "hero", 7: "boulder-chat", 8: "import" };
  const scrPath = (n) => (n in custom ? `${SRC}/screens/${custom[n]}-${mode}.png` : `${RAW}/${SCREENS[n]}-${mode}.png`);
  const R3src = { 0: "r3-hero", 3: "r3-money", 6: "r3-autonomy", 2: "r3-flight", 4: "r3-customize", 5: "r3-privacy", 7: "r3-habit-chat", 8: "r3-import" };
  const R2src = { 0: "r2-hero", 1: "r2-mepedia", 2: "r2-flight", 5: "r2-privacy", 3: "r2-money", 6: "r2-autonomy", 7: "r2-boulder", 8: "r2-import" };
  const scr = isR2 ? `${SRC}/screens/${R2src[idx]}-light.png` : isR3 && R3src[idx] ? `${SRC}/screens/${R3src[idx]}-light.png` : scrPath(idx);
  FS.v = isR2 ? 1.12 : 1;
  const B = BLOCK[idx % 8];
  const raw = HEADS[variant][pos];
  const sub = subOverride ? subOverride : isF ? SUBS_F[pos] : isR2 ? SUBS_R2[pos] : isR3 ? SUBS_R3[pos] : SUBS[pos];
  const padX = play ? 64 : 96;
  const capTop = play ? 58 : style === 3 ? 124 : 130;
  const hMax = isR3 ? (play ? 108 : 130) : play ? 100 : style === 3 ? 154 : 146;
  const subPx = isR3 ? (play ? 43 : 52) : play ? 38 : style === 3 ? 62 : 56;
  const maxCapBottom = play ? H * 0.2 - 6 : 9999;
  const maxLines = raw.includes("|") ? 3 : 2;
  const capColor = style === 3 ? `color:${B.fg}` : "";
  const subColor = style === 3 ? `color:${B.sub}` : "";
  let body = glows(style, idx, W, H);

  const lineup = idx === 4,
    two = (idx === 6 && !isF && !isR2 && !isR3) || (idx === 7 && !isR2 && !isR3),
    hero = idx === 0 && style !== 3 && !isR2 && !isR3;
  let top, avail;
  if (style === 3) {
    top = play ? 600 : 930;
    avail = play ? H - top + 40 : H - top - 30;
    if (lineup) {
      top += play ? 80 : 90;
      avail -= play ? 80 : 90;
    }
  } else {
    top = play ? 470 : 660;
    avail = H - top + (play ? 10 : 14);
    if (lineup) {
      top += play ? 175 : 205;
      avail -= play ? 175 : 205;
    }
  }
  if (hero) {
    const t2 = play ? 690 : 980;
    avail -= t2 - top;
    top = t2;
  }
  if (idx === 0 && style === 3) {
    /* peek variant keeps default */
  }
  let P = pForH(avail);
  P = Math.min(P, play ? 840 : 1040);
  if (two) {
    P = Math.min(P, W * 0.62);
  }
  const tilt = style === 3 ? (idx % 2 === 0 ? 4 : -4) : 0;
  let gx = (W - P) / 2;
  if (two) gx = (W - P * 1.4) / 2 + P * 0.02;
  const Ph = outerH(P);
  let inner = "";
  const petImg = (n, w, l, t2, ex = "wave", extra = "") =>
    `<img class="pet" src="${F(`${SRC}/creatures/${n}-${ex}.${mode}.png`)}" style="width:${w}px;left:${l}px;top:${t2}px;${extra}">`;
  const peek = (n, w, l, visible, ex, extra) => petImg(n, w, l, -(visible + 0.14 * w), ex, extra);

  if (lineup) {
    const w = P / 2.45,
      step = (P - w * 0.9) / 3;
    ["hedgehog", "fox", "bunny", "owl"].forEach((a, i) => {
      inner += peek(a, w, i * step - w * 0.05, w * (play ? 0.5 : 0.6) * (i % 2 ? 0.94 : 1), "idle");
    });
  } else if (hero) {
    // large, proud hedgehog sitting on the phone's top edge, with a contact shadow
    const w = P * (play ? 0.5 : 0.54),
      l = P * 0.44,
      feet = 0.865 * w;
    inner += `<div style="position:absolute;left:${l + w * 0.12}px;top:${-w * 0.07}px;width:${w * 0.76}px;height:${w * 0.13}px;border-radius:50%;background:radial-gradient(closest-side,rgba(0,0,0,${dark ? 0.6 : 0.34}),transparent);z-index:3"></div>`;
    inner += petImg("hedgehog", w, l, -feet, "wave", "z-index:4;filter:drop-shadow(0 6px 10px rgba(20,20,40,.25))");
  } else if (style === 3) {
    const w = P * (play ? 0.46 : 0.42);
    inner += peek(B.pet === "all" ? "hedgehog" : B.pet, w, P * 0.56, w * 0.74, "wave");
  } else if (false && [2, 5, 7].includes(idx)) {
    const a = { 2: "fox", 5: "owl", 7: "bunny", 8: "hedgehog" }[idx];
    const w = P * 0.3,
      l = idx === 5 ? P * 0.1 : P * 0.62;
    inner += peek(a, w, l, w * 0.42, "wave");
  }

  if (two) {
    const P2 = P * 0.82;
    const [mainSrc, secSrc] =
      idx === 6
        ? [scr, `${RAW}/mepedia-forget-line-${mode}.png`]
        : isR3
          ? [scr, `${SRC}/screens/r3-habit-app-light.png`]
          : [scrPath(7), `${SRC}/screens/boulder-app-${dark ? "light" : mode}.png`];
    const sec = phone(P2, secSrc, { dark, x: P * 0.5, y: P * 0.2, rot: 4, z: 1, style, glow: idx === 7 && dark });
    inner += sec + phone(P, mainSrc, { dark, x: 0, y: 0, rot: idx === 6 ? -1 : 0, z: 2, style });
  } else {
    inner += phone(P, scr, { dark, style, mask: !isR2 && (idx === 1 || (idx === 3 && !isR3)), fixLine: !isR2 && !isR3 && idx === 2 });
  }
  inner += callouts(idx, mode, style, P, Ph, isF || isR2 || isR3, isR2);
  if (style === 2 && idx === 7)
    body += `<div class="cv" style="background:radial-gradient(48% 30% at 62% 62%,rgba(143,99,201,.55),transparent 72%),radial-gradient(40% 24% at 30% 45%,rgba(47,126,192,.5),transparent 72%)"></div>`;
  body += `<div class="grp" style="left:${gx}px;top:${top}px;width:${P}px;height:${Ph}px;transform:rotate(${tilt}deg)">${inner}</div>`;

  const zt = play ? 30 : 40;
  const zb = (lineup ? top - (P / 2.45) * (play ? 0.5 : 0.6) : top) - (play ? 30 : 40);
  const r3cap = isR3 ? `top:${zt}px;height:${zb - zt}px;display:flex;flex-direction:column;justify-content:center;` : `top:${capTop}px;`;
  const subHtml = esc(sub).replace(/\|/g, "<br>");
  body += `<div class="cap" id="cap" style="${r3cap}${style === 3 ? `left:${padX}px;right:${padX}px;` : `padding:0 ${padX}px;`}${capColor}">
     <h1 id="h" style="font-size:${hMax}px">${head(raw, style === 2)}</h1>
     <p id="sp" style="${isR3 ? `margin-left:-${play ? 32 : 46}px;margin-right:-${play ? 32 : 46}px;` : ""}${isR3 && sub.includes("|") ? "white-space:nowrap;" : ""}font-size:${subPx}px;margin-top:${isR3 ? (play ? 18 : 26) : play ? 12 : 24}px;${subColor}">${subHtml}</p></div>`;

  const fit = `<script>
  document.fonts.load('700 40px Inter').then(()=>document.fonts.load('500 40px Inter')).then(()=>document.fonts.ready).then(()=>{
  const h=document.getElementById('h'),cap=document.getElementById('cap'),sp=document.getElementById('sp');let f=${hMax},sf=${subPx};
  const lh=${style === 3 ? 1.0 : 1.03};
  const lc=()=>Math.round(h.getBoundingClientRect().height/(f*lh));
  const sl=()=>Math.round(sp.getBoundingClientRect().height/(sf*1.28));
  if(!${isR3})while((lc()>${maxLines}||cap.getBoundingClientRect().bottom>${maxCapBottom})&&f>40){f-=2;h.style.fontSize=f+'px'}
  if(${isR3})while((sl()>2||sp.scrollWidth>sp.clientWidth+1)&&sf>20){sf-=1;sp.style.fontSize=sf+'px'}
  const hb=h.getBoundingClientRect(),sb=sp.getBoundingClientRect();
  document.title=JSON.stringify({f,lines:lc(),sf,subLines:sl(),hTop:Math.round(hb.top),bottom:Math.round(sb.bottom),capH:Math.round(cap.getBoundingClientRect().height)});});
  </script>`;
  return { W, H, html: `<!doctype html><html><head><meta charset="utf-8"><style>${css(style)}</style></head><body>${body}${fit}</body></html>` };
}

// ---------- R2 pop-outs ----------
const R2C = {
  1: (m, style, P, Ph, t) => `<div style="${coShell(m, style, P, `left:${-0.03 * P}px;top:${0.14 * Ph}px;width:${1.06 * P}px;padding:1em 1.1em .5em`)}">
      <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:.1em"><b style="font-size:1.2em;letter-spacing:-.02em">Your people and places</b><span style="color:${t.fg2};font-size:.8em">58 facts</span></div>${graphSvg2(GL.f2)}</div>
     <div style="${coShell(m, style, P, `left:${0.02 * P}px;top:${0.6 * Ph}px;width:${0.98 * P}px;padding:1.1em 1.2em 1.15em;font-size:${P * 0.042}px`)}">
       <div style="display:flex;gap:.9em;align-items:center">${badge("chat", "linear-gradient(135deg,#2F7EC0,#8F63C9)", "#fff", 2.4)}<div><div style="font-weight:700;font-size:1.3em;letter-spacing:-.02em;line-height:1.15">Prefers aisle seats</div><div style="color:${t.fg2};font-size:.86em;margin-top:.15em">From your chat, Aug 14</div></div></div>
       <div style="display:flex;gap:.6em;margin-top:1em">${[
         ["Edit", 0],
         ["Delete", 2],
       ]
         .map(
           ([x, k]) =>
             `<span style="flex:1;text-align:center;font-weight:700;font-size:1.1em;padding:.75em 0;border-radius:99px;${k === 2 ? "background:#FDE8E6;color:#C2332E" : `background:${t.sunk};color:${t.fg}`}">${x}</span>`,
         )
         .join("")}</div></div>`,
  8: (
    m,
    style,
    P,
    Ph,
    t,
  ) => `<div style="${coShell(m, style, P, `left:${-0.05 * P}px;top:${0.2 * Ph}px;width:${1.1 * P}px;padding:.7em 1em .8em;font-size:${P * 0.036}px`)}">
    <div style="display:flex;align-items:center;justify-content:space-between"><b style="font-size:1.3em;letter-spacing:-.025em">Mepedia, filling in</b><span style="background:linear-gradient(135deg,#2F7EC0,#8F63C9);color:#fff;font-weight:700;font-size:.95em;padding:.25em .8em;border-radius:99px">+142</span></div>${graphSvg2(GL.f8)}
    <div style="height:.45em;border-radius:9px;background:${t.line};margin-top:.3em"><div style="width:62%;height:.45em;border-radius:9px;background:linear-gradient(90deg,#2A70B8,#8F63C9)"></div></div></div>`,
  7: (m, style, P, Ph, t) => {
    const bub = (txt, me) =>
      `<div style="${me ? `margin-left:auto;background:#2A70B8;color:#fff;border-radius:1.1em 1.1em .3em 1.1em` : `background:${t.sunk};color:${t.fg};border-radius:1.1em 1.1em 1.1em .3em`};max-width:${me ? 88 : 100}%;padding:.65em .95em;line-height:1.28;font-weight:500">${txt}</div>`;
    return `<div style="${coShell(m, style, P, `left:${-0.05 * P}px;top:${-0.018 * Ph}px;width:${1.1 * P}px;padding:.8em .85em .9em;font-size:${P * 0.043}px;display:flex;flex-direction:column;gap:.5em`)}">${bub("Make me a tracker for my bouldering sessions", 1)}${bub("Done. Built around the gyms you climb at.", 0)}</div>`;
  },
};

// R3 pop-out system: one shared token (radius, border, shadow), centred on the phone, width = screen inner width minus 4% margin each side, fully inside the screen.
const POPT = (m, P) => ({
  r: P * 0.05,
  bd: "1px solid " + (m === "dark" ? "rgba(255,255,255,.12)" : "rgba(17,18,23,.07)"),
  sh: `0 ${P * 0.035}px ${P * 0.09}px rgba(30,40,90,.2),0 ${P * 0.006}px ${P * 0.016}px rgba(30,40,90,.1)`,
});
const popBox = (m, P, extra, inner) => {
  const t = TH[m],
    k = POPT(m, P);
  return `<div style="position:relative;width:100%;background:${t.card};color:${t.fg};border-radius:${k.r}px;border:${k.bd};box-shadow:${k.sh};${extra}">${inner}</div>`;
};
// stack: top in px (relative to phone group), cards left-aligned to each other, same width, constant gap
const popStack = (m, P, top, cards) =>
  `<div style="position:absolute;z-index:8;left:${P * K + 0.04 * P * (1 - 2 * K)}px;width:${0.92 * P * (1 - 2 * K)}px;top:${top}px;display:flex;flex-direction:column;gap:${P * 0.03}px">${cards.join("")}</div>`;
// clean mask over the phone screen (screen background), from y0 to the screen bottom (or y1)
const popMask = (P, y0, y1, bg = "#fff") => {
  const b = P * K,
    R = P * 0.135,
    r = R - b * 0.9;
  return `<div style="position:absolute;z-index:3;left:${b}px;width:${P - 2 * b}px;top:${y0}px;${y1 == null ? `bottom:${b}px;border-radius:0 0 ${r}px ${r}px` : `height:${y1 - y0}px`};background:${bg}"></div>`;
};
const R3C = {
  3: () => "",
  5: () => "",
  6: () => "",
  1: (m, style, P, Ph, t) =>
    popMask(P, 0.115 * Ph, null) +
    popStack(m, P, 0.115 * Ph, [
      popBox(
        m,
        P,
        `padding:${P * 0.042}px ${P * 0.046}px ${P * 0.024}px;font-size:${P * 0.039}px`,
        `
      <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:.1em"><b style="font-size:1.1em;letter-spacing:-.02em;white-space:nowrap">Your people and places</b><span style="color:${t.fg2};font-size:.72em;white-space:nowrap">58 facts, 22 pages</span></div>${graphSvg2({ ...GL3.f2, subs: GR.subs })}`,
      ),
      popBox(
        m,
        P,
        `padding:${P * 0.036}px ${P * 0.046}px ${P * 0.038}px;font-size:${P * 0.038}px`,
        `
       <div style="display:flex;gap:.9em;align-items:center">${badge("chat", "linear-gradient(135deg,#2F7EC0,#8F63C9)", "#fff", 2.4)}<div><div style="font-weight:700;font-size:1.3em;letter-spacing:-.02em;line-height:1.15">Allergic to shellfish</div><div style="color:${t.fg2};font-size:.86em;margin-top:.15em">From your chat, Sep 3</div></div></div>
       <div style="color:${t.fg2};font-size:.8em;font-weight:600;margin:1.1em 0 .45em .1em">How important is this?</div>
       <div style="display:flex;background:${t.sunk};border-radius:99px;padding:.28em">${["Not at all", "Some", "A lot"].map((x, k) => `<span style="flex:1;text-align:center;font-weight:${k === 2 ? 700 : 600};font-size:.95em;padding:.6em 0;border-radius:99px;${k === 2 ? "border:.17em solid transparent;background:linear-gradient(#fff,#fff) padding-box,linear-gradient(100deg,#2A70B8,#8F63C9,#E0583A) border-box;box-shadow:0 .15em .6em rgba(143,99,201,.3);color:" + t.fg : "border:.17em solid transparent;color:" + t.fg2}">${x}</span>`).join("")}</div>
       <div style="display:flex;gap:.6em;margin-top:1.1em">${[
         ["Edit", 0],
         ["Delete", 2],
       ]
         .map(
           ([x, k]) =>
             `<span style="flex:1;text-align:center;font-weight:700;font-size:1.15em;padding:.85em 0;border-radius:99px;${k === 2 ? "background:#FDE8E6;color:#C2332E" : `background:${t.sunk};color:${t.fg}`}">${x}</span>`,
         )
         .join("")}</div>`,
      ),
    ]),
  7: (m, style, P, Ph, t) => {
    const tileRow = (n, bg, name, sub) =>
      `<div style="flex:1;background:${t.sunk};border-radius:1em;padding:.8em;display:flex;flex-direction:column"><div style="display:flex;gap:.6em;align-items:center">${badge(n, bg, "#fff", 1.9)}<div style="font-weight:700;font-size:1.02em;line-height:1.1">${name}</div></div><div style="color:${t.fg2};font-size:.78em;margin:.5em 0 .7em;line-height:1.3">${sub}</div><div style="text-align:center;margin-top:auto">${pill(t, "Remix", 1)}</div></div>`;
    return (
      popMask(P, R3POS.habitMaskTop * Ph, null) +
      popStack(m, P, R3POS.habitPop * Ph, [
        popBox(
          m,
          P,
          `padding:${P * 0.034}px ${P * 0.04}px ${P * 0.036}px;font-size:${P * 0.037}px`,
          `
      <div style="font-weight:700;font-size:1.3em;letter-spacing:-.02em;margin-bottom:.15em">Apps people made</div><div style="color:${t.fg2};font-size:.88em;margin-bottom:.8em">Remix one and it becomes yours.</div>
      <div style="display:flex;gap:.7em">${tileRow("rec", "linear-gradient(135deg,#E5603E,#E8B7E2)", "Recorder", "Record and keep what was said")}${tileRow("cards", "linear-gradient(135deg,#2F7EC0,#3FB67F)", "Study Cards", "Flashcards for your classes")}</div>`,
        ),
      ])
    );
  },
  8: (m, style, P, Ph, t) =>
    popMask(P, R3POS.impMaskTop * Ph, null, "#fff") +
    popStack(m, P, R3POS.impPop * Ph, [
      popBox(
        m,
        P,
        `padding:${P * 0.042}px ${P * 0.046}px ${P * 0.02}px;font-size:${P * 0.039}px`,
        `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:.1em"><b style="font-size:1.25em;letter-spacing:-.02em">Mepedia, filling in</b><span style="background:linear-gradient(135deg,#2F7EC0,#8F63C9);color:#fff;font-weight:700;font-size:.82em;padding:.3em .8em;border-radius:99px">+142 facts</span></div><div style="width:92%;margin:0 auto">${graphSvg2({ ...GL3.f8, subs: true })}</div>`,
      ),
    ]),
};
const R3POS = { habitMaskTop: 0.69, habitPop: 0.703, impMaskTop: 0.522, impPop: 0.54 };
