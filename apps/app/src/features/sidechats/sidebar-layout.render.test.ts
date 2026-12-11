/**
 * The sidebar's section headers and chat rows, drawn in a real browser from the very style objects the app ships (./sidebar-layout.ts, what
 * parts.tsx applies), with the React Native defaults that differ from a browser's (a column, no shrinking). The main-chat split
 * had two defects this holds shut:
 *
 *   1. The list jumped 14 pt when the first chat was archived: the header grew to hold the archive button. A header is one height with its button
 *      and without it (the Apps list's pencil, Remote's archive fold, the Side chats archive button).
 *   2. The marks did not line up: the main row's dot sat at the row's end, a side chat's dot and pin 32 pt in from it. Every mark (dot, pin) of every
 *      row is centred in one column, the same x, and a name never runs under it.
 *   And a name gives up room only for what is drawn: the whole row but for its inset with no mark and no ⋯, room for the ⋯ only while it shows.
 *
 * `CONTROL` draws the header and the rows as they were: the browser must find them broken, or the checks could not have come back different.
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none runs the source guard only and says so (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { describe, expect, it } from "vitest";
import { chrome, measure, REQUIRE, readFileSync } from "../../ui/headlessChrome.ts";
import { MARK_COL, MARK_GAP, MORE_ROOM, ROW_INSET, roomAtEnd, SECTION_H, SLOT, sidebarLayout } from "./sidebar-layout.ts";

type Style = Record<string, string | number>;
const ROW_W = 280;

/** The header as it was: its height was its content's (the button's 36, or the text's line) plus its padding, so it grew with the button. */
const OLD_SECTION: Style = {
  flexDirection: "row",
  alignItems: "center",
  justifyContent: "space-between",
  paddingHorizontal: 12,
  paddingTop: 16,
  paddingBottom: 2,
  minHeight: 40,
};
const OLD_MARKS: Style = { flexDirection: "row", alignItems: "center", gap: 14 };

/** The header as the PR first drew it: a fixed height, whatever its label's size. */
const FIXED_HEIGHT_SECTION: Style = (({ minHeight: _floor, ...rest }) => ({ ...rest, height: SECTION_H }))(sidebarLayout.section as Style);
/** React Native's font scale at iOS's accessibility category XL, where the "SIDE CHATS" label (13/18 pt at 1x) is 47.6 pt tall. */
const AX_XL = 2.643;

type Kind = "dot" | "pin" | "none";
type Case = {
  name: string;
  section?: { style: Style; button: boolean; scale?: number };
  row?: { moreShown: boolean; kind: Kind; main: boolean; old?: boolean };
};

const CASES: Case[] = [
  { name: "header, no button", section: { style: sidebarLayout.section, button: false } },
  { name: "header, button", section: { style: sidebarLayout.section, button: true } },
  { name: "control header, no button", section: { style: OLD_SECTION, button: false } },
  { name: "control header, button", section: { style: OLD_SECTION, button: true } },
  { name: "header, no button, text at AX XL", section: { style: sidebarLayout.section, button: false, scale: AX_XL } },
  { name: "header, button, text at AX XL", section: { style: sidebarLayout.section, button: true, scale: AX_XL } },
  { name: "control header, fixed height, text at AX XL", section: { style: FIXED_HEIGHT_SECTION, button: false, scale: AX_XL } },
  ...(["none", "dot", "pin"] as const).flatMap((kind) => [
    { name: `main row ${kind}`, row: { moreShown: false, kind, main: true } },
    { name: `side row ${kind}`, row: { moreShown: false, kind, main: false } },
    { name: `side row ${kind}, ⋯ shown`, row: { moreShown: true, kind, main: false } },
    { name: `control main row ${kind}`, row: { moreShown: false, kind, main: true, old: true } },
    { name: `control side row ${kind}`, row: { moreShown: false, kind, main: false, old: true } },
  ]),
];

