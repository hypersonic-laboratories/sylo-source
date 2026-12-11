/**
 * A block's picks as the rows of one list: each `Fare` is a flight row and each `Stay` a stay row, in a single panel with hairline
 * rows (./UiPicks). Only facts cross: what a fare or stay does not say stays unsaid on its row (no date, no seat, no room) and is left
 * out, never invented.
 *
 *   Fare("JetBlue", "SFO", "JFK", "12:30pm", "9:06pm", "5h 36m", "Nonstop", "$313", "Bag extra", "Kayak")
 *     -> a row: the airline's disc, "12:30pm SFO - 9:06pm JFK", "JetBlue - 5h 36m - Nonstop", "Lowest fare - Bag extra - Kayak", "$313"
 *   Stay("Wythe Hotel", "Williamsburg", "$289 a night", "9.1", "Free cancellation", "Booking.com")
 *     -> a row: a photo (when the row has one), the name, the area, "Free cancellation - Booking.com", "$289" with "a night" under it
 *
 * A row is called out in words only where the list can prove it by numbers: "Lowest fare" and "Fastest" on a flight, from bare amounts in one currency and
 * from durations. A stay is never called out: what a price is for ("a night", "total") is in words, and no word is read. It is never a colour that urges, and
 * a lone result or a list of equals has none. A stay's rating is not drawn: the app shows a rating only when its site verifies its reviewers, which a block
 * cannot say (its plain text keeps it).
 *
 * A price as a model writes it carries what it is for ("$578 total for 2 nights", "$1,313.99 total with taxes"). The row's price is the amount alone, and the
 * rest sits small under it, so a long price never takes the name's room. A stay's note may hold several facts split by " - ": a part that is a range of dates
 * (a shape) is drawn beside the area, and the rest, cancellation terms included, is why it is worth a look, in the words it came in.
 */

import { plural, t } from "@lingui/core/macro";
import { UI_LIMITS, type UiAction, type UiFare, type UiNode, type UiStay } from "@sylo/protocol/client/ui";
import { choiceKey } from "./blocks";

const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?";
const AMOUNT = /(?:[A-Z]{1,3})?[$€£¥₹]\s?\d[\d,]*(?:\.\d+)?(?:\s?[kK])?|\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP|CAD|AUD|CHF|JPY)\b/;
const tidy = (text: string) =>
  text
    .replace(/^[\s,;:·–—-]+|[\s,;:·–—-]+$/g, "")
    .replace(/^\((.*)\)$/, "$1")
    .trim();

/**
 * "$578 total for 2 nights" is "$578" with "total for 2 nights" under it; "$313" stays as it is. A price with no amount in it keeps its first
 * word big and the rest under it, so the card never holds a sentence on the price's line.
 */
export function splitPrice(text: string): { display: string; note?: string } {
  const price = text.trim();
  const found = AMOUNT.exec(price);
  let display: string;
  let rest: string;
  if (found) {
    const before = price.slice(0, found.index).trim();
    // a word before the amount ("From", "Was $400, now $289") may change what the amount is, and none is read: the price stays whole
    if (before !== "") {
      return { display: price };
    }
    display = price.slice(0, found.index + found[0].length);
    rest = price.slice(found.index + found[0].length);
  } else {
    const [first = price, ...others] = price.split(/\s+/);
    display = first;
    rest = others.join(" ");
  }
  const note = tidy(rest);
  return { display, ...(note ? { note } : {}) };
}

/** The IATA codes of the airlines a flight search most often returns: a disc with the code a boarding pass prints, where one is known. */
const CODES: Record<string, string> = {
  jetblue: "B6",
  delta: "DL",
  alaska: "AS",
  american: "AA",
  united: "UA",
  southwest: "WN",
  spirit: "NK",
  frontier: "F9",
  "sun country": "SY",
  hawaiian: "HA",
  "air canada": "AC",
  lufthansa: "LH",
  "british airways": "BA",
  "air france": "AF",
  klm: "KL",
  emirates: "EK",
  easyjet: "U2",
  ryanair: "FR",
  tap: "TP",
  "scandinavian airlines": "SK",
  sas: "SK",
};

