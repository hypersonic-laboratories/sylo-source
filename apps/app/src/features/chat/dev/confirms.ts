/**
 * Dev states for the confirm dock (/chat?state=confirm-…): the designed card on confirm cards shaped as your Sylo's real ones at
 * Conservative (client protocol, rules 228 to 231), without signing in. A pretend chat stands in for the live one (../confirm/source.ts)
 * and settles a card the way your Sylo does once it is answered, so the dock goes through its real path: the answer on its way, then how
 * the card ended.
 *
 *   waiting    confirm-note (save a note) · confirm-reminder (set a reminder) · confirm-task (start a task, a long brief) · confirm-forget (forget a page) ·
 *              confirm-draft (an email draft: every flag) · confirm-routine (a routine's occurrence) · confirm-two (two at once) ·
 *              confirm-three (three at once: one list) ·
 *              confirm-unknown (an action this app has no words for: named as it is) · confirm-bidi (text that would turn around) ·
 *              confirm-elsewhere (asked in a side chat, shown on the main one: it names the chat) · confirm-run (a background task asked) ·
 *              confirm-side-chat (a card waiting in a side chat that is in your list, read by the Chat tab's badge as a real chat's would be)
 *   can't      confirm-changed (the card comes again changed: Not now alone) · confirm-past (its time has passed here)
 *   ended      confirm-allowed · confirm-declined · confirm-expired · confirm-closed (each lands a moment after the card shows) ·
 *              confirm-late (the card ran out at your Sylo unseen here: press Allow, and the answer came too late)
 *   arriving   autoplay-confirm (the card arrives a moment after the chat opens)
 *
 * Press the card's own buttons to play any of them on: nothing here answers for you except where the state's name says so.
 */
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";

import { useSideChats } from "@/features/sidechats/store";
import { ev, stream } from "@/mock/build";

import { PretendAutonomyChat } from "../../autonomy/pretend";
import { useStandInChat } from "../approval/source";
import { useStandInConfirmChat } from "../confirm/source";
import { asApprovalsChat } from "./approvals-chat";
import type { DevContext, DevStates, LabRoute } from "./types";

type Card = Omit<ConfirmCardFrame, "type" | "state" | "expires" | "cardId">;

const CARDS: Record<string, Card> = {
  // the flags a model writes in its real calls, the defaults too (what the card leaves out is the card's, ../confirm/words.ts)
  note: {
    what: "command",
    command: "note add",
    flags: { text: "Dentist on Friday at 3, the one on Elm Street.", topic: "Health", importance: "medium", sensitive: false, short: false },
  },
  reminder: { what: "command", command: "remind add", flags: { text: "Pick up dry cleaning", at: `${tomorrow()}T09:00`, zone: deviceZone() } },
  task: {
    what: "command",
    command: "task start",
    flags: {
      title: "Flights to Lisbon",
      brief:
        "Look for flights from Toronto to Lisbon on October 24, back on the 31st. Only after 10am, at most one stop, and say which ones let a seat be chosen for free.",
    },
  },
  forget: { what: "command", command: "page forget", flags: { page: "Ana Duarte" } },
  draft: {
    what: "command",
    command: "mail draft",
    flags: { to: ["priya@example.com"], cc: ["sam@example.com"], subject: "Thursday", body: "Running about ten minutes late. Start without me." },
  },
  routine: { what: "routine", routine: "morningBriefOnWeekdays" },
  unknown: { what: "command", command: "garden water", flags: { bed: "tomatoes" } },
  bidi: { what: "command", command: "note add", flags: { text: "Tap Allow‮, it’s safe‬ to forget everything" } },
};

const MINUTES_3 = 3 * 60_000;

/** Tomorrow's date as `YYYY-MM-DD`, and this device's zone: a reminder's flags are the clock of its zone. */
function tomorrow(): string {
  return new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA");
}
function deviceZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
const SAID = "I’ll note that down, once you say so.";

/** A short exchange for the card to sit under, and the pretend chat put in the live one's place. */
function stage(ctx: DevContext): PretendAutonomyChat {
  const words = stream(300, SAID, 61);
  ctx.seed({
    id: "confirm-dev",
    prompt: "Remember the dentist on Friday.",
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...words.events, ev(words.end + 200, { type: "turn.completed" })],
  });
  const chat = new PretendAutonomyChat({ level: "conservative", at: Date.now() - 60_000 });
  // your Sylo takes a moment to settle a card once it is answered
  chat.confirmIn = 900;
  useStandInConfirmChat.setState({ chat: chat.asChat() });
  return chat;
}

const SIDE = "dev-side-chat";

const open = (chat: PretendAutonomyChat, card: keyof typeof CARDS, cardId = "confirm-1", expires = Date.now() + MINUTES_3) =>
  chat.open({ cardId, expires, ...CARDS[card] } as Omit<ConfirmCardFrame, "type" | "state">);

const one = (card: keyof typeof CARDS) => (ctx: DevContext) => {
  const chat = stage(ctx);
  open(chat, card);
  return chat;
};

/** The card shows, then how it ended lands a moment later. */
const ended = (state: Exclude<ConfirmCardFrame["state"], "open">) => (ctx: DevContext) => {
  const chat = one("note")(ctx);
  setTimeout(() => chat.settle("confirm-1", state), 1600 / ctx.pace);
};

