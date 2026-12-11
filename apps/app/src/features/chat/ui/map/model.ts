/**
 * What a `Map` block (client protocol, rules 1098 to 1100) is, as the card draws it: one card for each spot, a pin for each spot that code placed, and the actions a spot
 * can honestly have. Pure, so the card's rules are tested without a map.
 *
 *   A lone spot is A; a spot with no `at` is listed with no pin, and a map with no pin at all is the cards alone.
 *   Directions needs only the address; Website, Book and Call appear only for the `url`, `book` and `phone` the block has; the draft only for an `action`.
 *   A distance is the device's, computed from the two `at`s: never a number a model wrote.
 */
import { spotLetter, UI_LIMITS, type UiAnchor, type UiNode, type UiPin, type UiSpot } from "@sylo/protocol/client/ui";

export type MapNode = Extract<UiNode, { readonly type: "Map" }>;

export interface SpotCard {
  readonly index: number;
  readonly letter: string;
  readonly spot: UiSpot;
  /** Where its pin goes; absent for a spot code could not place. */
  readonly pin?: UiPin;
  /** "350 m", from the anchor; absent without both pins. */
  readonly away?: string;
}

const RADIUS_M = 6_371_000;
const rad = (degrees: number) => (degrees * Math.PI) / 180;

/** The great-circle distance between two pins, in metres. */
export function distanceM(a: UiPin, b: UiPin): number {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A distance as a person says it: metres to the nearest ten under a kilometre, kilometres to one place under ten, whole kilometres after. */
export function distanceWords(metres: number, locale?: string): string {
  const format = (value: number, unit: "meter" | "kilometer", digits: number) =>
    new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: digits }).format(value);
  if (metres < 1000) return format(Math.max(10, Math.round(metres / 10) * 10), "meter", 0);
  return format(metres / 1000, "kilometer", metres < 10_000 ? 1 : 0);
}

export function cardsOf(map: MapNode, locale?: string): SpotCard[] {
  return map.spots.slice(0, UI_LIMITS.mapSpots).map((spot, index) => ({
    index,
    letter: spotLetter(index),
    spot,
    ...(spot.at === undefined ? {} : { pin: spot.at }),
    ...(spot.at !== undefined && map.anchor?.at !== undefined ? { away: distanceWords(distanceM(map.anchor.at, spot.at), locale) } : {}),
  }));
}

/** The pins to draw: the spots that were placed, each with the letter its place in the list gives it. */
export function pinsOf(cards: readonly SpotCard[]): { readonly index: number; readonly letter: string; readonly at: UiPin }[] {
  return cards.flatMap((card) => (card.pin === undefined ? [] : [{ index: card.index, letter: card.letter, at: card.pin }]));
}

export interface SpotActions {
  /** The spot's address and name, opened in Maps after the person sees the link. Always: it needs only the address. */
  readonly directions: true;
  readonly website?: string;
  readonly book?: string;
  readonly call?: string;
  /** The words the spot's own button puts in the composer, unsent; `label` is the spot's `ask`, or the device's own copy when it has none. */
  readonly draft?: { readonly text: string; readonly label?: string };
}

export function actionsOf(spot: UiSpot): SpotActions {
  return {
    directions: true,
    ...(spot.url === undefined ? {} : { website: spot.url }),
    ...(spot.book === undefined ? {} : { book: spot.book }),
    ...(spot.phone === undefined ? {} : { call: spot.phone }),
    ...(spot.action === undefined ? {} : { draft: { text: spot.action.text, ...(spot.ask === undefined ? {} : { label: spot.ask }) } }),
  };
}

/** The `tel:` address of a phone number as a block writes it (digits, `+`, `-`, brackets, spaces): digits and a leading plus, built by the device after asking. */
export function telOf(phone: string): string {
  const plus = phone.trim().startsWith("+") ? "+" : "";
  return `tel:${plus}${phone.replace(/\D/gu, "")}`;
}

export interface MapPoint {
  readonly lat: number;
  readonly lng: number;
}

export interface Pad {
  readonly t: number;
  readonly r: number;
  readonly b: number;
  readonly l: number;
}

export interface MapView {
  readonly center: MapPoint;
  readonly zoom: number;
}