/** "JetBlue" is B6 and "American Airlines" AA, as printed on a boarding pass; an airline not listed gets two letters of its name. */
export function airlineLetters(airline: string): string {
  const name = airline.trim().toLowerCase();
  const known = CODES[name] ?? CODES[name.replace(/\s+(airlines?|airways)$/, "")];
  if (known) return known;
  const words = airline.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words.slice(0, 2).map((w) => w[0] ?? "") : [...(words[0] ?? "?")].slice(0, 2);
  return letters.join("").toUpperCase();
}

const DATES = new RegExp(
  `^(?:\\w{3},?\\s+)?(?:${MONTH}\\s+\\d{1,2}(?:,?\\s+\\d{4})?\\s*(?:to|through|until|[-\u2013\u2014])\\s*(?:${MONTH}\\s+)?\\d{1,2}(?:,?\\s+\\d{4})?|\\d{1,2}\\s*(?:to|through|[-\u2013\u2014])\\s*\\d{1,2}\\s+${MONTH}(?:\\s+\\d{4})?)(?:\\s*\\(.*\\))?$`,
  "i",
);

/** A stay's note read as its facts: the dates (a shape, never a word), and the rest in the words it came in. A cancellation term is never read out of words: it stays in them. */
export function readStayNote(note: string | undefined): { dates?: string; rest: string } {
  let dates: string | undefined;
  const rest: string[] = [];
  for (const part of (note ?? "").split(/\s·\s/).map((p) => p.trim())) {
    if (!dates && DATES.test(part)) dates = part;
    else if (part) rest.push(part);
  }
  return { ...(dates ? { dates } : {}), rest: rest.join(" · ") };
}

/** A price that is exactly an amount, and the symbol it is in: "$1,313.99" is 1313.99 in "$", "180 EUR" 180 in "EUR". Any other words make it none. */
export function amountOf(price: string): { value: number; unit: string } | undefined {
  const found = new RegExp(`^(?:${AMOUNT.source})$`).exec(price.trim());
  if (!found) return undefined;
  // "€1.299" or "1.299 EUR" (dots in threes, no comma) is how much of the world writes a thousand: it is not 1.299, and nothing here can tell, so it is no amount
  if (/^\d{1,3}(?:\.\d{3})+$/.test(/\d[\d,.]*/.exec(found[0])?.[0] ?? "")) return undefined;
  const value = Number(found[0].replace(/[^0-9.]/g, ""));
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const unit = found[0].replace(/[\d\s,.kK]/g, "");
  return { value: /\d\s?[kK]$/.test(found[0]) ? value * 1000 : value, unit };
}

/** "5h 36m" is 336, "2h" 120, "45m" 45; a duration in other words is no number, so it is never ranked. */
export function minutesOf(duration: string): number | undefined {
  const text = duration.trim();
  const match = /^(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:utes?)?)?)?$/i.exec(text);
  if (!match || (match[1] === undefined && match[2] === undefined)) return undefined;
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

/** The places in `values` that hold its lowest number, all of them if tied; none when there is nothing to tell apart (under two, or all equal). */
function lowest(values: readonly (number | undefined)[]): Set<number> {
  const known = values.filter((v): v is number => v !== undefined);
  if (known.length < 2 || known.length !== values.length) return new Set();
  const best = Math.min(...known);
  if (known.every((v) => v === best)) return new Set();
  return new Set(known.flatMap((v, i) => (v === best ? [i] : [])));
}

