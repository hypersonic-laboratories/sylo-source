// Lab: whether the target a watch asked for is already met, decided by code and never by the model. Pure: the target comes from the person's own words, the price from what the
// task gives, and the price counts only when the run actually read it. A verdict that is anything but a grounded "met" leaves the watch's card to open.

/** A price target read from the person's words: the side of `amount` the price must be on, and whether `amount` itself counts. */
export interface WatchTarget {
  readonly direction: "below" | "above";
  readonly inclusive: boolean;
  readonly amount: number;
}

export type WatchVerdict = "met" | "unmet" | "unknown";

/** Where a verdict's price came from: the task's `--price`, or the one amount in its closing reply. */
export type VerdictSource = "flag" | "reply" | "none";

// What a comparison word says; the nearest one before an amount (or "or less" after it) is the amount's.
const BEFORE: readonly { readonly pattern: RegExp; readonly direction: WatchTarget["direction"]; readonly inclusive: boolean }[] = [
  {
    pattern: /\b(?:at\s+or\s+(?:under|below)|at\s+most|no\s+more\s+than|(?:drops?|falls?|dips?|goes\s+down|gets?\s+down)\s+to)\s*$/iu,
    direction: "below",
    inclusive: true,
  },
  { pattern: /\b(?:at\s+or\s+(?:over|above)|at\s+least|(?:rises?|climbs?|goes\s+up|gets?\s+up)\s+to)\s*$/iu, direction: "above", inclusive: true },
  { pattern: /\b(?:under|below|beneath|less\s+than|lower\s+than|cheaper\s+than)\s*$/iu, direction: "below", inclusive: false },
  { pattern: /\b(?:over|above|more\s+than|higher\s+than|greater\s+than|exceeds?)\s*$/iu, direction: "above", inclusive: false },
];
const AFTER: readonly { readonly pattern: RegExp; readonly direction: WatchTarget["direction"] }[] = [
  { pattern: /^\s*(?:\p{Sc}|[a-z]{3,8}\s+)?\s*or\s+(?:less|under|below|lower|cheaper)\b/iu, direction: "below" },
  { pattern: /^\s*(?:\p{Sc}|[a-z]{3,8}\s+)?\s*or\s+(?:more|over|above|higher)\b/iu, direction: "above" },
];

/** A number as people write a price: an optional currency sign, digits with thousands commas, and up to two decimals. */
const AMOUNT = /(?<![\p{L}\p{N}.])(?:\p{Sc}\s?)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\p{N}])/gu;

function numberOf(whole: string | undefined, fraction: string | undefined): number | undefined {
  if (whole === undefined) {
    return undefined;
  }
  const value = Number(`${whole.replaceAll(",", "")}${fraction === undefined ? "" : `.${fraction}`}`);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * The comparison and the one amount in the person's own words ("under £60", "drops to $40", "below 60 euros", "£50 or less"), or undefined when there is no comparison word beside an
 * amount, or more than one: "between £40 and £60" and "in stock" are no target code can read.
 */
export function watchTarget(ownWords: string): WatchTarget | undefined {
  const found = new Map<string, WatchTarget>();
  for (const match of ownWords.matchAll(AMOUNT)) {
    const amount = numberOf(match[1], match[2]);
    if (amount === undefined) {
      continue;
    }
    const before = ownWords.slice(Math.max(0, match.index - 40), match.index).replace(/(?:\p{Sc}|\s)+$/u, "");
    // The nearest comparison before the amount wins ("drops to under £60" is "under").
    const nearest = BEFORE.map((each) => ({ each, at: each.pattern.exec(before)?.index ?? -1 }))
      .filter((hit) => hit.at >= 0)
      .sort((a, b) => b.at - a.at)[0];
    const after = AFTER.find((each) => each.pattern.test(ownWords.slice(match.index + match[0].length, match.index + match[0].length + 20)));
    let target: WatchTarget | undefined;
    if (nearest !== undefined) {
      target = { direction: nearest.each.direction, inclusive: nearest.each.inclusive, amount };
    } else if (after !== undefined) {
      target = { direction: after.direction, inclusive: true, amount };
    }
    if (target !== undefined) {
      found.set(`${target.direction}:${target.inclusive}:${target.amount}`, target);
    }
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}

/** The amounts a text carries, as numbers, in order. */
function amountsOf(text: string): number[] {
  return [...text.matchAll(AMOUNT)].flatMap((match) => numberOf(match[1], match[2]) ?? []);
}

const SAME = 0.005;
const same = (a: number, b: number): boolean => Math.abs(a - b) < SAME;

/** Whether a price shows in the text of a page the run read, whatever its sign or thousands commas. */
function read(price: number, reads: readonly string[]): boolean {
  return reads.some((text) => amountsOf(text).some((amount) => same(amount, price)));
}

/**
 * The one distinct amount of a closing reply that is not the target's own, or undefined when there is none or more than one. A bare whole number is no price ("the 2 editions"): an amount
 * needs a currency sign or a decimal part.
 */
export function replyPrice(reply: string, target: WatchTarget): number | undefined {
  const priced = [...reply.matchAll(AMOUNT)].flatMap((match) => {
    const amount = numberOf(match[1], match[2]);
    return amount !== undefined &&
      (match[2] !== undefined || /\p{Sc}/u.test(match[0]) || /^\s*(?:euros?|pounds?|dollars?|usd|gbp|eur)\b/iu.test(reply.slice(match.index + match[0].length)))
      ? [amount]
      : [];
  });
  const others = priced.filter((amount) => !same(amount, target.amount));
  const distinct = others.filter((amount, at) => others.findIndex((other) => same(other, amount)) === at);
  return distinct.length === 1 ? distinct[0] : undefined;
}

/**
 * Whether the target is met: `price` (the task's own, from `task finish --price`) or else the closing reply's one price, in either case only when `reads` (what the run read) hold
 * it. A price nothing read is a verdict of "unknown", which counts as unmet: the watch's card opens.
 */
export function watchVerdict(input: {
  readonly target: WatchTarget | undefined;
  readonly price?: number | undefined;
  readonly reads: readonly string[];
  readonly reply: string;
}): { readonly verdict: WatchVerdict; readonly source: VerdictSource } {
  const { target } = input;
  if (target === undefined) {
    return { verdict: "unknown", source: "none" };
  }
  const source: VerdictSource = input.price !== undefined ? "flag" : "reply";
  const price = input.price ?? replyPrice(input.reply, target);
  if (price === undefined || !read(price, input.reads)) {
    return { verdict: "unknown", source: price === undefined ? "none" : source };
  }
  return { verdict: reaches(target, price) ? "met" : "unmet", source };
}

/** Whether `price` is on the target's side of its amount (to the cent: a price is no more exact than that). */
function reaches(target: WatchTarget, price: number): boolean {
  const gap = target.direction === "below" ? target.amount - price : price - target.amount;
  return target.inclusive ? gap > -SAME : gap > SAME;
}
