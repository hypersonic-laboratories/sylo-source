/**
 * The kind of row a list estimates the height of (Legend List's `getItemType`): rows of one type are estimated from the measured ones of that type,
 * so a row read from further back, not drawn yet, is placed close to the height it will measure and the rows below it hardly move when it is.
 * A message's height follows its words, so the type says how long they are, in steps a quarter longer each. A step none of the drawn rows has been
 * measured at yet is estimated from the nearest step that has: with no measured row of its own, the list would place it at its one fixed guess.
 */
import type { ChatItem } from "./store";

const STEP = Math.log(1.25);
/** The steps (by kind) a row has been measured at. */
const measured = new Map<string, Set<number>>();

const kindOf = (item: ChatItem): string => item.kind;
/** A reply still being written: its words grow under the list, so it is no length of reply to estimate others from (and it is not told by length). */
const isLive = (item: ChatItem): boolean => item.kind === "assistant" && !item.textDone;
const wordsOf = (item: ChatItem): number => ("text" in item && typeof item.text === "string" ? item.text.length : 0);
const stepOf = (item: ChatItem): number => Math.floor(Math.log(wordsOf(item) + 20) / STEP);

/** A row of this kind and length has been drawn and measured: rows like it are estimated from it from now on. */
export function noteMeasured(item: ChatItem): void {
  if (isLive(item)) return;
  const kind = kindOf(item);
  const steps = measured.get(kind) ?? new Set<number>();
  steps.add(stepOf(item));
  measured.set(kind, steps);
}

/** Forgets what was measured (a chat of another width starts over; the tests start clean). */
export function forgetMeasured(): void {
  measured.clear();
}

/** The row's kind and step of length, the nearest measured step when its own has none. */
export function itemType(item: ChatItem): string {
  if (isLive(item)) return "assistant:live";
  const kind = kindOf(item);
  const step = stepOf(item);
  const steps = measured.get(kind);
  if (steps === undefined || steps.has(step)) {
    return `${kind}:${step}`;
  }
  let nearest = step;
  let gap = Number.POSITIVE_INFINITY;
  for (const each of steps) {
    const apart = Math.abs(each - step);
    if (apart < gap || (apart === gap && each < nearest)) {
      gap = apart;
      nearest = each;
    }
  }
  return `${kind}:${nearest}`;
}
