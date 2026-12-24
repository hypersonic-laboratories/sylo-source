/**
 * What a request or question card shows and offers, from the card held and the person's own contacts alone (the people spec, rules 69 and 70). It says of the other
 * person only what the card says: "sent" is that the item left, never that it arrived or was read, and an item nobody answered is "expired" whatever the reason, so
 * no card here can tell a block, a mute or a deleted account from someone who didn't answer.
 */
import type { PeopleContact } from "@/core/people/contact-store";
import type { RequestCard } from "@/core/people/request-cards";
import type { CardDoing } from "./request-acts";

/** How far the person's own answer got. */
export type Told = "sending" | "sent" | "failed";

/** What was answered. On a card that came, by the person: `todo` and `reminder` are the item it made, `on_it` where that is gone. */
export type Answered =
  | { readonly what: "todo" | "reminder" | "on_it" | "seen"; readonly at: number; readonly told?: Told }
  /** `text` comes in a frame of its own, right after the card. */
  | { readonly what: "words"; readonly text: string | undefined; readonly at: number; readonly told?: Told };

export type Standing =
  | { readonly kind: "open" | "expired" | "closed" | "failed" }
  /** `left`: it may have left before it was taken back, so its words may have been read. */
  | { readonly kind: "withdrawn"; readonly left: boolean }
  /** `clock`: the clock of the computer the person's Sylo runs on is ahead, and nothing is sent until it's right. */
  | { readonly kind: "sending"; readonly clock: boolean }
  | { readonly kind: "sent"; readonly until: number | undefined }
  | { readonly kind: "answered"; readonly answered: Answered };

/** The acts a card offers now. */
export type Offer = "todo" | "remind" | "reply" | "not_now" | "withdraw";

export interface RequestView {
  readonly id: string;
  readonly way: "in" | "out";
  readonly kind: RequestCard["kind"];
  readonly account: string;
  /** The person's own copy of the contact; no name for one who isn't a contact any more. */
  readonly name: string | undefined;
  readonly photo: string | undefined;
  readonly text: string | undefined;
  /** When it was sent, or sealed by its sender; when the record was made, until then. */
  readonly at: number;
  readonly standing: Standing;
  readonly offers: readonly Offer[];
}

/** An `open` or `sent` card past its `exp` is expired by this device's own clock, before a frame says so. */
export function standingOf(card: RequestCard, now: number): Standing {
  if ((card.state === "open" || card.state === "sent") && card.exp !== undefined && card.exp <= now) {
    return { kind: "expired" };
  }
  switch (card.state) {
    case "answered":
      return card.answer === undefined ? { kind: "closed" } : { kind: "answered", answered: answeredOf(card, card.answer) };
    case "sending":
      return { kind: "sending", clock: card.clock === true };
    case "sent":
      return { kind: "sent", until: card.exp };
    case "withdrawn":
      return { kind: "withdrawn", left: card.at !== undefined };
    default:
      return { kind: card.state };
  }
}

function answeredOf(card: RequestCard, answer: NonNullable<RequestCard["answer"]>): Answered {
  const told = answer.state === undefined ? {} : { told: answer.state };
  if (answer.did === undefined) {
    return { what: "words", text: card.answerText, at: answer.at, ...told };
  }
  const what = card.way === "in" && answer.did === "on_it" ? (card.linked ?? "on_it") : answer.did;
  return { what, at: answer.at, ...told };
}

function offersOf(card: RequestCard, standing: Standing): readonly Offer[] {
  // a kind this version has no name for: nothing here can say what an answer to it would mean
  if (card.kind === "other") {
    return [];
  }
  if (card.way === "out") {
    return standing.kind === "sending" || standing.kind === "sent" ? ["withdraw"] : [];
  }
  if (standing.kind !== "open") {
    return [];
  }
  return card.kind === "request" ? ["todo", "remind", "reply", "not_now"] : ["reply", "not_now"];
}

export function requestView(card: RequestCard, contact: Pick<PeopleContact, "name" | "photo"> | undefined, now: number): RequestView {
  const standing = standingOf(card, now);
  return {
    id: card.id,
    way: card.way,
    kind: card.kind,
    account: card.account,
    name: contact?.name,
    photo: contact?.photo,
    text: card.text,
    at: card.at ?? card.made,
    standing,
    offers: offersOf(card, standing),
  };
}

/**
 * What the person typed on a card that ended before it was sent, another device of theirs having answered it or its time having run out: `text` where there are words.
 * None while an act is on its way, nor for a reply that was taken though its result never came.
 */
export function unsentOf({ way, standing, offers }: RequestView, doing: CardDoing): { readonly text: string | undefined } | undefined {
  const text = doing.draft.trim();
  if (way === "out" || offers.length > 0 || doing.busy !== undefined || (doing.step !== "reply" && text === "")) {
    return undefined;
  }
  if (standing.kind === "answered" && standing.answered.what === "words" && standing.answered.text?.trim() === text) {
    return undefined;
  }
  return { text: text === "" ? undefined : text };
}

/** When the next card held expires, for the one timer that draws it so; none when nothing waits. */
export function nextExpiry(cards: Iterable<RequestCard>, now: number): number | undefined {
  let next: number | undefined;
  for (const card of cards) {
    if ((card.state === "open" || card.state === "sent") && card.exp !== undefined && card.exp > now && (next === undefined || card.exp < next)) {
      next = card.exp;
    }
  }
  return next;
}

/** The latest `exp` of the cards that stand expired by this device's clock alone, with no word of it from the person's Sylo; none where there are none. */
export function ranOutHere(cards: Iterable<RequestCard>, now: number): number | undefined {
  let latest: number | undefined;
  for (const card of cards) {
    if ((card.state === "open" || card.state === "sent") && card.exp !== undefined && card.exp <= now && (latest === undefined || card.exp > latest)) {
      latest = card.exp;
    }
  }
  return latest;
}

/** A time Remind me offers, on this device's own clock and calendar. */
export interface RemindTime {
  readonly id: "hour" | "evening" | "tomorrow" | "tomorrow_evening" | "week";
  readonly at: number;
}

const MORNING = 9;
const EVENING = 18;

/** Four times, soonest first: in an hour, this evening (or tomorrow's, once it is near), tomorrow morning, and a week from today. */
export function remindTimes(now: number): readonly RemindTime[] {
  const day = (days: number, hour: number) => {
    const at = new Date(now);
    at.setDate(at.getDate() + days);
    at.setHours(hour, 0, 0, 0);
    return at.getTime();
  };
  const hour = now + 3_600_000;
  const evening = day(0, EVENING);
  const times: RemindTime[] = [
    { id: "hour", at: hour },
    evening > hour ? { id: "evening", at: evening } : { id: "tomorrow_evening", at: day(1, EVENING) },
    { id: "tomorrow", at: day(1, MORNING) },
    { id: "week", at: day(7, MORNING) },
  ];
  return times.sort((a, b) => a.at - b.at);
}