const TILE = 256;
const lngToX = (lng: number, z: number) => ((lng + 180) / 360) * TILE * 2 ** z;
const latToY = (lat: number, z: number) => {
  const s = Math.sin(rad(lat));
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z;
};
const xToLng = (x: number, z: number) => (x / (TILE * 2 ** z)) * 360 - 180;
const yToLat = (y: number, z: number) => {
  const n = Math.PI - (2 * Math.PI * y) / (TILE * 2 ** z);
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
};

export const pointOf = (pin: UiPin): MapPoint => ({ lat: pin[0], lng: pin[1] });
export const anchorPoint = (anchor: UiAnchor | undefined): MapPoint | undefined => (anchor?.at === undefined ? undefined : pointOf(anchor.at));

/**
 * Every point stays in frame; the centre leans `lean` of the way from the middle of them to `focus`, so the map follows a selection without losing the others
 * (the design's pager). `zoom` is in 256 px tiles, as the pins' own projection is; a surface whose zoom is of 512 px tiles takes one off.
 */
export function leanFit(points: readonly MapPoint[], focus: MapPoint, lean: number, width: number, height: number, pad: Pad, maxZoom = 16.2): MapView {
  const xs = points.map((p) => lngToX(p.lng, 0));
  const ys = points.map((p) => latToY(p.lat, 0));
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const my = (Math.min(...ys) + Math.max(...ys)) / 2;
  const cx = mx + (lngToX(focus.lng, 0) - mx) * lean;
  const cy = my + (latToY(focus.lat, 0) - my) * lean;
  const reach = (spread: number, half: number) => Math.log2(Math.max(half, 8) / Math.max(spread, 1e-9));
  const dxL = Math.max(...xs.map((x) => Math.max(cx - x, 0)), 1e-9);
  const dxR = Math.max(...xs.map((x) => Math.max(x - cx, 0)), 1e-9);
  const dyT = Math.max(...ys.map((y) => Math.max(cy - y, 0)), 1e-9);
  const dyB = Math.max(...ys.map((y) => Math.max(y - cy, 0)), 1e-9);
  const zoom = Math.min(reach(Math.max(dxL, dxR), width / 2 - Math.max(pad.l, pad.r)), reach(Math.max(dyT, dyB), height / 2 - Math.max(pad.t, pad.b)), maxZoom);
  return { center: { lat: yToLat(cy, 0), lng: xToLng(cx, 0) }, zoom };
}

/** Where a point falls in a map of `width` by `height` showing `view`, in pixels from its top left. */
export function project(view: MapView, point: MapPoint, width: number, height: number): { readonly x: number; readonly y: number } {
  return {
    x: lngToX(point.lng, view.zoom) - lngToX(view.center.lng, view.zoom) + width / 2,
    y: latToY(point.lat, view.zoom) - latToY(view.center.lat, view.zoom) + height / 2,
  };
}

/**
 * The card a strip of cards rests on at `offset` (pt), or -1 while it is between cards. A move across several (to a pin's card, or the full-screen map's choice) passes
 * the others on the way, which are no choice: reported, each would select its card and send the strip back to it. The last card may rest short of its step, at `farthest`.
 */
export function restingCard(offset: number, step: number, last: number, farthest: number): number {
  "worklet";
  if (step <= 0) return -1;
  const card = Math.max(0, Math.min(last, Math.round(offset / step)));
  return Math.abs(offset - card * step) < 1 || Math.abs(offset - farthest) < 1 ? card : -1;
}

/** The pager's strip: a spot's card is at most this wide, and the next one peeks in by at least `PEEK` where the map is wide enough for it. */
export const CARD_WIDTH = 292;
export const CARD_GAP = 10;
export const CARD_PAD = 12;
const PEEK = 16;

/** A card's width and the strip's step in a map `width` wide (its measured width, not the screen's): one spot fills the map between its margins, several never run past them. */
export function cardMetrics(width: number, many: boolean): { readonly card: number; readonly step: number } {
  const card = many ? Math.max(0, Math.min(CARD_WIDTH, width - CARD_PAD * 2 - PEEK)) : Math.max(0, width - CARD_PAD * 2);
  return { card, step: card + CARD_GAP };
}
