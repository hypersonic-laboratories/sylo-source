/**
 * The props a sticker's creature holds, one for each sticker (the stickers design, "Art direction"): a name tag for being named, a plug for
 * the first account, an envelope with wings for the first email sent, a cake for a year together. Each is a few SVG paths in its own
 * 40-unit box, painted in roles rather than colours: the creature's own palette (`body`, `light`, `paw`), `ink` for outlines, `white`,
 * and one `accent` of the prop's own. So a fox's sticker and a penguin's hold the same plug in their own colours, and nothing in a sticker
 * clashes with the creature holding it.
 *
 * No brand logos (trademarks, and the code is published): a provider's sticker uses its category's glyph (mail: the envelope) and its name
 * as the caption. StickerArt.tsx places a prop over the creature's paw (model.ts PROP_SPOTS) and, for a locked sticker, draws only its
 * outline. Pure data, checked by model.test.ts.
 */

/** A colour a prop's part is painted in: the creature's palette, outlines, white, or the prop's one accent. */
export type PropRole = "body" | "light" | "paw" | "ink" | "accent" | "white";

/** One part of a prop: a path, filled and/or stroked in roles (stroke width in the 40-unit box, 1.8 when not given). */
export type PropPath = { readonly d: string; readonly fill?: PropRole; readonly stroke?: PropRole; readonly width?: number; readonly opacity?: number };
/** A few characters on a prop (the "10" on a tag), centred on (x, y) at the baseline, bold. */
export type PropText = { readonly text: string; readonly x: number; readonly y: number; readonly size: number; readonly fill: PropRole };
export type PropPart = PropPath | PropText;

/** A prop: its parts, back to front, and its one accent colour. */
export type Prop = { readonly accent: string; readonly parts: readonly PropPart[] };

/** A circle as a path (centre, radius). */
const circle = (cx: number, cy: number, r: number): string => `M${cx} ${cy - r} A${r} ${r} 0 1 1 ${cx} ${cy + r} A${r} ${r} 0 1 1 ${cx} ${cy - r} Z`;

/** A four-pointed sparkle (centre, reach). */
const sparkle = (cx: number, cy: number, r: number): string =>
  `M${cx} ${cy - r} Q${cx} ${cy} ${cx + r} ${cy} Q${cx} ${cy} ${cx} ${cy + r} Q${cx} ${cy} ${cx - r} ${cy} Q${cx} ${cy} ${cx} ${cy - r} Z`;

/** A grid of small squares (a calendar's days): `cols` by `rows` from (x, y), `step` apart, `side` wide. */
function days(x: number, y: number, cols: number, rows: number, step: number, side: number): string {
  const out: string[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const left = Math.round((x + col * step) * 10) / 10;
      const top = Math.round((y + row * step) * 10) / 10;
      out.push(`M${left} ${top} H${Math.round((left + side) * 10) / 10} V${Math.round((top + side) * 10) / 10} H${left} Z`);
    }
  return out.join(" ");
}

/** A tag with a hole at its point: the name tag, and the "10" tag. */
const TAG = "M5 12 H29 L36 20 L29 28 H5 Q3 28 3 26 V14 Q3 12 5 12 Z";
/** A plug: two prongs up, a rounded body. */
const PLUG_PRONGS = "M15 6 V15 M25 6 V15";
const PLUG_BODY = "M10 14 H30 V22 Q30 30 22 30 H18 Q10 30 10 22 Z";
/** A rounded card, the wallet's and the declined one's. */
const CARD = "M6 10 H34 Q37 10 37 13 V27 Q37 30 34 30 H6 Q3 30 3 27 V13 Q3 10 6 10 Z";

const RED = "#E5484D";

/** Ten beads along a gentle curve from (3, 26) to (37, 26), dipping to y 12 at its middle: the points of the quadratic Bézier, rounded. */
function beadPoints(): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    const t = i / 9;
    const x = (1 - t) ** 2 * 3 + 2 * (1 - t) * t * 20 + t * t * 37;
    const y = (1 - t) ** 2 * 26 + 2 * (1 - t) * t * 12 + t * t * 26;
    out.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  }
  return out;
}
const BEADS = beadPoints();
/** The paper chain's five rings, left to right. */
const RINGS = [6, 13, 20, 27, 34];