const page = (): string =>
  `<!doctype html><meta charset=utf-8><style>
*{box-sizing:border-box;display:flex;flex-direction:column;flex-shrink:0;min-width:0;margin:0;padding:0;position:relative;align-items:stretch}
body{font-family:Helvetica,Arial,sans-serif}
.t{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:15px;line-height:20px}
</style><body><script>
const UNITLESS = new Set(["flexShrink", "flexGrow", "flex", "opacity", "zIndex"]);
const px = (v, k) => (typeof v === "number" && !UNITLESS.has(k) ? v + "px" : v);
const css = (s = {}) => {
  const o = [];
  for (const [k, v] of Object.entries(s)) {
    if (k === "paddingHorizontal") o.push("padding-left:" + px(v, k), "padding-right:" + px(v, k));
    else if (k === "paddingStart") o.push("padding-left:" + px(v, k));
    else if (k === "paddingEnd") o.push("padding-right:" + px(v, k));
    else if (k === "marginEnd") o.push("margin-right:" + px(v, k));
    else if (k === "end") o.push("right:" + px(v, k));
    else o.push(k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()) + ":" + px(v, k));
  }
  return o.join(";");
};
const box = (style, role, ...kids) => { const e = document.createElement("div"); e.style.cssText = css(style); if (role) e.dataset.role = role; for (const k of kids) if (k) e.append(k); return e; };
const text = (words, style) => { const e = document.createElement("span"); e.className = "t"; e.style.cssText = css(style); e.textContent = words; e.dataset.role = "name"; return e; };
const square = (n, role) => { const e = document.createElement("div"); e.style.cssText = "width:" + n + "px;height:" + n + "px;background:#888;border-radius:" + n / 2 + "px"; e.dataset.role = role; return e; };
const L = ${JSON.stringify({ sidebarLayout, MARK_COL, MARK_GAP, MORE_ROOM, ROW_INSET, SLOT, SECTION_H })};
const rooms = ${JSON.stringify({ none: roomAtEnd({ mark: false, moreShown: false }), mark: roomAtEnd({ mark: true, moreShown: false }), more: roomAtEnd({ mark: false, moreShown: true }), moreMark: roomAtEnd({ mark: true, moreShown: true }) })};
const cases = ${JSON.stringify(CASES)};
const LONG = "Plan the Lisbon weekend with the Hendersons and book the long dinner";
const out = [];
for (const c of cases) {
  const screen = document.createElement("div");
  screen.style.cssText = "width:${ROW_W}px;margin-bottom:8px";
  document.body.append(screen);
  const r = { name: c.name };
  if (c.section) {
    const isNew = c.section.style === L.sidebarLayout.section;
    const button = c.section.button ? square(17, "icon") : null;
    // as it is: the slot is always drawn; as it was: the button alone, when there was one
    const end = isNew ? box(L.sidebarLayout.sectionEnd, "end", button) : button ? box({ width: 36, height: 36, alignItems: "center", justifyContent: "center" }, "end", button) : null;
    const head = box(c.section.style, "section", text("SIDE CHATS", c.section.scale ? { flexShrink: 1, fontSize: 13 * c.section.scale, lineHeight: 18 * c.section.scale } : { flexShrink: 1 }), end);
    screen.append(head);
    r.height = head.getBoundingClientRect().height;
  }
  if (c.row) {
    const o = c.row;
    const mark = o.kind !== "none";
    const room = o.moreShown ? rooms.more : mark ? rooms.mark : rooms.none;
    let face;
    if (o.old) {
      // as it was: the mark was the row's last child (the pin and the dot in a line), and a web row reserved the ⋯'s room (not the main row, which has none)
      face = box({ ...L.sidebarLayout.row, paddingStart: 12, paddingEnd: o.main ? 12 : 44, gap: 14 }, "row", text(LONG, { flex: 1 }));
      const m = box(OLD_MARKS_STYLE, "marks");
      if (o.kind === "pin") m.append(square(13, "pin"));
      if (o.kind === "dot") m.append(square(8, "dot"));
      face.append(...(o.kind === "none" ? [] : [m]));
      for (const e of m.children) e.dataset.mark = "1";
    } else {
      face = box({ ...L.sidebarLayout.row, gap: 14, paddingEnd: room }, "row", text(LONG, { flex: 1 }));
      if (mark) face.append(box(L.sidebarLayout.marks, "marks", square(o.kind === "pin" ? 13 : 8, o.kind)));
    }
    screen.append(face);
    const f = face.getBoundingClientRect();
    const nm = face.querySelector('[data-role="name"]').getBoundingClientRect();
    const mk = face.querySelector('[data-role="dot"],[data-role="pin"]');
    r.nameEnd = f.right - nm.right;
    if (mk) { const b = mk.getBoundingClientRect(); r.markCentre = f.right - (b.left + b.right) / 2; r.markLeft = f.right - b.right; r.nameToMark = b.left - nm.right; }
    r.rowW = f.width;
  }
  out.push(r);
  screen.remove();
}
const o = document.createElement("pre"); o.id = "out"; o.textContent = JSON.stringify(out); document.body.append(o);
</script>`.replace("OLD_MARKS_STYLE", JSON.stringify(OLD_MARKS));

type R = { name: string; height?: number; nameEnd?: number; markCentre?: number; nameToMark?: number };
const run = (): R[] | null => (chrome ? (measure(chrome, page(), 400, 900) as R[] | null) : null);
const by = (rs: R[], name: string): R => {
  const r = rs.find((x) => x.name === name);
  if (!r) throw new Error(`no case ${name}`);
  return r;
};

