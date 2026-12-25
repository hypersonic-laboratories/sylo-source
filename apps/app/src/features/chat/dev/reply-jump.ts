/**
 * Dev states for a tap on the quote over a reply (/chat?state=reply-jump-…, the sample-data build): a long conversation whose last messages
 * are replies to an early one, so the original is far above, and the same when it is older than the rows held.
 *
 *   reply-jump          the original is among the rows: a tap scrolls to it and tints it for a moment
 *   reply-jump-older    it is older than the rows held: a tap looks for it and opens the page around it
 *   reply-jump-gone     nothing is found: a tap says so, calmly
 *   reply-part          a longer answer to select a part of and reply to (Select, or the mouse and the Reply beside it)
 */
import type { AroundEvent, SearchEvent } from "@/core/chat/store";

import { pretendAround } from "../open-message-reader";
import { pretendSearch } from "../search/reader";
import { type AssistantItem, type ChatItem, useChat } from "../store";
import type { DevStates, LabRoute } from "./types";

const MIN = 60_000;
const TARGET = "Your 9:05 flight to Lisbon leaves from gate 14 and boards at 8:35. Bring your passport for the check-in desk.";
const LATER = [
  ["you", "Can you also find a taxi for the morning?"],
  ["sylo", "A taxi at 6:30 would get you there with time to spare. Want me to book it?"],
  ["you", "Yes please, 6:30."],
  ["sylo", "Booked for 6:30, pickup at your door."],
  ["you", "And what about the hotel on the second night?"],
  ["sylo", "I found two near the river, one at 92 euros and one at 118. The cheaper one has a late checkout."],
  ["you", "Take the cheaper one."],
  ["sylo", "Done. Confirmation is in your email."],
  ["you", "Great. Anything I should pack for the weather?"],
  ["sylo", "Mild, around 19 degrees with a chance of rain on Sunday. A light jacket and an umbrella."],
  ["you", "Okay."],
  ["sylo", "Anything else for the trip?"],
  ["you", "Remind me to charge the camera tonight."],
  ["sylo", "I'll remind you at 8 this evening."],
  ["you", "Thanks!"],
  ["sylo", "Any time."],
] as const;

type Line = readonly [who: "you" | "sylo", text: string];
const BEFORE: Line[] = [
  ["you", "Morning! I need help with a trip."],
  ["sylo", "Morning. Where to, and when?"],
  ["you", "Lisbon, this Saturday, for two nights."],
  ["sylo", "Nice. Do you want me to look at flights first or the hotel?"],
  ["you", "Flights first."],
  ["sylo", "Looking now. Early or late in the day?"],
  ["you", "Early."],
];
const LINES: Line[] = [
  ...BEFORE,
  ["you", "I'm flying to Lisbon on Saturday."],
  ["sylo", TARGET],
  ["you", "Great, thanks."],
  ["sylo", "Safe travels. Tell me if the plans change."],
  ...LATER,
  ...LATER.map(([who, text]): Line => [who, `${text} (again)`]),
  ...LATER.map(([who, text]): Line => [who, `${text} (and again)`]),
];

function rows(): ChatItem[] {
  const now = Date.now();
  const made: ChatItem[] = LINES.map(([who, text], k) => {
    const seq = k + 1;
    const at = now - (LINES.length - k + 3) * 6 * MIN;
    if (who === "you") return { kind: "user", id: `p:c-${seq}`, text, at, seq };
    const turn: AssistantItem = {
      kind: "assistant",
      id: `a-${seq}`,
      serverId: `s:m-${seq}`,
      trigger: "message",
      startedAt: at,
      firstEventAt: at,
      steps: [],
      text,
      textAt: at,
      textDone: true,
      phase: "done",
      completedAt: at,
      seq,
    };
    return turn;
  });
  const next = LINES.length + 1;
  made.push(
    {
      kind: "user",
      id: `p:c-${next}`,
      text: `> ${TARGET.slice(0, 60)}\n\nWhich gate was that again?`,
      at: now - 4 * MIN,
      seq: next,
      replyToId: `m-${BEFORE.length + 2}`,
    },
    {
      kind: "assistant",
      id: `a-${next + 1}`,
      serverId: `s:m-${next + 1}`,
      trigger: "message",
      startedAt: now - 3 * MIN,
      firstEventAt: now - 3 * MIN,
      steps: [],
      text: `> ${TARGET.slice(0, 60)}\n\nGate 14, and it boards at 8:35.`,
      textAt: now - 3 * MIN,
      textDone: true,
      phase: "done",
      completedAt: now - 3 * MIN,
      seq: next + 1,
    },
  );
  return made;
}

