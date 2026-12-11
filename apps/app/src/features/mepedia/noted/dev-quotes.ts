/**
 * Dev, in the sample-data build only: `/mepedia?world=live-quotes`, a pretend session whose Sources hold every kind of message a row can be
 * titled from. Open the Sources segment (or Memory, then Sources). From the newest:
 *
 *   “I moved to Oakland last week”         a turn kept the fact itself (no quote on it); the message is read from the chat
 *   “Remember my sister’s birthday is …”   the sweep kept the fact, with its quote
 *   Deleted message · <time>               a turn kept it, and the message was deleted since: the row says so and opens nothing
 *   Your message, <day, time>              a turn kept two facts, one sensitive: the message may say it, so no words
 *   Your message, <day, time>              its one fact is sensitive and carries its quote: never shown
 *   From a chat on <day>                   a run kept it: no one message to read
 *   You asked: “Find me a dentist …”       a task's own conversation, two facts, anchored to the message that started it (its words read from the chat as the person's ask); a tap goes to that message
 *   From earlier chats                     the one source older facts of several days share: each fact says its own day, the source says none
 *
 * The chat's answers are pretended (`pretendAround`): the message of each seq, or "gone" for one that is not there. Nothing here runs outside
 * the sample-data build, which no shipped app is (api/config.ts).
 */

import { t } from "@lingui/core/macro";
import type { AroundMessage, ListedSource } from "@sylo/protocol/client/frames";
import type { AroundEvent } from "@/core/chat/store";
import { pretendAround } from "@/features/chat/open-message-reader";
import type { PretendNote } from "./pretend";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const QUOTES_SRC = {
  turnMade: "S0000000000000000000b1",
  swept: "S0000000000000000000b2",
  gone: "S0000000000000000000b3",
  mixed: "S0000000000000000000b4",
  secret: "S0000000000000000000b5",
  run: "S0000000000000000000b6",
  task: "S0000000000000000000b7",
  lumped: "S0000000000000000000b8",
} as const;

/** What the chat holds of each message, by seq, and how long before now it was said (the source's own day); a seq not here is gone. */
const MESSAGES = new Map<number, { text: string; ago: number }>([
  [11, { text: "I moved to Oakland last week, and the movers broke the lamp", ago: 2 * HOUR }],
  [13, { text: "Remember my sister’s birthday is on the 4th of March", ago: 1 * DAY }],
  [17, { text: "I’ve started seeing a therapist on Tuesdays, and I go to the gym on Thursdays", ago: 3 * DAY }],
  [19, { text: "My doctor says the biopsy is on Friday", ago: 4 * DAY }],
  [21, { text: "Help me plan a trip to Lisbon in the spring", ago: 5 * DAY }],
  [23, { text: "Find me a dentist near the flat, and book a check-up", ago: 3 * HOUR + 10 * MIN }],
]);

export function quotesNotes(): PretendNote[] {
  return [
    { text: "You moved to Oakland last week", by: "sylo", ago: 2 * HOUR, sources: [{ source: QUOTES_SRC.turnMade }] },
    {
      text: "Your sister’s birthday is 4 March",
      by: "sylo",
      ago: 1 * DAY,
      sources: [{ source: QUOTES_SRC.swept, quote: MESSAGES.get(13)?.text ?? "" }],
    },
    { text: "You live on the second floor", by: "sylo", ago: 2 * DAY, sources: [{ source: QUOTES_SRC.gone }] },
    { text: "You see a therapist on Tuesdays", by: "sylo", ago: 3 * DAY, sensitive: true, sources: [{ source: QUOTES_SRC.mixed }] },
    { text: "You go to the gym on Thursdays", by: "sylo", ago: 3 * DAY, sources: [{ source: QUOTES_SRC.mixed }] },
    {
      text: "You have a biopsy on Friday",
      by: "sylo",
      ago: 4 * DAY,
      sensitive: true,
      sources: [{ source: QUOTES_SRC.secret, quote: MESSAGES.get(19)?.text ?? "" }],
    },
    { text: "You are planning a trip to Lisbon", by: "sylo", ago: 5 * DAY, sources: [{ source: QUOTES_SRC.run }] },
    { text: "You live near a dentist, Dr Osei, on Mission Street", by: "sylo", ago: 3 * HOUR, sources: [{ source: QUOTES_SRC.task }] },
    { text: "Your check-up is booked for Friday at 9 AM", by: "sylo", ago: 170 * MIN, sources: [{ source: QUOTES_SRC.task }] },
    { text: "You started using Sylo last week", by: "sylo", ago: 6 * DAY, sources: [{ source: QUOTES_SRC.lumped }] },
    { text: "You live in Oakland", by: "sylo", ago: 4 * DAY, sources: [{ source: QUOTES_SRC.lumped }] },
    { text: "You prefer a window seat", by: "sylo", ago: 36 * HOUR, sources: [{ source: QUOTES_SRC.lumped }] },
  ];
}

export function quotesListed(now: number): ListedSource[] {
  const at = (ago: number) => now - ago;
  return [
    { source: QUOTES_SRC.turnMade, kind: "message", at: at(2 * HOUR), version: 1, state: "kept", facts: 1, anchor: { seq: 11 } },
    { source: QUOTES_SRC.swept, kind: "message", at: at(1 * DAY), version: 1, state: "kept", facts: 1, anchor: { seq: 13 } },
    { source: QUOTES_SRC.gone, kind: "message", at: at(2 * DAY), version: 2, state: "deleted", deletedAt: at(1 * HOUR), facts: 1, anchor: { seq: 15 } },
    { source: QUOTES_SRC.mixed, kind: "message", at: at(3 * DAY), version: 1, state: "kept", facts: 2, anchor: { seq: 17 } },
    { source: QUOTES_SRC.secret, kind: "message", at: at(4 * DAY), version: 1, state: "kept", facts: 1, anchor: { seq: 19 } },
    { source: QUOTES_SRC.run, kind: "conversation", at: at(5 * DAY), version: 1, state: "kept", facts: 1, anchor: { from: 21, to: 30 } },
    {
      source: QUOTES_SRC.task,
      kind: "conversation",
      at: at(3 * HOUR + 10 * MIN),
      version: 1,
      state: "kept",
      facts: 2,
      anchor: { seq: 23 },
      title: t`Find a dentist`,
    },
    { source: QUOTES_SRC.lumped, kind: "conversation", at: at(6 * DAY), version: 1, state: "kept", facts: 3 },
  ] as ListedSource[];
}

function answer(seq: number, now: number): AroundEvent {
  const held = MESSAGES.get(seq);
  if (held === undefined) return { kind: "messages_around", requestId: "dev", outcome: "refused", code: "gone" } as AroundEvent;
  const message = { seq, at: now - held.ago, from: "person" as const, text: held.text, clientMessageId: `c-${seq}` } satisfies AroundMessage;
  return {
    kind: "messages_around",
    requestId: "dev",
    outcome: "answered",
    page: { type: "messages_page", requestId: "dev", messages: [message], found: true, moreBefore: true, moreAfter: true },
  } as AroundEvent;
}

/** The chat answers for the messages above, after a beat, as a connection would. */
export function pretendQuotesChat(now: () => number): void {
  pretendAround((target) => ({
    answer: new Promise<AroundEvent>((resolve) => setTimeout(() => resolve(answer(target.seq, now())), 400)),
    cancel: () => {},
  }));
}
