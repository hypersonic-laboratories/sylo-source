/**
 * The rest a docked card's answers take before a press on them counts. Both docks above the composer use it (the approval dock and the
 * routine dock): a card there can arrive, change or slide into place by itself, so the button under a finger already on its way may
 * not be the one it aimed at, and may answer words nobody has had time to read.
 *
 *   const [rest] = useState(newPressRest);
 *   useEffect(() => rest.drew(waiting, Date.now()), [what the waiting cards read as]);   // after each draw
 *   <ScrollView onContentSizeChange={() => rest.moved(Date.now())} />                     // every shift of the cards
 *   if (rest.takes(card, Date.now())) answer();                                           // each press on a card's answers
 *
 * - A card rests from the moment what it says first shows: a card new to the dock, a card whose reading changed (another action or
 *   routine under its id), and a card that came to have no reading (it changed while it waited, or this device can't read it). A press
 *   inside REST_MS answers nothing; the same press after it answers the card as drawn.
 * - Each card rests by its own first showing. One that has been on screen longer than the rest answers at once, whatever arrives beside it.
 * - Every card rests when the cards move (one arrives, becomes its receipt, leaves, or opens to show all of itself): the button under the
 *   finger may have slid there.
 * - A press is for the card as it was drawn: one made through a card whose reading the dock no longer shows never counts, however long ago
 *   that card was drawn. So a hold begun on one card completes nothing for another.
 * - What isn't known to have been drawn hasn't rested: a card the dock hasn't recorded yet, or a clock that ran backwards, takes no press.
 * - Yes and no rest alike. A no that lands on the wrong card turns down something the person wanted.
 * - Nothing here depends on motion: Reduce Motion changes none of it.
 */

/** How long: longer than a finger in flight, shorter than reading a button. */
export const REST_MS = 500;

/** A waiting card as its dock draws it: its id, and a name for what it says now (the chat's reading of it, or a word for a card with none). */
export type DrawnCard = { readonly cardId: string; readonly reading: string };

/** What a dock has drawn: for each waiting card, which reading of it shows, and since when. */
export type Drawn = ReadonlyMap<string, { readonly reading: string; readonly since: number }>;

/** `before`, after the dock draws `cards` at `now`: a card keeps the moment its reading first showed, a new reading starts again, and a card gone is forgotten. */
export function drawnAt(before: Drawn, cards: readonly DrawnCard[], now: number): Drawn {
  return new Map(
    cards.map((card) => {
      const was = before.get(card.cardId);
      return [card.cardId, was !== undefined && was.reading === card.reading ? was : { reading: card.reading, since: now }];
    }),
  );
}

/** Whether `card`, as it was drawn, is what the dock still shows and has shown for the whole rest. */
export function hasRested(drawn: Drawn, card: DrawnCard, now: number): boolean {
  const shown = drawn.get(card.cardId);
  return shown !== undefined && shown.reading === card.reading && now - shown.since >= REST_MS;
}

/** Whether a press answers after the cards last moved (`movedAt`, by the same clock as `now`): not while they have only just moved. */
export function takesPress(movedAt: number | undefined, now: number): boolean {
  return movedAt === undefined || now - movedAt >= REST_MS;
}

/** One dock's rest: what it has drawn and when its cards last moved, and whether a press on a card's answers counts. */
export type PressRest = {
  /** The dock has drawn these waiting cards. */
  drew(cards: readonly DrawnCard[], now: number): void;
  /** The cards moved: the scroller's content changed size. */
  moved(now: number): void;
  /** Whether a press at `now` on the answers of `card`, as it was drawn, counts. */
  takes(card: DrawnCard, now: number): boolean;
};

export function newPressRest(): PressRest {
  let drawn: Drawn = new Map();
  let movedAt: number | undefined;
  return {
    drew: (cards, now) => {
      drawn = drawnAt(drawn, cards, now);
    },
    moved: (now) => {
      movedAt = now;
    },
    takes: (card, now) => takesPress(movedAt, now) && hasRested(drawn, card, now),
  };
}