const ANSWER = `Three places near the river have a table for four on **Saturday**.

1. **Taberna do Rio**: the grilled fish is what people go for, and the terrace is covered. Around 28 euros each, and they hold a table for 15 minutes.
2. **Casa Alegre**: small, loud and cheerful, with a set menu that changes each week. Around 22 euros each.
3. **O Forno**: wood-fired bread, slow lamb and a long wine list. Around 35 euros each.

I would pick the first: it is five minutes from your hotel, and Maya can eat everything on the menu. Shall I book it for 8?`;

function part() {
  const now = Date.now();
  const [ask, answer] = rows().slice(0, 2);
  if (ask?.kind !== "user" || answer?.kind !== "assistant") return;
  const at = now - 5 * MIN;
  useChat.setState({
    items: [
      { ...ask, text: "Where could we eat on Saturday night?", at: at - MIN },
      { ...answer, text: ANSWER, startedAt: at, firstEventAt: at, textAt: at, completedAt: at },
    ],
    synced: true,
  });
}

function hold(skip = 0) {
  useChat.setState({ items: rows().slice(skip), synced: true });
}

const answeredSearch = (hits: { seq: number; at: number; from: "person" | "sylo"; excerpt: string; marks: [number, number][] }[]): SearchEvent => ({
  kind: "search",
  requestId: "dev",
  outcome: "answered",
  page: { type: "search_page", requestId: "dev", hits },
});

function around(): AroundEvent {
  const at = Date.now() - 9 * 24 * 60 * MIN;
  return {
    kind: "messages_around",
    requestId: "dev",
    outcome: "answered",
    page: {
      type: "messages_page",
      requestId: "dev",
      found: true,
      moreBefore: true,
      moreAfter: true,
      messages: LINES.slice(BEFORE.length - 1, BEFORE.length + 3).map(([who, text], k) => {
        const seq = BEFORE.length + k;
        return who === "you"
          ? { seq, at: at + k * MIN, from: "person" as const, text, clientMessageId: `c-${seq}` }
          : { seq, at: at + k * MIN, from: "sylo" as const, text, messageId: `m-${seq}` };
      }),
    },
  };
}

export const DEV: DevStates = {
  "reply-jump": () => hold(),
  "reply-part": () => part(),
  "reply-jump-older": () => {
    // the messages up to the original are older than the rows held: the reply names a message the device does not have
    hold(BEFORE.length + 3);
    pretendSearch(() => ({
      answer: Promise.resolve(
        answeredSearch([{ seq: BEFORE.length + 2, at: Date.now(), from: "sylo", excerpt: "Your 9:05 flight to Lisbon leaves from gate 14", marks: [[5, 9]] }]),
      ),
      cancel: () => {},
    }));
    pretendAround(() => ({ answer: Promise.resolve(around()), cancel: () => {} }));
  },
  "reply-jump-gone": () => {
    hold(BEFORE.length + 3);
    pretendSearch(() => ({ answer: Promise.resolve(answeredSearch([])), cancel: () => {} }));
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=reply-jump", label: "reply · a tap on the quote scrolls to the original and tints it" },
  { href: "/chat?state=reply-jump-older", label: "reply · the original is older than the rows held: opened in place around it" },
  { href: "/chat?state=reply-part", label: "reply · a part of a longer answer, selected: the strip and the sent bubble quote it" },
  { href: "/chat?state=reply-jump-gone", label: "reply · the original can't be found: said calmly" },
];
