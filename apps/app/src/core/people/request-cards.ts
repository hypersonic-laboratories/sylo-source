// The request and question cards a device holds (client protocol, rules 1171 and 1174; the people spec, rule 69): kept in memory alone, each as the last frame of its
// id told it, with the words of an answer beside it. Where a card stands in the main chat is worked out here too, from `after`. What another person wrote is on
// these and nowhere else, so nothing here copies a word into a title, a log or a store.
import { MAX_REQUESTS_PAGE, type RequestCardFrame } from "@sylo/protocol/client/requests";

/** A card as held: the frame's, and the words of its answer once their own frame came. */
export type RequestCard = Omit<RequestCardFrame, "type"> & { readonly answerText?: string };

export type HeldCards = ReadonlyMap<string, RequestCard>;

/** In the order cards of one place stand: when they were made, then by record id. */
export function inOrder(a: Pick<RequestCard, "made" | "id">, b: Pick<RequestCard, "made" | "id">): number {
  return a.made - b.made || Number(a.id > b.id) - Number(a.id < b.id);
}

/** `cards` with this one, in place of the one held of its id. Its answer's words stay while the frame that says them again is on its way. */
export function withCard(cards: HeldCards, frame: RequestCardFrame): HeldCards {
  const { type: _, ...card } = frame;
  const held = cards.get(card.id);
  const same = card.answer?.long === true && held?.answerText !== undefined && held.answer?.at === card.answer.at;
  return new Map(cards).set(card.id, same ? { ...card, answerText: held.answerText } : card);
}

/** The words of an answer; nothing where no card held says it was answered in words. */
export function withAnswer(cards: HeldCards, id: string, text: string): HeldCards {
  const card = cards.get(id);
  return card?.answer?.long === true ? new Map(cards).set(id, { ...card, answerText: text }) : cards;
}

export function without(cards: HeldCards, ids: readonly string[]): HeldCards {
  return ids.some((id) => cards.has(id)) ? new Map([...cards].filter(([id]) => !ids.includes(id))) : cards;
}

/**
 * `cards` after the newest page came whole: a card as new as that page and not among what `came` is one the server let go of while this device was away, so its words
 * go here too. Older ones stay. `came` may hold more than the page (a card told between), so the page is its newest 50.
 */
export function afterNewest(cards: HeldCards, came: ReadonlySet<string>, more: boolean): HeldCards {
  const page = [...cards.values()]
    .filter((card) => came.has(card.id))
    .sort(inOrder)
    .slice(-MAX_REQUESTS_PAGE);
  const oldest = page[0];
  if (more && oldest === undefined) {
    return cards;
  }
  const gone = [...cards.values()].filter((card) => !came.has(card.id) && (!more || (oldest !== undefined && inOrder(card, oldest) > 0)));
  return without(
    cards,
    gone.map((card) => card.id),
  );
}

/** The oldest card held: what the next `requests_get` reads on from. */
export function oldestOf(cards: HeldCards): string | undefined {
  return [...cards.values()].sort(inOrder)[0]?.id;
}

/** What a card's place is worked out from: the rest of it may change while it stands where it is. */
export type CardPlace = Pick<RequestCard, "id" | "made" | "after">;

/** Where the cards stand among the main chat's loaded messages: `top` above them all, and `below` each message's own, by its `seq`. */
export interface PlacedCards {
  readonly top: readonly CardPlace[];
  readonly below: ReadonlyMap<number, readonly CardPlace[]>;
}

/** Each card right below the newest message whose `seq` is at most its `after`; at the top where none loaded is. `seqs` are the loaded messages', in any order. */
export function placed(cards: Iterable<CardPlace>, seqs: readonly number[]): PlacedCards {
  const sorted = [...seqs].sort((a, b) => a - b);
  const top: CardPlace[] = [];
  const below = new Map<number, CardPlace[]>();
  // by `after` first: of two cards that end up below one message, the one written after the later message stands lower
  for (const card of [...cards].sort((a, b) => a.after - b.after || inOrder(a, b))) {
    const seq = lastUpTo(sorted, card.after);
    if (seq === undefined) {
      top.push(card);
    } else {
      below.set(seq, [...(below.get(seq) ?? []), card]);
    }
  }
  return { top, below };
}

function lastUpTo(sorted: readonly number[], most: number): number | undefined {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((sorted[mid] as number) <= most) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return sorted[low - 1];
}