/** One flight as a row. */
export type FareRow = {
  key: string;
  airline: string;
  /** The two letters on the airline's disc. */
  letters: string;
  from: string;
  to: string;
  departs: string;
  arrives: string;
  duration: string;
  stops: string;
  /** The amount alone ("$1,313.99"). */
  price: string;
  /** What the price is for, small under it ("total with taxes"). */
  priceNote?: string;
  /** "Lowest fare", "Fastest", or both: said in words, where the list proves it. */
  tags: string[];
  /** What the fare includes and where its price is from. */
  line: string;
  /** The row said whole, for a screen reader. */
  spoken: string;
};

/** One place to stay as a row. */
export type StayRow = {
  key: string;
  name: string;
  area: string;
  /** The amount alone ("$578"). */
  price: string;
  /** What the price is for, as written, small under it ("a night", "total for 2 nights"). */
  priceNote?: string;
  dates?: string;
  /** "Lowest price", where the list proves it. */
  tags: string[];
  /** Why it is worth a look, and where its price is from. */
  line: string;
  /** A picture of the place, from a source that vouches for it. The block carries none, so a stay has one only when the app is given it. */
  photo?: string;
  spoken: string;
};

/** The picks of a block drawn as one list. */
export type Picks =
  | { kind: "fares"; head: string; sub: string; rows: FareRow[]; items: PickItem[]; more: number }
  | { kind: "stays"; head: string; sub: string; rows: StayRow[]; items: PickItem[]; more: number };

/** What a pick sends when tapped: the choice's title is the words, and the action the block gave. */
export type PickItem = { title: string; action: UiAction };

const join = (parts: (string | undefined)[], by = " \u00b7 ") => parts.filter(Boolean).join(by);

/**
 * Rows for fares: the flights, in the block's order, with the call-outs the list proves. Every fare in `fares` is ranked, shown or not, but
 * only the first `shown` are drawn: a cheaper fare behind "and N more" leaves the shown ones with no call-out rather than a false one.
 */
export function fareRows(fares: readonly UiFare[], index: number, shown = fares.length): FareRow[] {
  const amounts = fares.map((f) => (splitPrice(f.price).note === undefined ? amountOf(f.price) : undefined));
  const sameUnit = amounts.every((a) => a !== undefined) && new Set(amounts.map((a) => a?.unit)).size === 1;
  const cheapest = sameUnit ? lowest(amounts.map((a) => a?.value)) : new Set<number>();
  const fastest = lowest(fares.map((f) => minutesOf(f.duration)));
  return fares.slice(0, shown).map((fare, i) => {
    const { display, note } = splitPrice(fare.price);
    const tags = [cheapest.has(i) ? t`Lowest fare` : undefined, fastest.has(i) ? t`Fastest` : undefined].filter((tag): tag is string => tag !== undefined);
    const line = join([fare.note, fare.source]);
    return {
      key: choiceKey(index, i),
      airline: fare.airline,
      letters: airlineLetters(fare.airline),
      from: fare.from,
      to: fare.to,
      departs: fare.departs,
      arrives: fare.arrives,
      duration: fare.duration,
      stops: fare.stops,
      price: display,
      ...(note ? { priceNote: note } : {}),
      tags,
      line,
      spoken: join(
        [
          `${fare.airline}, ${fare.departs} ${fare.from} to ${fare.arrives} ${fare.to}`,
          fare.duration,
          fare.stops,
          fare.price,
          ...tags,
          fare.note,
          fare.source ? `from ${fare.source}` : undefined,
        ],
        ", ",
      ),
    };
  });
}

/**
 * Rows for stays, with the dates read out of each note by their shape. What a price is for ("a night", "total") and the terms ("Free cancellation") stay in the
 * words as written: no word is read, so no row is called out as the lowest price (a total and a night's price cannot be told apart without reading them).
 */