/** Every prop, by name. */
export const PROPS = {
  "name-tag": {
    accent: "#F6C445",
    parts: [
      { d: TAG, fill: "accent", stroke: "ink" },
      { d: circle(30.5, 20, 1.8), fill: "white", stroke: "ink", width: 1 },
      { d: "M8 18 H22 M8 22.5 H18", stroke: "ink" },
    ],
  },
  "ribboned-paper": {
    accent: RED,
    parts: [
      { d: "M8 9 H32 V33 H8 Z", fill: "white", stroke: "ink" },
      { d: "M8 21 H32", stroke: "ink", width: 1, opacity: 0.5 },
      { d: "M20 9 V33", stroke: "accent", width: 4 },
      { d: "M20 21 L13 16 V26 Z M20 21 L27 16 V26 Z", fill: "accent", stroke: "ink", width: 1.2 },
    ],
  },
  plug: {
    accent: "#F5A524",
    parts: [
      { d: PLUG_PRONGS, stroke: "ink", width: 3 },
      { d: PLUG_BODY, fill: "accent", stroke: "ink" },
      { d: "M20 30 V33 Q20 37 26 37 H34", stroke: "paw", width: 3 },
    ],
  },
  "moving-box": {
    accent: "#D49A5A",
    parts: [
      { d: "M5 15 L20 9 L35 15 V30 L20 36 L5 30 Z", fill: "accent", stroke: "ink" },
      { d: "M5 15 L20 21 L35 15 M20 21 V36", stroke: "ink", width: 1.4 },
      { d: "M11.5 12.4 L26.5 18.4", stroke: "light", width: 3.2 },
    ],
  },
  dial: {
    accent: "#7C5CFF",
    parts: [
      { d: circle(20, 20, 14), fill: "white", stroke: "ink" },
      { d: "M10.5 27 L12.5 25.5 M8 20 H10.5 M10.5 13 L12.5 14.5 M20 8.5 V11 M29.5 13 L27.5 14.5 M32 20 H29.5", stroke: "ink", width: 1.4 },
      { d: "M20 20 L27 12.5", stroke: "accent", width: 3 },
      { d: circle(20, 20, 2.5), fill: "ink" },
    ],
  },
  "speech-bubble": {
    accent: "#3E8EF7",
    parts: [
      { d: "M7 7 H33 Q37 7 37 11 V23 Q37 27 33 27 H17 L10 34 V27 H7 Q3 27 3 23 V11 Q3 7 7 7 Z", fill: "white", stroke: "ink" },
      { d: `${circle(12.5, 17, 2)} ${circle(20, 17, 2)} ${circle(27.5, 17, 2)}`, fill: "accent" },
    ],
  },
  magnifier: {
    accent: "#9ED8F5",
    parts: [
      { d: "M25 25 L34 34", stroke: "paw", width: 5 },
      { d: circle(17, 17, 11), fill: "accent", stroke: "ink", width: 3 },
      { d: "M11.5 15 Q12 11 16 10.5", stroke: "white", width: 2 },
    ],
  },
  "check-seal": {
    accent: "#2FB67C",
    parts: [
      { d: circle(20, 20, 14), fill: "accent", stroke: "ink" },
      { d: circle(20, 20, 10.5), stroke: "white", width: 1.2, opacity: 0.6 },
      { d: "M14 20.5 L18.5 25 L26.5 15.5", stroke: "white", width: 3 },
    ],
  },
  "winged-envelope": {
    accent: RED,
    parts: [
      { d: "M10 18 Q2 16 1 9 Q6 12 11 12 Q5 8 6 4 Q11 9 14 14 Z", fill: "light", stroke: "ink", width: 1.4 },
      { d: "M30 18 Q38 16 39 9 Q34 12 29 12 Q35 8 34 4 Q29 9 26 14 Z", fill: "light", stroke: "ink", width: 1.4 },
      { d: "M8 15 H32 V33 H8 Z", fill: "white", stroke: "ink" },
      { d: "M8 15 L20 25 L32 15", stroke: "ink", width: 1.6 },
      { d: "M26 27 H30 V31 H26 Z", fill: "accent" },
    ],
  },
  "alarm-clock": {
    accent: RED,
    parts: [
      { d: `${circle(10, 9, 4.5)} ${circle(30, 9, 4.5)}`, fill: "accent", stroke: "ink", width: 1.4 },
      { d: "M12 33 L9 37 M28 33 L31 37", stroke: "ink", width: 2.4 },
      { d: circle(20, 22, 13), fill: "accent", stroke: "ink" },
      { d: circle(20, 22, 9.5), fill: "white" },
      { d: "M20 22 V16 M20 22 L24 24", stroke: "ink" },
    ],
  },
  "little-moon": {
    accent: "#F7D35B",
    parts: [
      { d: "M24 6 A14 14 0 1 0 34 30 A11 11 0 1 1 24 6 Z", fill: "accent", stroke: "ink", width: 1.5 },
      { d: sparkle(33, 11, 3.5), fill: "accent", stroke: "ink", width: 0.8 },
    ],
  },
  "shopping-bag": {
    accent: "#F28AB2",
    parts: [
      { d: "M14 15 V11 Q14 5 20 5 Q26 5 26 11 V15", stroke: "ink", width: 2.2 },
      { d: "M8 13 H32 L34 35 H6 Z", fill: "accent", stroke: "ink" },
      { d: "M8 18 H32", stroke: "white", width: 1.2, opacity: 0.7 },
    ],
  },
  card: {
    accent: "#4C6FFF",
    parts: [
      { d: CARD, fill: "accent", stroke: "ink" },
      { d: "M3 15.5 H37", stroke: "ink", width: 3 },
      { d: "M8 20 H14 V25 H8 Z", fill: "light", stroke: "ink", width: 1 },
      { d: "M20 25 H32", stroke: "white", width: 1.6 },
    ],
  },
  "calendar-page": {
    accent: RED,
    parts: [
      { d: "M6 9 H34 V35 H6 Z", fill: "white", stroke: "ink" },
      { d: "M6 9 H34 V16 H6 Z", fill: "accent", stroke: "ink" },
      { d: "M13 6 V11 M27 6 V11", stroke: "ink", width: 2.4 },
      { d: circle(20, 26, 4.5), stroke: "accent", width: 2 },
    ],
  },
  pencil: {
    accent: "#F6C445",
    parts: [
      { d: "M9 27 L27 9 L31 13 L13 31 Z", fill: "accent", stroke: "ink" },
      { d: "M27 9 L29 7 Q31 5 33 7 Q35 9 33 11 L31 13 Z", fill: "light", stroke: "ink", width: 1.4 },
      { d: "M9 27 L13 31 L6 34 Z", fill: "light", stroke: "ink", width: 1.4 },
      { d: "M6 34 L7.5 30.6 L9.4 32.5 Z", fill: "ink" },
    ],
  },
  quill: {
    accent: "#7C5CFF",
    parts: [
      { d: "M10 32 Q12 14 32 5 Q30 20 14 30 Z", fill: "white", stroke: "ink" },
      { d: "M17 24 Q22 16 30 9", stroke: "accent", width: 1.6 },
      { d: "M6 36 L22 20", stroke: "ink" },
    ],
  },
  "ten-tag": {
    accent: "#F5A524",
    parts: [
      { d: TAG, fill: "accent", stroke: "ink" },
      { d: circle(30.5, 20, 1.8), fill: "white", stroke: "ink", width: 1 },
      { text: "10", x: 15.5, y: 24.5, size: 12, fill: "ink" },
    ],
  },
  "card-stack": {
    accent: "#3E8EF7",
    parts: [
      { d: "M10 6 H32 Q34 6 34 8 V26 Q34 28 32 28 H10 Q8 28 8 26 V8 Q8 6 10 6 Z", fill: "light", stroke: "ink", width: 1.4 },
      { d: "M8 9 H30 Q32 9 32 11 V29 Q32 31 30 31 H8 Q6 31 6 29 V11 Q6 9 8 9 Z", fill: "white", stroke: "ink", width: 1.4 },
      { d: "M6 12 H28 Q30 12 30 14 V32 Q30 34 28 34 H6 Q4 34 4 32 V14 Q4 12 6 12 Z", fill: "accent", stroke: "ink" },
      { d: "M8 18 H22 M8 22 H19 M8 26 H21", stroke: "white", width: 1.6 },
    ],
  },
  "open-book": {
    accent: RED,
    parts: [
      { d: "M20 11 Q13 7 4 9 V32 Q13 30 20 34 Z", fill: "white", stroke: "ink" },
      { d: "M20 11 Q27 7 36 9 V32 Q27 30 20 34 Z", fill: "white", stroke: "ink" },
      {
        d: "M8 15 Q12 14 16 15.5 M8 20 Q12 19 16 20.5 M8 25 Q12 24 16 25.5 M24 20.5 Q28 19 32 20 M24 25.5 Q28 24 32 25",
        stroke: "ink",
        width: 1,
        opacity: 0.55,
      },
      { d: "M27 9.2 V20 L29 18 L31 20 V8.6 Z", fill: "accent" },
    ],
  },
  globe: {
    accent: "#4BA3E3",
    parts: [
      { d: circle(20, 20, 15), fill: "accent", stroke: "ink" },
      { d: "M11 12 Q15 10 18 13 Q17 17 13 18 Q10 17 11 12 Z M22 22 Q28 20 31 24 Q29 30 24 31 Q21 28 22 22 Z M24 8 Q28 9 29 12 Q26 13 24 8 Z", fill: "light" },
      { d: "M20 5 Q12 20 20 35 M5 20 H35", stroke: "white", width: 1, opacity: 0.5 },
    ],
  },
  "orbit-globe": {
    accent: "#4BA3E3",
    parts: [
      { d: circle(20, 21, 12), fill: "accent", stroke: "ink" },
      { d: "M13 15 Q16 13 19 16 Q18 19 15 20 Q12 19 13 15 Z M22 23 Q27 21 29 25 Q27 30 23 30 Q21 27 22 23 Z", fill: "light" },
      { d: "M3.5 25 A17.5 6.5 -20 1 0 36.5 17 A17.5 6.5 -20 1 0 3.5 25 Z", stroke: "ink", width: 1.4 },
      { d: circle(35, 14.5, 2.6), fill: "white", stroke: "ink", width: 1 },
    ],
  },
  house: {
    accent: RED,
    parts: [
      { d: "M9 19 H31 V34 H9 Z", fill: "white", stroke: "ink" },
      { d: "M4 21 L20 7 L36 21 Z", fill: "accent", stroke: "ink" },
      { d: "M17 34 V27 Q20 24 23 27 V34 Z", fill: "paw", stroke: "ink", width: 1.4 },
    ],
  },
  envelope: {
    accent: RED,
    parts: [
      { d: "M5 11 H35 V31 H5 Z", fill: "white", stroke: "ink" },
      { d: "M5 11 L20 23 L35 11", stroke: "ink", width: 1.6 },
      { d: circle(20, 22.5, 3), fill: "accent" },
    ],
  },
  pointer: {
    accent: "#3E8EF7",
    parts: [
      { d: "M27 6 Q32 7 34 12 M29 1.5 Q37 3 39 11", stroke: "accent", width: 2.2 },
      { d: "M9 4 L9 33 L16 26.5 L21 37 L26.5 34.5 L21.5 24 L31 24 Z", fill: "white", stroke: "ink", width: 2 },
    ],
  },
  "three-plugs": {
    accent: "#F5A524",
    parts: [
      { d: "M9 19 Q9 28 20 30 M20 16 V30 M31 19 Q31 28 20 30 M20 30 V37", stroke: "paw", width: 2 },
      { d: "M7 6 V11 M11 6 V11 M18 3 V8 M22 3 V8 M29 6 V11 M33 6 V11", stroke: "ink", width: 2 },
      {
        d: "M5 10 H13 V15 Q13 19 9 19 Q5 19 5 15 Z M16 7 H24 V12 Q24 16 20 16 Q16 16 16 12 Z M27 10 H35 V15 Q35 19 31 19 Q27 19 27 15 Z",
        fill: "accent",
        stroke: "ink",
        width: 1.4,
      },
    ],
  },
  "flame-three": {
    accent: "#FF7A2F",
    parts: [
      { d: "M20 4 Q30 14 31 22 Q32 34 20 36 Q8 34 9 23 Q10 17 15 12 Q15 18 18 19 Q16 11 20 4 Z", fill: "accent", stroke: "ink" },
      { text: "3", x: 20, y: 32, size: 13, fill: "white" },
    ],
  },
  "calendar-strip": {
    accent: "#2FB67C",
    parts: [
      { d: "M2 12 H38 V28 H2 Z", fill: "white", stroke: "ink" },
      { d: "M7.1 12 V28 M12.3 12 V28 M17.4 12 V28 M22.6 12 V28 M27.7 12 V28 M32.9 12 V28", stroke: "ink", width: 1, opacity: 0.45 },
      {
        d: [4.6, 9.7, 14.9, 20, 25.1, 30.3, 35.4].map((x) => circle(x, 20, 1.8)).join(" "),
        fill: "accent",
      },
    ],
  },
  "full-calendar": {
    accent: "#7C5CFF",
    parts: [
      { d: "M5 8 H35 V35 H5 Z", fill: "white", stroke: "ink" },
      { d: "M5 8 H35 V14 H5 Z", fill: "accent", stroke: "ink" },
      { d: days(8.2, 17, 6, 4, 4.4, 2.8), fill: "accent" },
      { d: "M12 5 V10 M28 5 V10", stroke: "ink", width: 2.2 },
    ],
  },
  "moon-stars": {
    accent: "#F7D35B",
    parts: [
      { d: "M22 7 A13 13 0 1 0 33 29 A10 10 0 1 1 22 7 Z", fill: "accent", stroke: "ink", width: 1.5 },
      { d: `${sparkle(32, 9, 3.5)} ${sparkle(8, 7, 2.5)} ${sparkle(36, 20, 2)}`, fill: "accent", stroke: "ink", width: 0.8 },
    ],
  },
  sunrise: {
    accent: "#FF9F43",
    parts: [
      { d: "M20 9 V13 M8.5 14.5 L11 17 M31.5 14.5 L29 17 M3 22 H6.5 M37 22 H33.5", stroke: "accent", width: 2.4 },
      { d: "M8 28 A12 12 0 0 1 32 28 Z", fill: "accent", stroke: "ink" },
      { d: "M2 28 H38", stroke: "ink", width: 2 },
      { d: "M8 33 H18 M22 33 H32", stroke: "ink", width: 1.4, opacity: 0.5 },
    ],
  },
  boomerang: {
    accent: "#F5A524",
    parts: [
      { d: "M6 30 Q14 8 32 6 Q36 6 35 10 Q20 14 12 33 Q9 36 6 33 Z", fill: "accent", stroke: "ink" },
      { d: "M11 25 L15 27 M18 15 L21 18 M26 9.5 L27 13", stroke: "white", width: 1.6 },
      { d: "M30 25 Q35 29 31 34", stroke: "ink", width: 1.2, opacity: 0.5 },
    ],
  },
  "stop-hand": {
    accent: RED,
    parts: [
      { d: "M14 3 H26 L37 14 V26 L26 37 H14 L3 26 V14 Z", fill: "accent", stroke: "ink" },
      {
        d: "M14 31 V18 Q14 16 15.5 16 Q17 16 17 18 V12 Q17 10 18.5 10 Q20 10 20 12 V11 Q20 9 21.5 9 Q23 9 23 11 V13 Q23 11 24.5 11 Q26 11 26 13 V24 Q26 32 20 32 Q16 32 14 31 Z",
        fill: "white",
        stroke: "ink",
        width: 1.2,
      },
    ],
  },
  "crossed-card": {
    accent: RED,
    parts: [
      { d: CARD, fill: "white", stroke: "ink" },
      { d: "M8 16 H24 M8 21 H20", stroke: "ink", width: 1.4, opacity: 0.5 },
      { d: "M12 11 L28 29 M28 11 L12 29", stroke: "accent", width: 3.4 },
    ],
  },
  cake: {
    accent: "#F28AB2",
    parts: [
      { d: "M18.5 13 H21.5 V22 H18.5 Z", fill: "light", stroke: "ink", width: 1.2 },
      { d: "M20 6 Q23 9.5 20 12 Q17 9.5 20 6 Z", fill: "white", stroke: "ink", width: 1 },
      { d: "M6 22 H34 V34 H6 Z", fill: "light", stroke: "ink" },
      { d: "M6 22 H34 V25 Q31 28 28 25 Q25 28 22 25 Q19 28 16 25 Q13 28 10 25 Q8 27 6 25 Z", fill: "accent", stroke: "ink", width: 1.2 },
    ],
  },
  bouquet: {
    accent: RED,
    parts: [
      { d: "M20 36 V22 M17 36 L19 22 M23 36 L21 22", stroke: "ink", width: 1.6 },
      { d: `${circle(13, 15, 5)} ${circle(27, 15, 5)} ${circle(20, 9, 5)}`, fill: "accent", stroke: "ink", width: 1.4 },
      { d: `${circle(13, 15, 1.6)} ${circle(27, 15, 1.6)} ${circle(20, 9, 1.6)}`, fill: "white" },
      { d: "M13 25 H27 L24 36 H16 Z", fill: "white", stroke: "ink" },
    ],
  },
  "play-button": {
    accent: "#2FB67C",
    parts: [
      { d: circle(20, 20, 15), fill: "accent", stroke: "ink" },
      { d: "M16 12.5 L28.5 20 L16 27.5 Z", fill: "white" },
    ],
  },
  clipboard: {
    accent: "#2FB67C",
    parts: [
      { d: "M8 7 H32 Q34 7 34 9 V35 Q34 37 32 37 H8 Q6 37 6 35 V9 Q6 7 8 7 Z", fill: "light", stroke: "ink" },
      { d: "M10 11 H30 V34 H10 Z", fill: "white", stroke: "ink", width: 1 },
      { d: "M15 4 H25 V10 H15 Z", fill: "paw", stroke: "ink", width: 1.2 },
      { d: "M12 17 L14 19 L17 15 M12 24 L14 26 L17 22 M12 31 L14 33 L17 29", stroke: "accent", width: 2 },
      { d: "M20 17 H28 M20 24 H28 M20 31 H26", stroke: "ink", width: 1, opacity: 0.5 },
    ],
  },
  "two-bubbles": {
    accent: "#9ED8F5",
    parts: [
      { d: "M14 5 H34 Q37 5 37 8 V18 Q37 21 34 21 H32 V26 L27 21 H14 Q11 21 11 18 V8 Q11 5 14 5 Z", fill: "accent", stroke: "ink", width: 1.6 },
      { d: "M6 15 H24 Q27 15 27 18 V28 Q27 31 24 31 H12 L6 36 V31 Q3 31 3 28 V18 Q3 15 6 15 Z", fill: "white", stroke: "ink" },
    ],
  },
  "reply-bubble": {
    accent: "#3E8EF7",
    parts: [
      { d: "M7 7 H33 Q37 7 37 11 V23 Q37 27 33 27 H17 L10 34 V27 H7 Q3 27 3 23 V11 Q3 7 7 7 Z", fill: "white", stroke: "ink" },
      { d: "M27 22 Q27 13 16 13 M19.5 9.5 L15.5 13 L19.5 16.5", stroke: "accent", width: 2.6 },
    ],
  },
  "ship-wheel": {
    accent: "#B07A45",
    parts: [
      { d: "M20 5 V35 M5 20 H35 M9.4 9.4 L30.6 30.6 M30.6 9.4 L9.4 30.6", stroke: "accent", width: 2.4 },
      { d: circle(20, 20, 11), stroke: "ink", width: 4.6 },
      { d: circle(20, 20, 11), stroke: "accent", width: 3 },
      { d: circle(20, 20, 3.5), fill: "accent", stroke: "ink", width: 1 },
      {
        d: [
          [20, 4.5],
          [20, 35.5],
          [4.5, 20],
          [35.5, 20],
          [9, 9],
          [31, 31],
          [31, 9],
          [9, 31],
        ]
          .map(([x, y]) => circle(x, y, 2))
          .join(" "),
        fill: "accent",
        stroke: "ink",
        width: 0.8,
      },
    ],
  },
  heart: {
    accent: RED,
    parts: [
      { d: "M20 35 Q4 24 4 14 Q4 6 12 6 Q17 6 20 11 Q23 6 28 6 Q36 6 36 14 Q36 24 20 35 Z", fill: "accent", stroke: "ink" },
      { d: "M9.5 13 Q10.5 9.5 14 9.5", stroke: "white", width: 1.8 },
    ],
  },
  "party-popper": {
    accent: "#F28AB2",
    parts: [
      { d: "M24 14 Q29 10 27 6 M28 18 Q33 16 34 12", stroke: "ink", width: 1.2, opacity: 0.6 },
      { d: "M6 34 L14 16 L24 26 Z", fill: "accent", stroke: "ink" },
      { d: "M9.5 26.5 L18.5 29.5 M12 21 L21.5 23.5", stroke: "white", width: 1.4 },
      { d: "M21 5 L24 4 L24.6 6 L21.6 7 Z M33 7 L36 6.4 L36.4 8.4 L33.4 9 Z", fill: "white", stroke: "ink", width: 0.8 },
      { d: `${circle(31, 20, 1.8)} ${circle(29, 3.5, 1.5)} ${circle(36, 15, 1.5)}`, fill: "accent", stroke: "ink", width: 0.6 },
    ],
  },
  "push-pin": {
    accent: RED,
    parts: [
      { d: "M20 20 V37", stroke: "ink", width: 2 },
      { d: "M13 5 H27 L25 12 Q31 14 31 20 H9 Q9 14 15 12 Z", fill: "accent", stroke: "ink" },
      { d: "M16.5 8 L15.5 11", stroke: "white", width: 1.6 },
    ],
  },
  "treasure-chest": {
    accent: "#F6C445",
    parts: [
      { d: "M7 18 L9 8 H31 L33 18 Z", fill: "paw", stroke: "ink", width: 1.4 },
      { d: "M12 17 L15 7 L20 9 L17 18 Z M20 17 L24 6 L29 8 L25 18 Z", fill: "accent", stroke: "ink", width: 1 },
      { d: "M5 18 H35 V34 H5 Z", fill: "paw", stroke: "ink" },
      { d: "M5 23 H35", stroke: "ink", width: 1.2 },
      { d: circle(20, 25, 2.6), fill: "accent", stroke: "ink", width: 1 },
    ],
  },
  "sprout-globe": {
    accent: "#4BA3E3",
    parts: [
      { d: "M20 14 Q20 10 21 7", stroke: "ink", width: 1.6 },
      { d: "M21 8 Q26 3 31 6 Q26 10 21 8 Z M20 11 Q14 7 10 10 Q15 14 20 11 Z", fill: "light", stroke: "ink", width: 1.2 },
      { d: circle(20, 25, 11.5), fill: "accent", stroke: "ink" },
      { d: "M13 21 Q16 19 19 22 Q18 25 15 26 Q12 25 13 21 Z M23 27 Q27 25 29 28 Q27 32 24 32 Q22 30 23 27 Z", fill: "light" },
    ],
  },
  eraser: {
    accent: "#F28AB2",
    parts: [
      { d: "M6 24 L22 8 L34 20 L18 36 Z", fill: "accent", stroke: "ink" },
      { d: "M14 16 L26 28 L22 32 L10 20 Z", fill: "white", stroke: "ink", width: 1.2 },
      { d: `${circle(31, 33, 1.3)} ${circle(35, 30, 1)}`, fill: "ink", opacity: 0.4 },
    ],
  },
  "pen-page": {
    accent: "#3E8EF7",
    parts: [
      { d: "M6 8 H26 L32 14 V36 H6 Z", fill: "white", stroke: "ink" },
      { d: "M26 8 V14 H32", stroke: "ink", width: 1.2 },
      { d: "M10 20 H24 M10 25 H22 M10 30 H18", stroke: "ink", width: 1, opacity: 0.5 },
      { d: "M18 32 L33 7 L36 9 L21 34 Z", fill: "accent", stroke: "ink", width: 1.4 },
      { d: "M18 32 L21 34 L17 37 Z", fill: "ink" },
    ],
  },
  "morning-paper": {
    accent: "#F5A524",
    parts: [
      { d: "M4 12 H36 V32 Q36 34 34 34 H6 Q4 34 4 32 Z", fill: "white", stroke: "ink" },
      { d: "M20 12 V34", stroke: "ink", width: 1, opacity: 0.5 },
      { d: "M8 26 H17 M8 30 H15 M23 26 H32 M23 30 H30", stroke: "ink", width: 1, opacity: 0.5 },
      { d: circle(12, 19, 3.6), fill: "accent", stroke: "ink", width: 1.2 },
      { d: "M24 17 H32", stroke: "ink", width: 2 },
    ],
  },
  "watering-can": {
    accent: "#2FB67C",
    parts: [
      { d: "M8 20 Q2 20 3 26 Q4 30 8 29", stroke: "ink", width: 2 },
      { d: "M24 22 L34 12 L37 15 L25 27 Z", fill: "accent", stroke: "ink", width: 1.4 },
      { d: "M8 16 H24 V32 Q24 34 22 34 H10 Q8 34 8 32 Z", fill: "accent", stroke: "ink" },
      { d: `${circle(37, 19, 1.1)} ${circle(34.5, 21.5, 1.1)}`, fill: "light", stroke: "ink", width: 0.6 },
    ],
  },
  bookshelf: {
    accent: RED,
    parts: [
      { d: "M6 12 H11 V30 H6 Z M21 11 H26 V30 H21 Z", fill: "accent", stroke: "ink", width: 1.2 },
      { d: "M11 10 H16 V30 H11 Z M26.5 15 L31 13.8 L35 29.2 L30.5 30.4 Z", fill: "white", stroke: "ink", width: 1.2 },
      { d: "M16 14 H21 V30 H16 Z", fill: "light", stroke: "ink", width: 1.2 },
      { d: "M3 30 H37 V34 H3 Z", fill: "paw", stroke: "ink" },
    ],
  },
  "paper-chain": {
    accent: "#F5A524",
    parts: [
      { d: RINGS.map((x) => circle(x, 20, 4.5)).join(" "), stroke: "ink", width: 4.4 },
      {
        d: RINGS.filter((_, i) => i % 2 === 0)
          .map((x) => circle(x, 20, 4.5))
          .join(" "),
        stroke: "accent",
        width: 2.8,
      },
      {
        d: RINGS.filter((_, i) => i % 2 === 1)
          .map((x) => circle(x, 20, 4.5))
          .join(" "),
        stroke: "white",
        width: 2.8,
      },
    ],
  },
  beads: {
    accent: "#7C5CFF",
    parts: [
      { d: "M3 26 Q20 12 37 26", stroke: "ink", width: 1 },
      {
        d: BEADS.filter((_, i) => i % 3 === 0)
          .map(([x, y]) => circle(x, y, 2.6))
          .join(" "),
        fill: "accent",
        stroke: "ink",
        width: 0.8,
      },
      {
        d: BEADS.filter((_, i) => i % 3 === 1)
          .map(([x, y]) => circle(x, y, 2.6))
          .join(" "),
        fill: "white",
        stroke: "ink",
        width: 0.8,
      },
      {
        d: BEADS.filter((_, i) => i % 3 === 2)
          .map(([x, y]) => circle(x, y, 2.6))
          .join(" "),
        fill: "light",
        stroke: "ink",
        width: 0.8,
      },
    ],
  },
  "picnic-basket": {
    accent: RED,
    parts: [
      { d: "M11 18 Q20 2 29 18", stroke: "ink", width: 2.4 },
      { d: "M5 18 H35 L32 35 H8 Z", fill: "light", stroke: "ink" },
      { d: "M7 24 H33 M8 30 H32", stroke: "ink", width: 1, opacity: 0.5 },
      { d: "M9 18 L14 12 L22 15 L28 11 L31 18 Z", fill: "accent", stroke: "ink", width: 1.2 },
      { d: "M14 13 V18 M18 13.8 V18 M22 15 V18 M26 12.5 V18", stroke: "white", width: 1.2 },
    ],
  },
  rocket: {
    accent: "#FF7A2F",
    parts: [
      { d: "M15 26 Q20 40 25 26 Z", fill: "accent", stroke: "ink", width: 1.2 },
      { d: "M18 27 Q20 34 22 27 Z", fill: "white" },
      { d: "M12 20 L6 29 L12 27 Z M28 20 L34 29 L28 27 Z", fill: "accent", stroke: "ink", width: 1.2 },
      { d: "M20 3 Q29 11 28 25 H12 Q11 11 20 3 Z", fill: "white", stroke: "ink" },
      { d: "M20 3 Q25.5 7.5 27 13 H13 Q14.5 7.5 20 3 Z", fill: "accent", stroke: "ink", width: 1.2 },
      { d: circle(20, 18, 3), fill: "light", stroke: "ink", width: 1.2 },
    ],
  },
  trophy: {
    accent: "#F6C445",
    parts: [
      { d: "M11 9 Q4 9 5 14 Q6 19 12 18 M29 9 Q36 9 35 14 Q34 19 28 18", stroke: "ink", width: 2 },
      { d: "M11 6 H29 V14 Q29 24 20 24 Q11 24 11 14 Z", fill: "accent", stroke: "ink" },
      { d: "M18 24 H22 V30 H18 Z", fill: "accent", stroke: "ink", width: 1.2 },
      { d: "M12 30 H28 V35 H12 Z", fill: "paw", stroke: "ink" },
      { d: "M15 9 V16", stroke: "white", width: 1.8 },
    ],
  },
  sparkler: {
    accent: "#F7D35B",
    parts: [
      { d: "M12 33 L21 19", stroke: "ink", width: 2 },
      { d: sparkle(22, 17, 8), fill: "accent", stroke: "ink", width: 1 },
      { d: `${sparkle(30, 8, 2.5)} ${sparkle(29, 26, 2)} ${sparkle(13, 9, 2)}`, fill: "accent", stroke: "ink", width: 0.8 },
    ],
  },
  sparkle: {
    accent: "#F7D35B",
    parts: [
      { d: sparkle(20, 21, 14), fill: "accent", stroke: "ink", width: 1.4 },
      { d: sparkle(33, 8, 4.5), fill: "accent", stroke: "ink", width: 1 },
    ],
  },
} as const satisfies Record<string, Prop>;

/** A prop's name. */
export type PropName = keyof typeof PROPS;

/** The roles a prop paints in (what model.test.ts checks against the palette). */
export function propRoles(prop: Prop): PropRole[] {
  const roles = new Set<PropRole>();
  for (const part of prop.parts) {
    if ("text" in part) roles.add(part.fill);
    else {
      if (part.fill) roles.add(part.fill);
      if (part.stroke) roles.add(part.stroke);
    }
  }
  return [...roles];
}
