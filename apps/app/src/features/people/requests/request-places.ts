/**
 * Where the request and question cards stand among the rows the main chat draws (the people spec, rule 69): under a row, or above the first one where the message a
 * card came after isn't loaded or isn't there any more. By card id alone, so a card that changes where it stands draws no other row again. Pure.
 */
import { type CardPlace, placed } from "@/core/people/request-cards";

/** A row of the chat, as far as a card's place goes: one of an old reply split over several messages has every `seq` of it. */
export interface PlaceRow {
  readonly id: string;
  readonly seq?: number;
  readonly seqs?: readonly number[];
}

export interface CardPlaces {
  /** The row the topmost cards stand above, by its id. */
  readonly above: ReadonlyMap<string, readonly string[]>;
  readonly below: ReadonlyMap<string, readonly string[]>;
}

export const NO_PLACES: CardPlaces = { above: new Map(), below: new Map() };

function seqOf(row: PlaceRow): number | undefined {
  return row.seqs === undefined || row.seqs.length === 0 ? row.seq : Math.min(...row.seqs);
}

/**
 * `windowed`: the rows are a stretch around an old message, with newer ones that aren't loaded, so a card written after the last of them stands further down than what
 * is on screen and is left out.
 */
export function cardPlaces(cards: readonly CardPlace[], rows: readonly PlaceRow[], windowed: boolean): CardPlaces {
  const first = rows[0];
  if (cards.length === 0 || first === undefined) {
    return NO_PLACES;
  }
  const bySeq = new Map<number, string>();
  let newest = -1;
  for (const row of rows) {
    const seq = seqOf(row);
    if (seq !== undefined) {
      bySeq.set(seq, row.id);
      newest = Math.max(newest, row.seq ?? seq, ...(row.seqs ?? []));
    }
  }
  const { top, below } = placed(windowed ? cards.filter((card) => card.after <= newest) : cards, [...bySeq.keys()]);
  return {
    above: top.length === 0 ? NO_PLACES.above : new Map([[first.id, top.map((card) => card.id)]]),
    below: new Map([...below].map(([seq, each]) => [bySeq.get(seq) as string, each.map((card) => card.id)])),
  };
}

const sameList = (a: readonly string[] | undefined, b: readonly string[]): boolean => a?.length === b.length && b.every((id, i) => a[i] === id);
const sameMap = (a: CardPlaces["below"], b: CardPlaces["below"]): boolean => a.size === b.size && [...b].every(([row, ids]) => sameList(a.get(row), ids));

/** `next`, or `was` where every card stands where it stood: a new row or a streamed step then hands the rows nothing new. */
export function steadyPlaces(was: CardPlaces, next: CardPlaces): CardPlaces {
  const [above, below] = [sameMap(was.above, next.above) ? was.above : next.above, sameMap(was.below, next.below) ? was.below : next.below];
  return above === was.above && below === was.below ? was : { above, below };
}

/** Whether a row holds a card. Its height is then the list's to measure: a card opens, answers and closes, and a height told ahead would be kept. */
export function holdsCard(places: CardPlaces, row: string): boolean {
  return places.above.has(row) || places.below.has(row);
}
