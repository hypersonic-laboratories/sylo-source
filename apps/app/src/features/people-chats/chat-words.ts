/**
 * Every word of the person's chats with other people: the list's last lines and times, what stands in a message's place, what stands over the box or in it,
 * and what a screen reader hears. Pure, so each state's words are tested as they are. A message's own words pass through here and are never logged.
 */
import { plural, t } from "@lingui/core/macro";

import type { Answered, LastLine, ListedChat, PlaceRow, QuietRow, WhyNot, WordsRow } from "@/core/chats/face";
import { clockLabel } from "@/features/chat/stamps";
import { i18n } from "@/i18n";
import { PEOPLE_WORDS } from "../people/people-words";

/** What a person is called on a row and at the head of their chat: their card's name, or "Someone" before one came. */
export function fullName(name: string | undefined): string {
  const said = name?.trim();
  return said ? said : PEOPLE_WORDS.someone();
}

/** What a person is called in a sentence: the first word of their name. */
export function shortName(name: string | undefined): string {
  return fullName(name).split(/\s+/u)[0] as string;
}

const DAY = 24 * 60 * 60 * 1000;

function dayOf(ms: number): number {
  const day = new Date(ms);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** How many days ago `at` was, read at `now`: 0 today (and for a clock that runs ahead), 1 yesterday. */
function daysAgo(at: number, now: number): number {
  return Math.max(0, Math.round((dayOf(now) - dayOf(at)) / DAY));
}

/** The time at a list row's end: "9:38 AM", "Yesterday", "Mon", "Dec 14", and the year with it when it isn't this one. */
export function listTime(at: number, now: number): string {
  const days = daysAgo(at, now);
  if (days === 0) return clockLabel(at);
  if (days === 1) return t`Yesterday`;
  const date = new Date(at);
  if (days < 7) return i18n.date(date, { weekday: "short" });
  const isThisYear = date.getFullYear() === new Date(now).getFullYear();
  return i18n.date(date, isThisYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

/** The day over the first message of it, "Today 9:20 AM", "Sunday 4:10 PM"; the clock alone for a later stretch of the same day. */
export function stretchTime(at: number, now: number, previous: number | undefined): string {
  const time = clockLabel(at);
  if (previous !== undefined && dayOf(previous) === dayOf(at)) return time;
  const days = daysAgo(at, now);
  if (days === 0) return t`Today ${time}`;
  if (days === 1) return t`Yesterday ${time}`;
  const date = new Date(at);
  if (days < 7) {
    const weekday = i18n.date(date, { weekday: "long" });
    return t`${weekday} ${time}`;
  }
  const isThisYear = date.getFullYear() === new Date(now).getFullYear();
  const day = i18n.date(date, isThisYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
  return t`${day} at ${time}`;
}

/** A message on one line: a list's row draws its line breaks as spaces. */
const oneLine = (words: string): string => words.replace(/\s+/gu, " ").trim();

/** A chat's last line in the list. */
export function lastWords(last: LastLine, name: string | undefined): string {
  const first = shortName(name);
  switch (last.as) {
    case "words": {
      const words = oneLine(last.words);
      if (!last.mine) return words;
      if (last.state === "failed") return t`Not sent: ${words}`;
      return last.state === "waiting" ? t`Waiting: ${words}` : t`You: ${words}`;
    }
    case "unread_here":
      return last.mine ? t`You sent a message` : t`New message`;
    case "removed":
      return last.mine ? t`You removed a message` : t`${first} removed a message`;
    case "update":
      return t`Update Sylo to see this message`;
    case "unchecked":
      return t`This message can’t be checked`;
  }
}

/** How much of the last line a screen reader hears on a row of the list (characters): the row shows one line, and the chat has the rest. */
export const SPOKEN_LINE = 120;

/** `words` no longer than `most` characters, as many as a person counts, cut at a space where one is near the end, with "…" where it was cut. */
export function cutWords(words: string, most: number): string {
  const all = [...words];
  if (all.length <= most) return words;
  const kept = all.slice(0, most - 1).join("");
  const space = kept.lastIndexOf(" ");
  return `${(space > most * 0.7 ? kept.slice(0, space) : kept).trimEnd()}…`;
}

/** What a screen reader hears for a row of the list. */
export function listedSpoken(chat: ListedChat, name: string | undefined, now: number): string {
  const unread = chat.unread > 0 ? plural(chat.unread, { one: "# new message", other: "# new messages" }) : undefined;
  return [fullName(name), unread, cutWords(lastWords(chat.last, name), SPOKEN_LINE), listTime(chat.at, now), chat.muted ? t`Muted` : undefined]
    .filter((part) => part !== undefined)
    .join(", ");
}

/** The number at a row's end, never wider than three characters. */
export const countShown = (unread: number): string => (unread > 99 ? "99+" : String(unread));

/** What stands in a message's place when its words can't. */
export function placeWords(row: Pick<PlaceRow, "is" | "mine" | "many">, name: string | undefined): string {
  const first = shortName(name);
  switch (row.is) {
    case "later":
      return row.many ? t`Can’t check these messages yet` : t`Can’t check this message yet`;
    case "unchecked":
      return row.many ? t`These messages couldn’t be checked` : t`This message couldn’t be checked`;
    case "update":
      return row.many ? t`Update Sylo to see these messages` : t`Update Sylo to see this message`;
    case "removed":
      return row.mine ? t`You removed a message` : t`${first} removed a message`;
  }
}

/** A quiet line between two messages. */
export function quietWords(row: Pick<QuietRow, "is" | "mine">, name: string | undefined): string {
  const first = shortName(name);
  if (row.is === "differs") return t`You and ${first} may not see the same messages`;
  return row.mine ? t`A message from you is missing` : t`A message from ${first} is missing`;
}

/** What is under an own message: "Sent" and "Waiting" as they are, nothing while it is on its way, and "Not sent", a sentence where "Try again" follows it. */
export function underWords(state: WordsRow["state"], isFollowed = false): string | undefined {
  switch (state) {
    case "sent":
      return t`Sent`;
    case "waiting":
      return t`Waiting`;
    case "failed":
      return isFollowed ? t`Not sent.` : t`Not sent`;
    default:
      return undefined;
  }
}

export const tryAgain = (): string => t`Try again`;

/** Who said the message another one answers, and what: its own words, or that they can't be shown. */
export function answeredWords(answers: Answered, name: string | undefined): { readonly who: string; readonly words: string } {
  return { who: answers.mine ? t`You` : shortName(name), words: answers.words === undefined ? t`This message can’t be shown` : oneLine(answers.words) };
}

/** What a screen reader hears for a message: who, their words, what it answers, and what became of it. */
export function messageSpoken(row: WordsRow, name: string | undefined): string {
  const first = shortName(name);
  const said = row.mine ? t`You: ${row.words}` : t`${first}: ${row.words}`;
  const about = row.answers === undefined ? undefined : answeredWords(row.answers, name);
  const answer = about === undefined ? undefined : t`In answer to ${about.who}: ${about.words}`;
  return [said, answer, row.state === "sending" ? t`Sending` : underWords(row.state)].filter((part) => part !== undefined).join(". ");
}

/** What stands over the box while messages wait: what is so, and that they go by themselves. */
export function waitsWords(waits: "for_them" | "for_computer", name: string | undefined): readonly string[] {
  const first = shortName(name);
  return waits === "for_them"
    ? [t`${first} can’t get messages right now.`, t`Yours will go by itself.`]
    : [t`Your chats wait while your Sylo lives on your computer.`];
}

/** Said over the box while nobody answers. */
export const offlineWords = (): readonly string[] => [t`Can’t reach Sylo right now.`, t`Yours will go by itself.`];

/** What stands in the box's place when nothing may be written, a sentence to a line. */
export function whyWords(why: WhyNot, name: string | undefined): readonly string[] {
  const first = shortName(name);
  switch (why) {
    case "link_again":
      return [t`Link with ${first} again to go on`];
    case "not_connected":
      return [t`${first} isn’t connected any more.`, t`You can still read this chat.`];
    case "closed":
      return [t`This chat was closed`];
    case "broken":
      return [t`Something in this chat doesn’t match.`, t`Don’t trust what’s new.`];
    case "update":
      return [t`Update Sylo to go on with this chat`];
    case "shut":
      return [t`This chat can’t be opened right now.`, t`Sylo keeps trying.`];
    case "elsewhere":
      return [t`Start this chat in the Sylo app on your phone or computer.`, t`Then you can go on with it here.`];
  }
}

/** "Kim can’t get messages yet", in place of Message. */
export function notYetWords(name: string | undefined): string {
  const first = shortName(name);
  return t`${first} can’t get messages yet`;
}

/**
 * The whole list's own state, where it is no list: this phone can't open it, or this app can't keep it. A sentence to a line. In a browser (`isBrowser`)
 * `update` is its key page not giving it chats just now (the chats spec, rule 55.1), which no update of the app's mends; a locked key page has its own
 * words (`lockedWords`).
 */
export function standWords(stand: "shut" | "update", isBrowser = false): readonly string[] {
  if (stand === "shut") return [t`Your chats can’t be opened right now.`, t`Sylo keeps trying.`];
  return isBrowser ? [t`Your chats aren’t available in this browser right now.`] : [t`Update Sylo to use chats on this phone`];
}

/** A browser's chats while its key page is locked (the chats spec, rule 55.2): nothing of them is open until it is unlocked. */
export const lockedWords = (): string => t`Unlock to read your chats`;

/**
 * Under an empty chat. A phone and the desktop app are fenced from the person's Sylo (rule 54.2); a browser isn't, so it says what holds there instead,
 * as the chats spec's rule 55.9 has it.
 */
export function noKeyWords(isBrowser: boolean): string {
  return isBrowser
    ? t`Your Sylo has no key to this chat. When it uses this computer, it can see this page and type in it.`
    : t`Your Sylo can’t read this chat.`;
}

/** Where a browser would look for a new chat, a new group or an invite's Join: it starts and joins none of them (rule 55.4). */
export const startsElsewhereWords = (): string => t`Start chats and join groups in the Sylo app on your phone or computer.`;

/** Under a browser's chat menu, where Block would be: a browser blocks nobody (rule 55.4; the people spec, rule 51). */
export const blockElsewhereWords = (): string => t`To block someone, use the Sylo app on your phone or computer.`;

/** Said when the store turned back a message it had taken: it never went, and its words are in the box again. */
export const lostWords = (): string => t`Not sent. Your words are back in the box.`;

/** What signing out does to messages that haven't gone, and to messages taken back that the chat doesn't have yet; nothing where none wait. */
export function unsentWords(unsent: number | undefined): string | undefined {
  if (unsent === 0) return undefined;
  if (unsent === undefined) return t`Sylo can’t tell if anything is waiting to be sent. If it is, it won’t be sent.`;
  return plural(unsent, { one: "# message or removal is waiting and won’t be sent.", other: "# messages or removals are waiting and won’t be sent." });
}

/**
 * What the confirm over Remove says: one the chat has goes for both, for good, and so may one on its way (it may be with the chat already); one that waits or
 * didn't go is just never sent.
 */
export function removeWords(state: WordsRow["state"], name: string | undefined): { readonly title: string; readonly body: string } {
  if (state !== "waiting" && state !== "failed") {
    const first = shortName(name);
    return { title: t`Remove for everyone?`, body: t`${first} won’t see it any more. This can’t be undone.` };
  }
  return { title: t`Remove message?`, body: t`It won’t be sent.` };
}

/** What the block confirm says (the people spec, rules 3 and 58; the chats spec, rule 25): nobody is told, and the chat leaves the list. */
export function blockWords(name: string | undefined): { readonly title: string; readonly body: string } {
  const first = shortName(name);
  return { title: t`Block ${first}?`, body: t`${first} can’t reach you and isn’t told. This chat leaves your list.` };
}

/** Over the field when its words are longer than a message can be. */
export function tooManyWords(over: number): string {
  return plural(over, { one: "# character too many", other: "# characters too many" });
}
