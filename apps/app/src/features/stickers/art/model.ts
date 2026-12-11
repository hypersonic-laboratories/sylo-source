/**
 * A sticker's art, as data (the stickers design, "Art direction"): which still pose the creature holds and which prop it has for each
 * sticker, where the creature and the prop sit on each shape, the pack's face colour, and the seeded tilt the book sticks it at. Pure, so
 * it is tested (model.test.ts); StickerArt.tsx draws from it.
 *
 * Every sticker is drawn in a 120-unit box: the pack's die-cut shape (shapes.ts) inside it, the person's creature in a still pose (the rig's
 * AvatarSvg) filling about 70% of the shape, and a prop (props.ts) over its paw. The creature is the person's current one (./look.ts), passed in
 * by the caller; the look the book records with an earned sticker is history and is never drawn.
 *
 * The catalog (@sylo/protocol/client/stickers) says each sticker's pack and finish; this file adds only what the app draws. A test fails
 * when the catalog gains a sticker without a pose and a prop here, or words in ./words.ts.
 */
import { STICKER_PACK_SHAPES, type StickerFinish, type StickerPack, type StickerShape, stickerFor } from "@sylo/protocol/client/stickers";

import type { AvatarState } from "../../../presence/rig/pose";
import type { PropName } from "./props";

/** How a sticker is shown (earned, locked or secret): the words' own (core/stickers/words.ts), so the art and the words never differ. */
export type { StickerState } from "../../../core/stickers/words";

/** What a sticker draws: the creature's still pose and the prop it holds. */
export type StickerPick = { readonly pose: AvatarState; readonly prop: PropName };

/**
 * Each sticker's pose and prop, as the design's tables pick them. The providers share their category's glyph (an envelope for mail), never
 * a brand's logo; the name under the sticker says which.
 */
export const ART: Readonly<Record<string, StickerPick>> = Object.freeze({
  // Hello
  "hello-named": { pose: "wave", prop: "name-tag" },
  "hello-kept-words": { pose: "guard", prop: "ribboned-paper" },
  "hello-connected": { pose: "happy", prop: "plug" },
  "hello-imported": { pose: "working", prop: "moving-box" },
  "hello-autonomy": { pose: "thinking", prop: "dial" },
  "hello-first-words": { pose: "phoneTalk", prop: "speech-bubble" },
  "hello-introduced": { pose: "wave", prop: "bouquet" },
  "hello-feed": { pose: "idle", prop: "morning-paper" },
  // Everyday
  "day-looked-up": { pose: "thinking", prop: "magnifier" },
  "day-your-yes": { pose: "guard", prop: "check-seal" },
  "day-sent": { pose: "wave", prop: "winged-envelope" },
  "day-routine": { pose: "idle", prop: "alarm-clock" },
  "day-while-away": { pose: "sleeping", prop: "little-moon" },
  "day-bagged": { pose: "happy", prop: "shopping-bag" },
  "day-card": { pose: "guard", prop: "card" },
  "day-penciled": { pose: "working", prop: "calendar-page" },
  "day-ran-now": { pose: "happy", prop: "play-button" },
  "day-done": { pose: "happy", prop: "clipboard" },
  // Together
  "tog-side-chat": { pose: "phoneTalk", prop: "two-bubbles" },
  "tog-replied": { pose: "thinking", prop: "reply-bubble" },
  "tog-steered": { pose: "working", prop: "ship-wheel" },
  "tog-reacted": { pose: "happy", prop: "heart" },
  "tog-sylo-reacted": { pose: "wave", prop: "party-popper" },
  "tog-pinned": { pose: "idle", prop: "push-pin" },
  // Memory
  "mem-noted": { pose: "idle", prop: "pencil" },
  "mem-your-words": { pose: "wave", prop: "quill" },
  "mem-ten": { pose: "happy", prop: "ten-tag" },
  "mem-hundred": { pose: "happy", prop: "card-stack" },
  "mem-page-one": { pose: "thinking", prop: "open-book" },
  "mem-small-world": { pose: "idle", prop: "globe" },
  "mem-big-world": { pose: "wave", prop: "orbit-globe" },
  "mem-house-rules": { pose: "guard", prop: "house" },
  "mem-thousand": { pose: "happy", prop: "treasure-chest" },
  "mem-world-born": { pose: "idle", prop: "sprout-globe" },
  "mem-just-so": { pose: "thinking", prop: "eraser" },
  "mem-your-page": { pose: "working", prop: "pen-page" },
  "mem-kept-current": { pose: "idle", prop: "watering-can" },
  "mem-shelf": { pose: "happy", prop: "bookshelf" },
  // Connections
  "link-gmail": { pose: "happy", prop: "envelope" },
  "link-outlook": { pose: "happy", prop: "envelope" },
  "link-mac": { pose: "working", prop: "pointer" },
  "link-three": { pose: "wave", prop: "three-plugs" },
  // Rhythm
  "beat-three": { pose: "happy", prop: "flame-three" },
  "beat-week": { pose: "happy", prop: "calendar-strip" },
  "beat-month": { pose: "wave", prop: "full-calendar" },
  "beat-two-weeks": { pose: "happy", prop: "paper-chain" },
  "beat-ten-days": { pose: "idle", prop: "beads" },
  "beat-weekend": { pose: "wave", prop: "picnic-basket" },
  // Secret
  "sec-night-owl": { pose: "sleeping", prop: "moon-stars" },
  "sec-early-bird": { pose: "wave", prop: "sunrise" },
  "sec-second-thoughts": { pose: "thinking", prop: "boomerang" },
  "sec-hold-on": { pose: "needsYou", prop: "stop-hand" },
  "sec-not-that-one": { pose: "guard", prop: "crossed-card" },
  "sec-one-year": { pose: "happy", prop: "cake" },
  "sec-all-in": { pose: "happy", prop: "rocket" },
  "sec-full-set": { pose: "happy", prop: "trophy" },
  "sec-new-year": { pose: "wave", prop: "sparkler" },
});

