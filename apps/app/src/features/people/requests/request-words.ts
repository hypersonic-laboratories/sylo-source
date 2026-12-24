import { t } from "@lingui/core/macro";
import type { ActProblem, CardAct } from "@/core/people/requests-client";
import { i18n } from "@/i18n";
/**
 * The words of the request and question cards (the people spec, rules 69 and 70). A card says what its own side knows and no more: "Sent" is that it left, never that
 * it arrived or was read, and "Expired" gives no reason, so nothing here hints that someone blocked, muted or removed anyone. What the other person answered is
 * said as their answer, in quotes.
 */
import { PEOPLE_WORDS } from "../people-words";
import type { Answered, RemindTime, RequestView, Standing, Told } from "./request-view";

export const REQUEST_WORDS = {
  addToDo: (): string => t`Add to To Do`,
  remind: (): string => t`Remind me`,
  reply: (): string => t`Reply`,
  notNow: (): string => t`Not now`,
  withdraw: (): string => t`Withdraw`,
  send: (): string => t`Send`,
  cancel: (): string => t`Cancel`,
  /** What each answer sends, for a screen reader's hint: the person's own act tells the other person something. */
  onItHint: (name: string | undefined): string => (name === undefined ? t`Answers “On it”` : t`Answers ${name} “On it”`),
  seenHint: (name: string | undefined): string => (name === undefined ? t`Answers “Seen”` : t`Answers ${name} “Seen”`),
  /** A withdraw can't take back what was read. It says only that it may have been: nobody knows. */
  mayHaveRead: (): string => t`They may have read it already.`,
  replyTo: (name: string | undefined): string => (name === undefined ? t`Your reply` : t`Reply to ${name}`),
  when: (): string => t`When?`,
  more: (): string => t`More`,
  mute: (): string => t`Mute`,
  unmute: (): string => t`Unmute`,
  muteLine: (): string => t`No alerts from them. They aren’t told.`,
};

/** What a to-do or a reminder made from a card is called wherever the card isn't at hand: Sylo's own fixed words, stored in English. */
export const requestWord = (): string => t`A contact’s request`;

/** The same with the card at hand: whose request it is. What they wrote is drawn apart, in quotes, so it never reads as the person's own to-do. */
export const requestOf = (name: string): string => t`${name}’s request`;
export const quoted = (text: string): string => t`“${text}”`;
export const openRequestWord = (): string => t`Open the request`;

/** Whose card it is, as its heading: the sender's name, or who the person sent it to. */
export function headOf({ way, name }: Pick<RequestView, "way" | "name">): string {
  if (way === "in") {
    return name ?? t`A contact`;
  }
  return name === undefined ? t`To a contact` : t`To ${name}`;
}

/** What was sent, under the heading, with its time. */
export function lineOf({ way, kind }: Pick<RequestView, "way" | "kind">, time: string): string {
  if (way === "out") {
    return kind === "ask" ? t`You asked a question · ${time}` : t`You sent a request · ${time}`;
  }
  return kind === "ask" ? t`Asked you a question · ${time}` : t`Sent you a request · ${time}`;
}

/** The card in one sentence, who sent what to whom: its name for a screen reader, and all there is of a kind this version can't draw. */
export function titleOf({ way, kind, name }: Pick<RequestView, "way" | "kind" | "name">): string {
  if (kind === "other") {
    if (way === "out") {
      return name === undefined ? t`You sent a contact something. Update Sylo to read it.` : t`You sent ${name} something. Update Sylo to read it.`;
    }
    return name === undefined ? t`A contact sent you a request. Update Sylo to read it.` : t`${name} sent you a request. Update Sylo to read it.`;
  }
  if (way === "out") {
    if (kind === "ask") {
      return name === undefined ? t`You asked a contact a question` : t`You asked ${name} a question`;
    }
    return name === undefined ? t`You sent a contact a request` : t`You sent ${name} a request`;
  }
  if (kind === "ask") {
    return name === undefined ? t`A contact asked you a question` : t`${name} asked you a question`;
  }
  return name === undefined ? t`A contact sent you a request` : t`${name} sent you a request`;
}