describe("the sidebar's headers and rows, in a real browser", () => {
  it.skipIf(!REQUIRE)("has a Chrome to draw them with (SYLO_REQUIRE_CHROME=1)", () => {
    expect(chrome, "no Chrome: set CHROME, or put chrome-headless-shell / google-chrome / chromium on the PATH").not.toBeNull();
  });

  it.skipIf(!chrome)("a header is the same height with its button and without it", () => {
    const rs = run();
    expect(rs).not.toBeNull();
    if (!rs) return;
    const [a, b] = [by(rs, "header, no button").height, by(rs, "header, button").height];
    expect(a).toBe(SECTION_H);
    expect(b).toBe(SECTION_H);
    // the control: as it was, the button grew it (and the browser says so: the check below must be able to come back different)
    const grew = (by(rs, "control header, button").height ?? 0) - (by(rs, "control header, no button").height ?? 0);
    expect(grew).toBeGreaterThanOrEqual(10);
  });

  it.skipIf(!chrome)("a header grows with its label at the largest text sizes: the label never spills out of it, button or not", () => {
    const rs = run();
    expect(rs).not.toBeNull();
    if (!rs) return;
    // the label is 18 * AX_XL tall under 12 of padding: the header holds all of it, so it is taller than its floor
    for (const name of ["header, no button, text at AX XL", "header, button, text at AX XL"])
      expect(by(rs, name).height, name).toBeGreaterThanOrEqual(12 + 18 * AX_XL);
    // the control: a fixed height stays at the floor and the label spills out of it
    expect(by(rs, "control header, fixed height, text at AX XL").height).toBe(SECTION_H);
  });

  it.skipIf(!chrome)("every mark, the main row's and a side chat's, dot or pin, is centred in one column at the same x", () => {
    const rs = run();
    expect(rs).not.toBeNull();
    if (!rs) return;
    const centres = new Set<number>();
    for (const kind of ["dot", "pin"]) {
      for (const who of ["main", "side"]) centres.add(Math.round((by(rs, `${who} row ${kind}`).markCentre ?? Number.NaN) * 10) / 10);
      centres.add(Math.round((by(rs, `side row ${kind}, ⋯ shown`).markCentre ?? Number.NaN) * 10) / 10);
    }
    expect([...centres]).toEqual([ROW_INSET + MARK_COL / 2]);
    // the control: as it was, they sat at different x
    const old = new Set(
      ["dot", "pin"].flatMap((k) => [by(rs, `control side row ${k}`).markCentre, by(rs, `main row ${k}`).markCentre]).map((x) => Math.round(x ?? 0)),
    );
    expect(old.size).toBeGreaterThan(1);
  });

  it.skipIf(!chrome)("a name gives up room only for what is drawn: nothing without a mark, its mark's room with one, the ⋯'s room while it shows", () => {
    const rs = run();
    expect(rs).not.toBeNull();
    if (!rs) return;
    expect(by(rs, "side row none").nameEnd).toBe(ROW_INSET);
    expect(by(rs, "main row none").nameEnd).toBe(ROW_INSET);
    for (const kind of ["dot", "pin"]) {
      expect(by(rs, `side row ${kind}`).nameEnd).toBe(ROW_INSET + MARK_COL + MARK_GAP);
      expect(by(rs, `main row ${kind}`).nameEnd).toBe(by(rs, `side row ${kind}`).nameEnd);
    }
    expect(by(rs, "side row none, ⋯ shown").nameEnd).toBe(MORE_ROOM);
    // the control reserved the ⋯'s room on every side row, shown or not
    expect(by(rs, "control side row none").nameEnd).toBe(MORE_ROOM);
  });
});

describe("the sidebar's layout in the source", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("draws its headers, its rows' marks column and its rows' room from sidebar-layout.ts, in one SectionLabel", () => {
    const parts = code(read("./parts.tsx"));
    expect(parts).toMatch(/section: sidebarLayout\.section/);
    expect(parts).toMatch(/sectionEnd: sidebarLayout\.sectionEnd/);
    expect(parts).toMatch(/marks: sidebarLayout\.marks/);
    expect(parts).toMatch(/roomAtEnd\(/);
    // the button's slot is drawn with or without a button; there is one header component, and no second style of section name
    expect(parts).toMatch(/<View style=\{styles\.sectionEnd\}>\{trailing\}<\/View>/);
    expect(parts).not.toMatch(/SectionTitle|rowMore/);
    // one mark column: the dot and the pin are drawn inside it, not as the row's own children
    expect(parts).toMatch(/style=\{styles\.marks\}[\s\S]*styles\.dot[\s\S]*pin\.fill/);
    expect(code(read("./SidebarBody.tsx"))).not.toMatch(/SectionTitle/);
  });

  it("gives the buttons in the headers no margin of their own: the slot places them", () => {
    for (const file of ["./SidebarBody.tsx", "./AppsList.tsx", "../../apps/code/CodeSidebarColumn.tsx"])
      expect(code(read(file)), file).not.toMatch(/marginEnd: -6/);
  });
});