/** What an id this app doesn't know draws (a newer catalog's sticker): a happy creature with a sparkle, on a plain paper circle. */
const NEWER: StickerPick = { pose: "happy", prop: "sparkle" };

/** Everything the art needs for one sticker id. */
export type StickerArtSpec = StickerPick & {
  readonly shape: StickerShape;
  readonly finish: StickerFinish;
  readonly pack: StickerPack | undefined;
  /** False: the catalog doesn't know this id (a newer sticker); it is drawn plainly, never dropped. */
  readonly known: boolean;
};

/** The art for sticker `id`: its pose and prop, its pack's shape, its finish. An unknown id gets a plain paper circle. */
export function artFor(id: string): StickerArtSpec {
  const sticker = stickerFor(id);
  const pick = ART[id];
  if (!sticker || !pick) return { ...NEWER, shape: "circle", finish: "paper", pack: sticker?.pack, known: false };
  return { ...pick, shape: STICKER_PACK_SHAPES[sticker.pack], finish: sticker.finish, pack: sticker.pack, known: true };
}

/** The most a sticker leans either way in the book, in degrees. */
export const TILT_MAX = 4;

/**
 * The tilt (degrees, −4 to +4, to a tenth) the book sticks sticker `id` at, as if stuck on a page by hand. Seeded from the id (FNV-1a), so
 * a sticker always leans the same way on every device and every visit, and neighbours lean differently.
 */
export function stickerTilt(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const steps = TILT_MAX * 20; // tenths of a degree either side of zero
  const tilt = ((hash % (steps + 1)) - steps / 2) / 10;
  return tilt === 0 ? 0 : tilt; // never −0
}

/** Where the creature's box sits on a shape (units of the 120 box): its left, its top and its side (the rig's 200-unit box scaled in). */
export type CreatureSpot = { readonly x: number; readonly y: number; readonly size: number };

/**
 * The creature on each shape. The rig's character fills the lower three quarters of its box (room above its head for bubbles), so the box
 * is set a little high and wider than the shape's middle: the character itself comes out at about 70% of the shape. The star's arms leave
 * less room, so its creature is smaller; the ticket is short and its tear line is on the right, so its creature is smaller too and sits
 * left of centre.
 */
export const CREATURE_SPOTS: Readonly<Record<StickerShape, CreatureSpot>> = Object.freeze({
  circle: { x: 13, y: 8, size: 94 },
  "rounded-square": { x: 12, y: 8, size: 96 },
  "speech-bubble": { x: 16, y: 4, size: 88 },
  "dog-eared-page": { x: 13, y: 9, size: 94 },
  "ticket-stub": { x: 9, y: 16, size: 82 },
  "scalloped-badge": { x: 15, y: 10, size: 90 },
  star: { x: 19, y: 18, size: 82 },
});

/** Where the prop sits for a pose (its centre and side, units of the 120 box), and how far it turns. */
export type PropSpot = { readonly x: number; readonly y: number; readonly size: number; readonly turn: number };

/**
 * The prop over the creature's paw, per pose. Most poses hold a paw low on the right, so the prop sits at the lower right, overlapping it;
 * thinking and needing you raise that paw, so the prop sits low in the other, on the left; sleeping and talking keep their paws busy, so
 * the prop floats by the head (a moon over a sleeper, a bubble by a talker).
 */
