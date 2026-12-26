import { t } from "@lingui/core/macro";
/**
 * Reporting a person (App Store guideline 1.2, Google Play's user-content policy; people spec, rules 5 to 7): what a person can be reported for,
 * the words the sheet says, and the one report it sends. Pure: the sheet (ReportPersonSheet.tsx) sends it through the session's report sender
 * (src/core/feedback).
 *
 *   POST /v1/feedback { kind: 'person', target: 'person', reason, account, note? }   → { id, at }   (backend API spec, rule 179)
 *
 * About a person, nothing they sent goes, and the sheet says so. From a request's or question's card (rule 70) the report is about that card, and what was sent goes
 * with it only where the reporter turns that on, under words that say what goes and to whom (rule 6), and only as the sheet then lists it (./report-items.ts). The reported person is never told. The day's 20 reports are shared with every other report (rule 7). The same in lab
 * and in the default mode.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ReportedChat } from "@/core/chats/face";
import type { ChatPart, PersonReason, PersonReport } from "@/core/feedback/feedback";
import type { ItemsRead, ReportItem } from "@/core/people/report-items";
import type { RequestCard } from "@/core/people/request-cards";

export const personReasons = (): readonly { id: PersonReason; title: string; line: string }[] => [
  { id: "spam", title: t`Spam`, line: t`Unwanted ads, links or the same message again and again` },
  { id: "harassment", title: t`Harassment or bullying`, line: t`Insults, pressure or contact you don’t want` },
  { id: "hate", title: t`Hate`, line: t`Attacks people for who they are` },
  { id: "sexual", title: t`Sexual content`, line: t`Nudity or sexual messages` },
  { id: "violence", title: t`Violence or threats`, line: t`Threatens or encourages harm` },
  { id: "self_harm", title: t`Self-harm`, line: t`Suicide, self-injury or eating disorders` },
  { id: "impersonation", title: t`Pretending to be someone`, line: t`Posing as you, someone you know or someone well known` },
  { id: "other", title: t`Something else`, line: t`Anything not covered above` },
];

/** The most a note can be: the backend takes 1000 code points, and a note is a sentence or two. */
export const PERSON_NOTE_MAX = 1000;

/** The report of one person: their account, why, and the reporter's note when they wrote one; about the person, or the card it was made from. */
export function personReport(input: {
  account: string;
  reason: PersonReason;
  note: string;
  target?: PersonReport["target"];
  evidence?: readonly string[];
  chat?: ChatPart;
}): PersonReport {
  const note = input.note.trim();
  return {
    account: input.account,
    target: input.target ?? "person",
    reason: input.reason,
    ...(note ? { note } : null),
    ...(input.evidence === undefined ? null : { evidence: input.evidence }),
    ...(input.chat === undefined ? null : { chat: input.chat }),
  };
}

/** A chat's messages as the sheet lists them (./ReportItems.tsx), the reported one first, as a card's are; none to list, and the report goes without them. */
export function chatItems(chat: ReportedChat | undefined): ItemsRead {
  if (chat === undefined || chat.messages.length === 0) {
    return { ok: false };
  }
  const items = chat.messages.toReversed().map(
    (message): ReportItem => ({
      signed: encodeBase64url(message.signed),
      mine: message.mine,
      at: message.at,
      kind: "message",
      says: { text: message.words },
    }),
  );
  return { ok: true, items, short: chat.short };
}

/** What a report from a chat carries (the backend API spec, rule 240): the messages the sheet listed, oldest first, with their numbers and cards. */
export function chatPart(chat: ReportedChat): ChatPart {
  return { name: chat.name, messages: chat.messages.map((message) => ({ message: message.signed, seq: message.seq })), cards: chat.cards };
}

/** What a report from a card is about, and which of its two items the reporter means: theirs to the person, else their answer, else the person's own. */
export function reportedPart(card: Pick<RequestCard, "way" | "kind" | "answer">): {
  readonly target: PersonReport["target"];
  readonly part: "item" | "answer";
} {
  const target = card.kind === "other" ? "person" : card.kind;
  return { target, part: card.way === "out" && card.answer !== undefined ? "answer" : "item" };
}

/** The part of a report a card gives. `items` is what the sheet lists as they press Send, and exactly that goes; none, and nothing does. */
export function reportedCard(
  card: Pick<RequestCard, "account" | "way" | "kind" | "answer">,
  items: readonly ReportItem[] | undefined,
): Pick<PersonReport, "account" | "target" | "evidence"> {
  return { account: card.account, target: reportedPart(card).target, ...(items === undefined ? {} : { evidence: items.map((item) => item.signed) }) };
}

export const REPORT_PERSON_WORDS = {
  title: (): string => t`Report this person`,
  /** From a message held in a chat: the report is about the person, and what goes begins with that message. */
  titleMessage: (): string => t`Report this message`,
  /** What the sheet says before Send: what goes, and that they aren't told. */
  sends: (): string => t`Your report includes their account and what you choose here, and nothing from your chats. They’re not told you reported them.`,
  /** The same from a card, where what was sent may go too, by the switch below it. */
  sendsCard: (): string => t`Your report includes their account and what you choose here. They’re not told you reported them.`,
  include: (): string => t`Include what was sent`,
  /** From a chat: the messages, by the switch below it. */
  includeChat: (): string => t`Include messages`,
  /** The okay's words from a chat's menu, where no one message was held: what goes, whose, and who reads it. */
  includeChatLine: (): string => t`Their newest message and up to 20 before it, yours too. The people who review reports read them.`,
  /** The words the reporter's okay is given to: what goes, whose, and who reads it. */
  includeLine: (): string => t`This one and up to 20 before it between you two, yours too. The people who review reports read them.`,
  loadingItems: (): string => t`Getting what was sent. If you send now, it isn’t included.`,
  noItems: (): string => t`What was sent couldn’t be added. Try again, or send your report without it.`,
  again: (): string => t`Try again`,
  /** The name of the list of what goes. */
  items: (): string => t`What your report includes`,
  /** Under a list that holds less than was kept. */
  short: (): string => t`Not everything fits. Only what’s listed here goes.`,
  mine: (): string => t`You`,
  onIt: (): string => t`“On it”`,
  seen: (): string => t`“Seen”`,
  reasons: (): string => t`Why are you reporting them?`,
  needsReason: (): string => t`Choose why you’re reporting them.`,
  note: (): string => t`Add a note (optional)`,
  send: (): string => t`Send report`,
  sendHint: (): string => t`Sends this report to the people who review reports`,
  cancel: (): string => t`Cancel`,
  done: (): string => t`Done`,
  thanks: (): string => t`Thanks, we’ll review your report.`,
  thanksLine: (): string => t`Thank you for helping keep Sylo safe.`,
  failed: (): string => t`That didn’t send. Try again in a moment.`,
  offline: (): string => t`Can’t reach Sylo. Check your connection and try again.`,
  /** The backend takes 20 reports a day from one person, of every kind. */
  limited: (): string => t`You’ve sent a lot of reports today. Try again tomorrow.`,
};

/** What the sheet says when a report didn't arrive. */
export function reportPersonProblem(reason: "network" | "limited" | "failed"): string {
  if (reason === "network") return REPORT_PERSON_WORDS.offline();
  return reason === "limited" ? REPORT_PERSON_WORDS.limited() : REPORT_PERSON_WORDS.failed();
}
