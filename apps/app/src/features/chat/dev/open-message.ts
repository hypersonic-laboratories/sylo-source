/**
 * Dev states for opening a message in context (/chat?state=open-message-…, the sample-data build): a conversation with seqs, then the ask
 * Chat takes from a fact's source (../open-message.ts).
 *
 *   link     a reply names older messages in links (sylo://message/9); a tap opens one as `held` does
 *   held     the message is among the rows: scrolled to, tinted, its quote marked, the tint easing out
 *   older    it is older than the rows held: the page around it, read in place (a pretend answer, ../open-message-reader.ts)
 *   gone / offline / loading / later    the page's plain states
 */
import type { AroundEvent } from "@/core/chat/store";

import { pretendAround } from "../open-message-reader";
import { useOpenMessage } from "../open-message-store";
import { type AssistantItem, type ChatItem, useChat } from "../store";
import type { DevStates, LabRoute } from "./types";

const MIN = 60_000;
const NOW = () => Date.now();

const LINES: [who: "you" | "sylo", text: string][] = [
  ["you", "Morning! Quick one before work."],
  ["sylo", "Morning. Go ahead."],
  ["you", "What's the weather doing on Saturday?"],
  ["sylo", "Dry until the evening, then light rain from about 9. Around 11 degrees."],
  ["you", "Good, we can start outside."],
  ["sylo", "I'll leave the garden chairs on your list."],
  ["you", "Can you help me plan Saturday? Friends are coming round."],
  ["sylo", "Of course. How many people, and should I think about food or just drinks?"],
  ["you", "Six of us. Food too. Honestly, my favourite beer is Guinness, but only on a cold night."],
  [
    "sylo",
    "Noted. For six, I'd put out a **big pot of something** and keep the drinks simple.\n\n- Stew with bread\n- A cheese board\n- Guinness, plus one lighter beer",
  ],
  ["you", "That sounds right. I live near the river, so parking is awkward."],
  ["sylo", "I'll tell everyone to come by tram, and I'll add a note about the nearest car park."],
  ["you", "Perfect. Also, I'm allergic to shellfish so nothing from the sea."],
  ["sylo", "Got it, no shellfish. I'll keep the menu to the stew and the board."],
  ["you", "Can you remind me on Friday to buy the bread?"],
  ["sylo", "Done. I'll remind you on Friday at 5 pm."],
  ["you", "Thanks!"],
  ["sylo", "Any time."],
  ["you", "One more thing: what time should I tell people to come?"],
  ["sylo", "Seven works well. Dinner at half past, so there's time to settle in."],
  ["you", "Seven it is."],
  ["sylo", "I'll put it in the invite."],
];

function item(first: number, k: number, [who, text]: (typeof LINES)[number]): ChatItem {
  const seq = first + k;
  const at = NOW() - (LINES.length - k) * 7 * MIN;
  if (who === "you") return { kind: "user", id: `u-${seq}`, text, at, seq };
  const turn: AssistantItem = {
    kind: "assistant",
    id: `a-${seq}`,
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
}

function hold(first: number) {
  useChat.setState({ items: LINES.map((line, k) => item(first, k, line)), synced: true });
}

const QUOTE = "my favourite beer is Guinness";

/** A reply that points at an older message the way `sylo note search` lets it (../../../fx/message-link.ts), and one address that is not one. */
const LINKED: [who: "sylo", text: string] = [
  "sylo",
  "You told me about the beer [that evening](sylo://message/9), and about the shellfish [a bit later](sylo://message/13). I'd ignore [this one](sylo://message/9?quote=x).",
];

function holdLinked(first: number) {
  useChat.setState({ items: [...LINES, LINKED].map((line, k) => item(first, k, line)), synced: true });
}

function page(first: number, found = true): AroundEvent {
  const around = LINES.map((line, k) => ({ line, k, seq: first + k }));
  return {
    kind: "messages_around",
    requestId: "dev",
    outcome: "answered",
    page: {
      type: "messages_page",
      requestId: "dev",
      found,
      moreBefore: true,
      moreAfter: true,
      messages: around.map(({ line: [who, text], k, seq }) =>
        who === "you"
          ? { seq, at: NOW() - 9 * 24 * 60 * MIN + k * 3 * MIN, from: "person", text, clientMessageId: `c-${seq}` }
          : { seq, at: NOW() - 9 * 24 * 60 * MIN + k * 3 * MIN, from: "sylo", text, messageId: `m-${seq}` },
      ),
    },
  };
}

function older(answer: (try_: number) => AroundEvent | Promise<AroundEvent>) {
  hold(240);
  let tries = 0;
  pretendAround(() => ({ answer: Promise.resolve(answer(tries++)), cancel: () => {} }));
  setTimeout(() => useOpenMessage.getState().open({ seq: 9, quote: QUOTE }), 1200);
}

const refused = (code: string): AroundEvent => ({ kind: "messages_around", requestId: "dev", outcome: "refused", code });

export const DEV: DevStates = {
  "open-message-held": () => {
    hold(1);
    setTimeout(() => useOpenMessage.getState().open({ seq: 9, quote: QUOTE }), 1200);
  },
  "open-message-held-sylo": () => {
    hold(1);
    setTimeout(() => useOpenMessage.getState().open({ seq: 10, quote: "big pot of something" }), 1200);
  },
  "open-message-link": () => holdLinked(1),
  "open-message-older": () => older(() => page(1)),
  "open-message-gone": () => older(() => refused("gone")),
  "open-message-offline": () => older(() => ({ kind: "messages_around", requestId: "dev", outcome: "offline" })),
  "open-message-unsupported": () => older(() => ({ kind: "messages_around", requestId: "dev", outcome: "unsupported" })),
  "open-message-later": () => older((n) => (n === 0 ? refused("busy") : page(1))),
  "open-message-loading": () => {
    hold(240);
    pretendAround(() => ({ answer: new Promise(() => {}), cancel: () => {} }));
    setTimeout(() => useOpenMessage.getState().open({ seq: 9, quote: QUOTE }), 1200);
  },
  "open-message-not-yet": () => older(() => page(1, false)),
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=open-message-held", label: "open message · among the rows held: scrolled to, tinted, its quote marked" },
  { href: "/chat?state=open-message-held-sylo", label: "open message · your Sylo's message among the rows: the bubble tinted" },
  { href: "/chat?state=open-message-link", label: "open message · a reply's link to an older message: tap it, the chat scrolls to it and tints it" },
  { href: "/chat?state=open-message-older", label: "open message · older than the rows held: the page around it, read in place" },
  { href: "/chat?state=open-message-not-yet", label: "open message · the page around one that can't be opened yet" },
  { href: "/chat?state=open-message-gone", label: "open message · gone: That message isn't here anymore" },
  { href: "/chat?state=open-message-offline", label: "open message · offline, with Try again" },
  { href: "/chat?state=open-message-later", label: "open message · busy, then Try again reads it" },
  { href: "/chat?state=open-message-unsupported", label: "open message · this connection can't read older messages" },
  { href: "/chat?state=open-message-loading", label: "open message · opening, no answer yet" },
];