export function stayRows(stays: readonly UiStay[], index: number, shown = stays.length): StayRow[] {
  return stays.slice(0, shown).map((stay, i) => {
    const { display, note } = splitPrice(stay.price);
    const facts = readStayNote(stay.note);
    return {
      key: choiceKey(index, i),
      name: stay.name,
      area: stay.area,
      price: display,
      ...(note ? { priceNote: note } : {}),
      ...(facts.dates ? { dates: facts.dates } : {}),
      tags: [],
      line: join([facts.rest, stay.source]),
      spoken: join([`${stay.name}, ${stay.area}`, stay.price, facts.dates, facts.rest, stay.source ? t`from ${{ source: stay.source }}` : undefined], ", "),
    };
  });
}

/** A picture that may be drawn: an https address (the app never fetches over plain http), or this machine's own server while developing. */
export function photoSource(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (/^https:\/\/[^\s/]+\//.test(url)) return url;
  const dev = (globalThis as { __DEV__?: boolean }).__DEV__ === true;
  return dev && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(url) ? url : undefined;
}

/** The row's weight when its block has been answered: a row passed over steps back, less far in the dark where faded words are harder to read. */
export function passedOpacity(state: "open" | "chosen" | "passed" | "unavailable", dark: boolean): number {
  if (state !== "passed" && state !== "unavailable") return 1;
  return dark ? 0.7 : 0.5;
}

/**
 * The amount of the cheapest, in the words it was written, when every one of `prices` is a bare amount in one currency, and the cheapest is
 * among the first `shown` (a "from" the list below does not show would be a number nobody can find).
 */
function fromAmount(prices: readonly string[], shown = prices.length): string | undefined {
  const amounts = prices.map(amountOf);
  if (amounts.length === 0 || amounts.some((a) => a === undefined) || new Set(amounts.map((a) => a?.unit)).size !== 1) return undefined;
  const best = Math.min(...amounts.map((a) => a?.value ?? Number.POSITIVE_INFINITY));
  return prices.slice(0, shown).find((p) => amountOf(p)?.value === best);
}

/** The facts a block of picks draws, the first `UI_LIMITS.picksShown` of them, and how many more it holds. */
export function picksOf(node: Extract<UiNode, { type: "Fares" | "Stays" }>, index: number): Picks {
  if (node.type === "Fares") {
    const fares = node.fares.slice(0, UI_LIMITS.picksShown);
    const bare = node.fares.map((f) => (splitPrice(f.price).note === undefined ? f.price : ""));
    const cheapest = bare.every(Boolean) ? fromAmount(bare, fares.length) : undefined;
    const routes = [...new Set(fares.map((f) => `${f.from} to ${f.to}`))];
    const kind = fares.length === 1 ? "flight" : "flights";
    return {
      kind: "fares",
      head: node.title ?? (routes.length === 1 ? (routes[0] ?? "") : ""),
      sub: join([`${fares.length} ${kind}`, cheapest ? `from ${cheapest}` : undefined]),
      rows: fareRows(node.fares, index, fares.length),
      items: fares.map((f) => ({ title: f.action.kind === "reply" ? f.action.text : f.airline, action: f.action })),
      more: node.fares.length - fares.length,
    };
  }
  const stays = node.stays.slice(0, UI_LIMITS.picksShown);
  const all = stayRows(node.stays, index);
  const rows = all.slice(0, stays.length);
  return {
    kind: "stays",
    head: node.title ?? "",
    sub: plural(stays.length, { one: "# stay", other: "# stays" }),
    rows,
    items: stays.map((s) => ({ title: s.action.kind === "reply" ? s.action.text : s.name, action: s.action })),
    more: node.stays.length - stays.length,
  };
}

/**
 * What a screen reader hears of a row: a row you can pick says what picking does; the one you picked is "selected" and not dimmed or
 * unavailable (it is the answer, not a dead control); only a row passed over, or one this device cannot open, is disabled.
 */
export function rowAccess(state: "open" | "chosen" | "passed" | "unavailable"): { disabled: boolean; selected: boolean; hint?: string } {
  return { disabled: state === "passed" || state === "unavailable", selected: state === "chosen", ...(state === "open" ? { hint: t`Picks this one` } : {}) };
}