/** A card's time: the hour today, the day before that. */
export function timeOf(at: number, now: number): string {
  const [day, today] = [new Date(at), new Date(now)];
  return day.toDateString() === today.toDateString()
    ? i18n.date(day, { hour: "numeric", minute: "2-digit" })
    : i18n.date(day, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** How the card stands, as one line; none while it waits for the person, whose buttons say so. */
export function standingWords(standing: Standing, { way, name }: Pick<RequestView, "way" | "name">): string | undefined {
  switch (standing.kind) {
    case "open":
      return undefined;
    case "sending":
      return standing.clock ? t`Your computer’s clock is wrong. Check its date and time.` : t`Sending`;
    case "sent": {
      if (standing.until === undefined) {
        return t`Sent`;
      }
      const day = i18n.date(new Date(standing.until), { month: "short", day: "numeric" });
      return t`Sent · Open until ${day}`;
    }
    case "answered":
      return answeredWords(standing.answered, way, name);
    case "expired":
      return way === "out" ? t`Expired with no answer` : t`Expired`;
    case "withdrawn":
      if (way === "out") {
        return t`You withdrew it`;
      }
      return name === undefined ? t`It was withdrawn` : t`${name} withdrew it`;
    case "failed":
      return t`Couldn’t send`;
    default:
      return t`No longer open`;
  }
}

function answeredWords({ what }: Answered, way: "in" | "out", name: string | undefined): string {
  if (way === "in") {
    switch (what) {
      case "todo":
        return t`Added to To Do`;
      case "reminder":
        return t`Reminder set`;
      case "on_it":
        return t`You’re on it`;
      case "seen":
        return t`You said not now`;
      default:
        return t`You replied`;
    }
  }
  switch (what) {
    case "words":
      return name === undefined ? t`They answered` : t`${name} answered`;
    case "seen":
      return name === undefined ? t`They answered “Seen”` : t`${name} answered “Seen”`;
    default:
      return name === undefined ? t`They answered “On it”` : t`${name} answered “On it”`;
  }
}

/** An act that was taken, as a screen reader says it. */
export function doneWords(act: CardAct["act"]): string {
  switch (act) {
    case "todo":
      return t`Added to To Do`;
    case "remind":
      return t`Reminder set`;
    case "reply":
      return t`You replied`;
    case "not_now":
      return t`You said not now`;
    default:
      return t`You withdrew it`;
  }
}

/** What the person's own answer told the other person, and how far it got. */
export function toldWords(told: Told, what: Answered["what"]): string {
  if (what === "words") {
    switch (told) {
      case "sending":
        return t`Sending`;
      case "sent":
        return t`Sent`;
      default:
        return t`Couldn’t send your reply`;
    }
  }
  const seen = what === "seen";
  switch (told) {
    case "sending":
      return seen ? t`Sending “Seen”` : t`Sending “On it”`;
    case "sent":
      return seen ? t`Sent “Seen”` : t`Sent “On it”`;
    default:
      return seen ? t`Couldn’t send “Seen”` : t`Couldn’t send “On it”`;
  }
}

export function remindWord(id: RemindTime["id"]): string {
  switch (id) {
    case "hour":
      return t`In an hour`;
    case "evening":
      return t`This evening`;
    case "tomorrow":
      return t`Tomorrow morning`;
    case "tomorrow_evening":
      return t`Tomorrow evening`;
    default:
      return t`In a week`;
  }
}

/** The time a choice stands for: the hour, with its day where the word doesn't say it. */
export function remindDetail({ id, at }: RemindTime): string {
  return i18n.date(new Date(at), { hour: "numeric", minute: "2-digit", ...(id === "week" ? { weekday: "short" } : {}) });
}

/** What a card that ended while a reply was being typed says of it; the line above it already says how the card ended. */
export function unsentWords(standing: Standing["kind"], typed: boolean): string | undefined {
  if (standing === "answered") {
    return typed ? t`This was already answered. What you typed wasn’t sent.` : t`This was already answered.`;
  }
  return typed ? t`What you typed wasn’t sent.` : undefined;
}

/** Why an act didn't go through, and what the person can do about it. */
export function actProblem(code: ActProblem, act: CardAct["act"] | undefined, name: string | undefined): string {
  const who = name ?? PEOPLE_WORDS.someone();
  switch (code) {
    case "busy":
      return t`Another answer to this is on its way.`;
    case "unknown":
      return t`This isn’t kept any more.`;
    case "closed":
      return t`This was already answered, or its time ran out.`;
    case "invalid_act":
      return act === "remind" ? t`Choose a later time.` : t`That can’t be done with this one.`;
    case "list_full":
      return act === "remind" ? t`You have as many reminders as Sylo keeps. Remove one first.` : t`Your To Do is full. Clear something first.`;
    case "too_large":
      return t`That reply is too long.`;
    case "invalid_text":
      return t`That reply can’t be sent as it is. Change it and try again.`;
    case "not_available":
      return t`Replies can’t be sent from here yet.`;
    case "restricted":
      return t`You can’t send replies right now.`;
    case "terms_required":
      return t`Agree to the updated Terms first, then send it again.`;
    case "no_contact":
      return t`They’re not in your contacts any more.`;
    case "contact_moved":
      return PEOPLE_WORDS.moved(who);
    case "contact_changed":
      return PEOPLE_WORDS.changed(who);
    case "no_answer":
    case "not_spoken":
    case "closed_connection":
      return PEOPLE_WORDS.offline();
    default:
      return PEOPLE_WORDS.failed();
  }
}