export const PROP_SPOTS: Readonly<Record<AvatarState, PropSpot>> = Object.freeze({
  idle: { x: 84, y: 84, size: 36, turn: 8 },
  thinking: { x: 36, y: 86, size: 34, turn: -8 },
  working: { x: 86, y: 86, size: 34, turn: 6 },
  wave: { x: 82, y: 84, size: 36, turn: 10 },
  happy: { x: 86, y: 82, size: 36, turn: 8 },
  needsYou: { x: 34, y: 82, size: 36, turn: -6 },
  sleeping: { x: 86, y: 34, size: 32, turn: 10 },
  guard: { x: 84, y: 86, size: 36, turn: 6 },
  offline: { x: 84, y: 86, size: 34, turn: 0 },
  phone: { x: 84, y: 84, size: 34, turn: 6 },
  phoneTalk: { x: 86, y: 36, size: 34, turn: 6 },
  // both paws up at its eyes: the prop rests low on the right, by its feet
  covering: { x: 84, y: 88, size: 34, turn: 6 },
});

/**
 * Where the prop sits for `pose` on `shape`, inside the die-cut (fit.test.ts checks every sticker's prop, stroke and all, against its
 * shape's own outline):
 * - On a star the arms are narrow and its top is the creature's head, so a prop placed for a round shape would hang off an arm or cover
 *   the face: it sits low, a little smaller, where a lower arm meets the middle (the right one, or the left for the poses that hold it on
 *   the left).
 * - A circle and a scalloped badge curve in at the corners where the prop sits, so it comes in toward the middle a little.
 * - A speech bubble's body is shorter than the box (its tail takes the bottom), so the prop rises and comes in a little.
 */
export function propSpotOn(pose: AvatarState, shape: StickerShape): PropSpot {
  const spot = PROP_SPOTS[pose];
  if (shape === "star") return { x: spot.x < 60 ? 47 : 73, y: 82, size: 29, turn: spot.turn };
  // A speech bubble's body ends above its tail: the prop rises and comes in a little, off the rounded corners.
  if (shape === "speech-bubble") return { ...spot, x: round1(60 + (spot.x - 60) * (1 - ROUND_PULL)), y: spot.y - 10 };
  if (shape === "circle" || shape === "scalloped-badge") {
    const pull = 1 - ROUND_PULL;
    return { ...spot, x: round1(60 + (spot.x - 60) * pull), y: round1(60 + (spot.y - 60) * pull) };
  }
  return spot;
}

/** How far a prop comes in toward the middle on a round shape (a share of its distance from the centre). */
const ROUND_PULL = 0.12;
const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Each pack's face: a pale paper the creature reads on, the same in both themes (a sticker is a thing, not a surface). */
const FACES: Readonly<Record<StickerPack, string>> = Object.freeze({
  hello: "#FBEFD9",
  everyday: "#E3EEF8",
  together: "#FCE4EF",
  memory: "#F6F1E4",
  connections: "#E0F2EA",
  rhythm: "#FCE6DC",
  secret: "#ECE6F7",
});

/** The face colour of a sticker of `pack` (a plain cream for an id the catalog doesn't know). */
export function faceOf(pack: StickerPack | undefined): string {
  return pack ? FACES[pack] : "#F4F1EC";
}

/** The holo sheen's colours, round the wheel (a conic rainbow drawn as wedges: react-native-svg has no conic gradient). */
export const HOLO_COLORS = [
  "#FF5E5E",
  "#FFA24D",
  "#FFE15A",
  "#9BE564",
  "#4CD9A0",
  "#4CC9E6",
  "#5C9DFF",
  "#7D7BFF",
  "#B077FF",
  "#E46BEA",
  "#FF6FB5",
  "#FF6F86",
] as const;

/** One wedge of the holo sheen: its path and colour. */
export type HoloWedge = { readonly d: string; readonly color: string };

/**
 * The holo sheen for a sticker at `tilt` degrees: a rainbow wheel of wedges about a centre that slides with the tilt and turns with it, so
 * tilting a holo sticker (the book's seeded lean, or a drag in the detail view) moves its colours, as a real one catches the light. The
 * wedges reach past the box; StickerArt clips them to the shape and lays them over the face at a quarter strength.
 */
export function holoWedges(tilt: number): HoloWedge[] {
  const cx = 60 + tilt * 4;
  const cy = 60 - tilt * 2.5;
  const turn = (tilt * 9 * Math.PI) / 180;
  const reach = 130;
  const count = HOLO_COLORS.length;
  const round = (value: number) => Math.round(value * 10) / 10;
  return HOLO_COLORS.map((color, i) => {
    const a0 = turn + (i / count) * Math.PI * 2;
    const a1 = turn + ((i + 1) / count) * Math.PI * 2;
    const d = `M${round(cx)} ${round(cy)} L${round(cx + reach * Math.cos(a0))} ${round(cy + reach * Math.sin(a0))} L${round(cx + reach * Math.cos(a1))} ${round(cy + reach * Math.sin(a1))} Z`;
    return { d, color };
  });
}

/** The light sweep a foil or holo sticker plays once as it appears: how long it takes (ms), and where the band starts and ends (units). */
export const SWEEP = { ms: 900, delay: 120, from: -70, to: 170, width: 28 } as const;