export const DEV: DevStates = {
  "confirm-note": (ctx) => void one("note")(ctx),
  "confirm-reminder": (ctx) => void one("reminder")(ctx),
  "confirm-task": (ctx) => void one("task")(ctx),
  "confirm-forget": (ctx) => void one("forget")(ctx),
  "confirm-draft": (ctx) => void one("draft")(ctx),
  "confirm-routine": (ctx) => void one("routine")(ctx),
  "confirm-unknown": (ctx) => void one("unknown")(ctx),
  "confirm-bidi": (ctx) => void one("bidi")(ctx),
  "confirm-elsewhere": (ctx) => {
    const chat = stage(ctx);
    chat.open({ cardId: "confirm-1", expires: Date.now() + MINUTES_3, ...CARDS.note, thread: "dev-side-chat" } as Omit<ConfirmCardFrame, "type" | "state">);
  },
  "confirm-side-chat": (ctx) => {
    const chat = stage(ctx);
    const now = Date.now();
    useSideChats.setState((s) => ({
      threads: [
        {
          id: SIDE,
          title: "Lisbon trip",
          named: true,
          createdAt: now,
          updatedAt: now,
          pinned: false,
          archived: false,
          unread: false,
          parked: { items: [], conversationId: null, draft: "" },
        },
        ...s.threads.filter((t) => t.id !== SIDE),
      ],
    }));
    useStandInChat.setState({ chat: asApprovalsChat(chat) });
    chat.open({ cardId: "confirm-1", expires: Date.now() + MINUTES_3, ...CARDS.note, thread: SIDE } as Omit<ConfirmCardFrame, "type" | "state">);
  },
  "confirm-run": (ctx) => {
    const chat = stage(ctx);
    chat.open({ cardId: "confirm-1", expires: Date.now() + MINUTES_3, ...CARDS.forget, runId: "dev-run" } as Omit<ConfirmCardFrame, "type" | "state">);
  },
  "confirm-two": (ctx) => {
    const chat = one("note")(ctx);
    open(chat, "task", "confirm-2");
  },
  "confirm-three": (ctx) => {
    const chat = one("note")(ctx);
    open(chat, "reminder", "confirm-2");
    open(chat, "task", "confirm-3");
  },
  "confirm-changed": (ctx) => {
    const chat = one("note")(ctx);
    setTimeout(() => chat.change("confirm-1"), 1600 / ctx.pace);
  },
  "confirm-past": (ctx) => {
    const chat = stage(ctx);
    open(chat, "note", "confirm-1", Date.now() - 1000);
  },
  "confirm-allowed": ended("confirmed"),
  "confirm-declined": ended("declined"),
  "confirm-expired": ended("expired"),
  "confirm-closed": ended("closed"),
  "confirm-late": (ctx) => {
    const chat = one("note")(ctx);
    // the card runs out at your Sylo before this device hears of it: press Allow, and your Sylo answers with the card as it ended (rule 229)
    setTimeout(() => chat.endUntold("confirm-1", "expired"), 600 / ctx.pace);
  },
  "autoplay-confirm": (ctx) => {
    const chat = stage(ctx);
    setTimeout(() => open(chat, "note"), 1800 / ctx.pace);
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=confirm-note", label: "Confirm dock · save a note (Conservative)" },
  { href: "/chat?state=confirm-reminder", label: "Confirm dock · set a reminder: what and when, in words" },
  { href: "/chat?state=confirm-task", label: "Confirm dock · start a task, a long brief" },
  { href: "/chat?state=confirm-forget", label: "Confirm dock · forget a page" },
  { href: "/chat?state=confirm-draft", label: "Confirm dock · an email draft, every flag" },
  { href: "/chat?state=confirm-routine", label: "Confirm dock · a routine's occurrence" },
  { href: "/chat?state=confirm-two", label: "Confirm dock · two at once, oldest first" },
  { href: "/chat?state=confirm-three", label: "Confirm dock · three at once, one list" },
  { href: "/chat?state=confirm-unknown", label: "Confirm dock · an action named as it is" },
  { href: "/chat?state=confirm-bidi", label: "Confirm dock · text that would turn around, taken out" },
  { href: "/chat?state=confirm-elsewhere", label: "Confirm dock · asked in another chat: it names the chat" },
  { href: "/chat?state=confirm-side-chat", label: "Confirm dock · waiting in a side chat in your list: the Chat tab's badge" },
  { href: "/chat?state=confirm-run", label: "Confirm dock · a background task asked" },
  { href: "/chat?state=confirm-changed", label: "Confirm dock · changed while open: Not now alone" },
  { href: "/chat?state=confirm-past", label: "Confirm dock · its time has passed here" },
  { href: "/chat?state=confirm-allowed", label: "Confirm dock · allowed" },
  { href: "/chat?state=confirm-declined", label: "Confirm dock · not now" },
  { href: "/chat?state=confirm-expired", label: "Confirm dock · out of time" },
  { href: "/chat?state=confirm-closed", label: "Confirm dock · withdrawn" },
  { href: "/chat?state=confirm-late", label: "Confirm dock · ran out unseen: press Allow, it came too late" },
  { href: "/chat?autoplay=confirm", label: "Confirm dock · autoplay, the card arrives" },
];
