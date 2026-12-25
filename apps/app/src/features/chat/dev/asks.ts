/**
 * Dev states for the approval dock (/chat?state=<name>): the designed card on approvals shaped as your Sylo's real ones, without signing in.
 * A pretend chat stands in for the live one (approval/source.ts): its cards carry words written by the real `approvalWords` from sample
 * action objects, and it answers a yes or a no the way your Sylo does (on its way, then approved and how it ended, or declined), so the dock
 * goes through its real path: the Undo window, the receipt, the reason when a yes isn't taken.
 *
 *   waiting    ask-send · ask-long (a long message: Show all) · ask-empty (no text) · ask-files (three attachments: kept, kept under another name, not in the Library) · ask-event · ask-share · ask-delete (a hold) ·
 *              ask-purchase (a hold) · ask-purchase-repeat (a second payment) · ask-call (a phone call) · ask-call-allowed (to a number you allowed) · ask-run (asked by a background run) · ask-two (two at once, oldest first) · ask-test (a test action) ·
 *              ask-contact (a message to a contact with a photo) · ask-contact-initials (one with none)
 *   apps       ask-app (a GitHub issue: title and text) · ask-app-long (an issue with a long text) · ask-app-many (many fields: text, numbers, yes and no)
 *   can't      ask-unreadable (this device can't read it: the no alone) · ask-past (its time has passed on this device's clock) ·
 *              ask-unsigned (this device can't sign: said after the yes) · ask-refused (your Sylo doesn't take the yes: the card comes back) ·
 *              ask-changed (the card comes again changed a moment after it shows: no words, the no alone)
 *   answered   ask-held (the yes pressed: the Undo window) · ask-approving (on its way, your Sylo slow to answer) · ask-done ·
 *              ask-failed · ask-interrupted · ask-declined · ask-expired · ask-closed (each lands a moment after the card shows)
 *   elsewhere  ask-elsewhere (a card waiting in a side chat) · ask-in-side (that card with its side chat on screen) · ask-orphan (one naming a side chat that isn't in your list: shown here)
 *   arriving   autoplay-ask (the card arrives a moment after the chat opens) · autoplay-ask-long (the same, at the end of a long conversation)
 *
 * Press the card's own buttons to play any of them on: nothing here answers for you except where the state's name says so.
 */
import type { TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { FileRef } from "@sylo/protocol/client/files";
import { contactConnection } from "@sylo/protocol/client/requests";
import type { ApprovalWords, EmailParts } from "@/core/chat/approval";
import { approvalWords } from "@/core/chat/approval";
import type { ApprovalAnswer, ApprovalReceipt, ApprovalView, ChatStore, HeldView, ReviseOutcome } from "@/core/chat/store";
import { KnownFiles, withFileNotes } from "@/core/files/provenance";
import { startSampleCalls } from "@/features/calls/sample";
import { useConnectors } from "@/features/onboarding/connect/connectors";
import { sampleId } from "@/features/onboarding/connect/sample";
import { useSideChats } from "@/features/sidechats/store";
import { ev, stream } from "@/mock/build";
import { scenarios } from "@/mock/scenarios";
import { usePresence } from "@/presence/store";

import { chatPort, dropHeld, holdYes } from "../approval/held";
import { useStandInChat } from "../approval/source";
import { useStandInContacts } from "../approval/use-contacts";
import type { DevContext, DevStates, LabRoute } from "./types";

const MAIL = "dev-mail";
const REPOS = "dev-repos";
const LABELS: Record<string, string> = { [MAIL]: "maya@example.com", [REPOS]: "maya-example", [sampleId("gmail")]: "maya@example.com" };
const BASE = { v: 1, type: "action", account: new Uint8Array(32), run: "turn-1", idem: new Uint8Array(16), connection: MAIL };

const LATE =
  "Hi Priya,\n\nI’m running about ten minutes late for Thursday’s review. Please start without me and I’ll catch up as soon as I’m in.\n\nThanks,\nMaya";
const CONTACT_WORDS = "I’m landing at 6:40 on Thursday, so dinner at eight works. Shall I book the place by the river for four?";
/** A drawn stand-in for a photo: nobody's picture. */
const DEV_PHOTO = `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#7fa6c9"/><circle cx="20" cy="16" r="7" fill="#f3d9c2"/><path d="M6 40a14 14 0 0 1 28 0z" fill="#2f4a63"/></svg>')}`;
const DEV_CONTACTS = [
  { id: "dev-contact-jack", name: "Jack", account: "dev-account-jack", photo: DEV_PHOTO },
  { id: "dev-contact-sam", name: "Sam Lee", account: "dev-account-sam" },
];
const LONG = [
  "Hi Priya,",
  "Thanks for sending the plan over. I read it through twice, and most of it works for me as it stands.",
  "Three things I’d change before we send it on. First, the timeline: the second milestone lands in the same week as the office move, so I’d push it by a week. Second, the budget table counts the venue twice, once under travel and once under events. Third, I’d name an owner for each open question, so none of them drifts.",
  "If that sounds right to you, I can make the edits tonight and send the new version to the whole group in the morning. If you’d rather talk it through first, I’m free after two on Thursday.",
  "Either way, thank you for pulling this together so quickly.",
  "Maya",
].join("\n\n");

/** The Library the files card is read against (the `files` action): two of its three attachments are there. */
const stored = (id: string, name: string, fill: number, size: number, over: Partial<FileRef>): FileRef => ({
  id: `f${id}`.padEnd(22, "A"),
  name,
  media: "application/pdf",
  size,
  sha256: encodeBase64url(new Uint8Array(32).fill(fill)),
  source: { kind: "output" },
  at: "2026-10-14T09:30:00.000Z",
  waiting: false,
  words: true,
  ...over,
});
const LIBRARY = new KnownFiles();
LIBRARY.complete([
  stored("1", "2026 return.pdf", 1, 482_133, { path: "Taxes/2026", source: { kind: "download", origin: "https://portal.tax.example.com/forms" } }),
  stored("2", "Return, previous year.pdf", 2, 120_400, { source: { kind: "device" }, at: "2025-04-02T16:10:00.000Z" }),
]);
const lookedUp = (words: ApprovalWords | undefined) =>
  words?.rows.some((row) => row.label === "Attached" && row.of?.name.startsWith("2026 return")) ? withFileNotes(words, LIBRARY, Date.now()) : words;

const ACTIONS: Record<string, TapeMap> = {
  send: { ...BASE, kind: "send", to: ["priya@example.com"], subject: "Thursday’s review", text: LATE },
  long: {
    ...BASE,
    kind: "send",
    to: ["priya@example.com", "sam@example.com"],
    cc: ["team@example.com"],
    subject: "The plan, with three changes",
    text: LONG,
    attachments: [
      { name: "plan-v2.pdf", media: "application/pdf", size: 482_133, hash: new Uint8Array(32) },
      { name: "budget.xlsx", media: "application/octet-stream", size: 38_912, hash: new Uint8Array(32) },
    ],
    reply: "m-1",
  },
  // three attachments as a card names them: one the Library keeps as it is called, one it keeps under another name, one it does not have
  files: {
    ...BASE,
    kind: "send",
    to: ["accountant@example.com"],
    subject: "My 2026 return",
    text: "Hi,\n\nMy return is attached, with last year's for comparison and the receipts folder.\n\nMaya",
    attachments: [
      { name: "2026 return.pdf", media: "application/pdf", size: 482_133, hash: new Uint8Array(32).fill(1) },
      { name: "last year.pdf", media: "application/pdf", size: 120_400, hash: new Uint8Array(32).fill(2) },
      { name: "receipts.zip", media: "application/zip", size: 3_900_000, hash: new Uint8Array(32).fill(3) },
    ],
  },
  empty: { ...BASE, kind: "send", to: ["priya@example.com"], subject: "The file you asked for", text: "" },
  contact: { ...BASE, connection: contactConnection("dev-contact-jack"), kind: "send", to: ["Jack"], text: CONTACT_WORDS },
  "contact-initials": { ...BASE, connection: contactConnection("dev-contact-sam"), kind: "send", to: ["Sam Lee"], text: CONTACT_WORDS },
  test: { ...BASE, connection: "test", kind: "send", to: ["priya@example.com"], subject: "A test", text: "This is only a test." },
  event: {
    ...BASE,
    kind: "event",
    title: "Design review",
    start: Date.UTC(2026, 9, 15, 14, 0),
    end: Date.UTC(2026, 9, 15, 15, 0),
    place: "Room 4",
    attendees: ["priya@example.com", "sam@example.com"],
    notify: true,
    note: "Bring the two layouts we liked.",
  },
  share: { ...BASE, kind: "share", what: "file", items: ["Lisbon itinerary.pdf"], with: ["priya@example.com"], access: "view" },
  delete: { ...BASE, kind: "delete", what: "email", items: ["Your receipt from Arbour", "Weekly digest", "Password changed"] },
  purchase: { ...BASE, kind: "purchase", merchant: "tap.pt", amount: 62000, currency: "USD", payment: "site-card", items: "TAP 1331 to Lisbon, Oct 12" },
  call: {
    ...BASE,
    connection: "call-dev",
    kind: "call",
    to: "+14165550187",
    name: "BlueWave Pool Service",
    topic: "Pool cleaning",
    purpose: "Book the every-other-week plan if a visit is under $150. Don’t pay anything on the call.",
    for: "Carla Mendes",
    line: "fixed",
    share: ["The quote from last week"],
    voice: "hazel",
    voicemail: "standard",
    minutes: 10,
    hold: 5,
    record: true,
  },
  // a call to a number the person allowed (crypto objects spec, rule 263): the sample calls' "allowed" list names it Mum
  "call-allowed": {
    ...BASE,
    connection: "call-dev-2",
    kind: "call",
    to: "+14165550118",
    name: "Mum",
    topic: "Testing a call",
    purpose: "Say hello, check the line is clear, and hang up.",
    for: "Carla Mendes",
    line: "allowed",
    voice: "aster",
    voicemail: "none",
    minutes: 2,
    hold: 1,
    record: false,
  },
  unreadable: { ...BASE, kind: "teleport" },
  app: {
    ...BASE,
    connection: REPOS,
    kind: "app",
    app: "github",
    tool: "github.create-issue",
    version: "20261014_00",
    fields: [
      { name: "owner", label: "Owner", value: "maya-example" },
      { name: "repo", label: "Repository", value: "garden" },
      { name: "title", label: "Title", value: "Water the tomatoes twice when it’s hot" },
      { name: "body", label: "Text", value: "The forecast says 34° on Thursday and Friday.\nWater in the morning and again after six." },
    ],
  },
  "app-long": {
    ...BASE,
    connection: REPOS,
    kind: "app",
    app: "github",
    tool: "github.create-issue",
    version: "20261014_00",
    fields: [
      { name: "owner", label: "Owner", value: "maya-example" },
      { name: "repo", label: "Repository", value: "garden" },
      { name: "title", label: "Title", value: "The plan, with three changes" },
      { name: "body", label: "Text", value: LONG },
    ],
  },
  "app-many": {
    ...BASE,
    connection: REPOS,
    kind: "app",
    app: "github",
    tool: "github.comment",
    version: "20261014_00",
    fields: [
      { name: "owner", label: "Owner", value: "maya-example" },
      { name: "repo", label: "Repository", value: "garden" },
      { name: "number", label: "Issue", value: 12 },
      { name: "body", label: "Comment", value: "Done for this week. The new hose reaches the back bed now." },
      { name: "notify", label: "Tell the watchers", value: true },
      { name: "lock", label: "Lock the issue", value: false },
      { name: "label", label: "Label", value: "watering" },
      { name: "milestone", label: "Milestone", value: 3 },
    ],
  },
};

type Behaviour = {
  /** How a yes ends once approved, or `refused`: your Sylo doesn't take it the first time. */
  yes?: "done" | "failed" | "interrupted" | "refused" | "never";
  /** This device can't sign for the card. */
  unsigned?: boolean;
};

type Card = { view: ApprovalView; behaviour: Behaviour; action: TapeMap; refusedOnce?: boolean };

const NO_CONFIRMS: ReadonlyMap<string, { readonly state: string }> = new Map();

/** How long the pretend Sylo takes to answer. */
const ANSWERS_IN = 900;
const ENDS_IN = 1800;

/**
 * A chat that holds approval cards and nothing else: the parts of src/core's chat the dock reads (its snapshot's cards, receipts and notice)
 * and answers through (`approve`, `decline`), behaving as your Sylo does. Dev only.
 */
class PretendChat {
  readonly #listeners = new Set<() => void>();
  readonly #cards = new Map<string, Card>();
  #receipts: readonly ApprovalReceipt[] = [];
  #notice: { kind: "approval_not_signed"; id: number } | undefined;
  #notices = 0;
  #revisions = 0;
  #snapshot = this.#build();

  constructor() {
    // which chat is on screen decides whose cards wait on the person here, as the live chat's presence does (features/chat/link.ts)
    let on = useSideChats.getState().current;
    useSideChats.subscribe(({ current }) => {
      if (current === on) return;
      on = current;
      this.#changed();
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot() {
    return this.#snapshot;
  }

  /** The confirm cards the nav's waiting count reads beside the approvals (nav/accessory/store.ts): none here. */
  get confirmCards() {
    return NO_CONFIRMS;
  }

  open(
    cardId: string,
    action: TapeMap,
    more: { expires?: number; thread?: string; runId?: string; always?: true; repeat?: number } = {},
    behaviour: Behaviour = {},
  ) {
    const view: ApprovalView = {
      cardId,
      expires: more.expires ?? Date.now() + 2 * 60 * 60 * 1000,
      ...(more.runId === undefined ? {} : { runId: more.runId }),
      ...(more.thread === undefined ? {} : { thread: more.thread }),
      words: lookedUp(approvalWords(action, (connection) => LABELS[connection])),
      root: cardId,
      canRevise: approvalWords(action, (connection) => LABELS[connection])?.email !== undefined,
      answer: { kind: "none" },
      ...(more.always === undefined ? {} : { always: true as const }),
      ...(more.repeat === undefined ? {} : { repeat: more.repeat }),
      ...(typeof action.connection === "string" ? { connection: action.connection } : {}),
    };
    this.#cards.set(cardId, { view, behaviour, action });
    this.#changed();
  }

  approve(cardId: string) {
    const card = this.#cards.get(cardId);
    if (!card) return;
    if (card.view.words === undefined || card.behaviour.unsigned || card.view.expires <= Date.now()) {
      this.#notices += 1;
      this.#notice = { kind: "approval_not_signed", id: this.#notices };
      this.#changed();
      return;
    }
    this.#answer(cardId, { kind: "sending", decision: "approve" });
    const yes = card.behaviour.yes ?? "done";
    if (yes === "never") return;
    setTimeout(() => {
      if (yes === "refused" && !card.refusedOnce) {
        card.refusedOnce = true;
        this.#answer(cardId, { kind: "refused", code: "expired" });
        return;
      }
      this.settle(cardId, "approved");
      setTimeout(() => this.settle(cardId, "approved", yes === "refused" ? "done" : yes), ENDS_IN);
    }, ANSWERS_IN);
  }

  /**
   * The person's edit of an email: the card is withdrawn and a new one stands in its place, with its own yes to give, as your Sylo's desk does
   * (rule 748). It keeps the first card's place (`root`), and the withdrawn one leaves no receipt.
   */
  async revise(cardId: string, edit: EmailParts): Promise<ReviseOutcome> {
    const card = this.#cards.get(cardId);
    if (!card) return { ok: false, code: "not_open" };
    card.view = { ...card.view, isRevising: true };
    this.#changed();
    await new Promise((resolve) => setTimeout(resolve, 350));
    const action = { ...card.action, to: edit.to, cc: edit.cc, subject: edit.subject, text: edit.text } as TapeMap;
    this.#revisions += 1;
    const next = `${card.view.root ?? cardId}-r${this.#revisions}`;
    this.#cards.delete(cardId);
    this.open(next, action, { expires: card.view.expires }, card.behaviour);
    const opened = this.#cards.get(next);
    if (opened) opened.view = { ...opened.view, root: card.view.root ?? cardId };
    this.#changed();
    return { ok: true, cardId: next };
  }

  decline(cardId: string) {
    if (!this.#cards.has(cardId)) return;
    this.#answer(cardId, { kind: "sending", decision: "decline" });
    setTimeout(() => this.settle(cardId, "declined"), ANSWERS_IN);
  }

  /** The card comes again with another action while it's open: the chat shows none of it from then on, and signs nothing under it. */
  change(cardId: string) {
    const card = this.#cards.get(cardId);
    if (!card) return;
    const { reading: _gone, ...kept } = card.view;
    card.view = { ...kept, words: undefined, isChanged: true };
    this.#changed();
  }

  readonly #heldListeners = new Set<(held: HeldView) => void>();
  #held: HeldView | undefined;

  /** Hears the action held under a pre-approval, as the chat's `onHeld` does (client protocol, rule 806). */
  readonly onHeld = (listener: (held: HeldView) => void): (() => void) => {
    this.#heldListeners.add(listener);
    if (this.#held) listener(this.#held);
    return () => this.#heldListeners.delete(listener);
  };

  /** An action held under a pre-approval, or how it ended: told to whoever hears holds. */
  hold(held: HeldView) {
    this.#held = held;
    for (const listener of this.#heldListeners) listener(held);
  }

  /** A press on Cancel: nothing goes out. */
  cancelHeld(heldId: string) {
    if (this.#held?.heldId === heldId && this.#held.state === "holding") this.hold({ ...this.#held, state: "cancelled" });
  }

  /** The card leaves the open ones with a receipt of what became of it, as your Sylo's card does. */
  settle(cardId: string, state: ApprovalReceipt["state"], outcome?: ApprovalReceipt["outcome"]) {
    const words = this.#cards.get(cardId)?.view.words ?? this.#receipts.find((receipt) => receipt.cardId === cardId)?.words;
    this.#cards.delete(cardId);
    const receipt: ApprovalReceipt = { cardId, state, ...(outcome === undefined ? {} : { outcome }), words };
    this.#receipts = [...this.#receipts.filter((each) => each.cardId !== cardId), receipt].slice(-3);
    this.#changed();
  }

  #answer(cardId: string, answer: ApprovalAnswer) {
    const card = this.#cards.get(cardId);
    if (!card) return;
    card.view = { ...card.view, answer };
    this.#changed();
  }

  #build() {
    const approvals = [...this.#cards.values()].map((card) => card.view);
    return {
      items: [],
      approvals,
      cards: [],
      // as the real chat's snapshot: an approval with its answer on its way is settled, so it is not waiting (core/chat/store.ts `settledCards`)
      settledCards: new Set(approvals.filter((view) => view.answer.kind === "sending").map((view) => view.cardId)),
      answeredCards: new Map(),
      threads: new Map(),
      // the side chat a card names is one this conversation keeps by name, so it can be opened (the orphan's is not: it shows where the person is)
      threadChanges: new Map(approvals.filter((view) => view.thread === SIDE).map((view) => [SIDE, { title: "Lisbon trip" }] as const)),
      erasing: [],
      erased: [],
      approvalReceipts: this.#receipts,
      // what the nav's waiting count reads beside the approvals (nav/accessory/waiting.ts): none here
      routineCards: [],
      confirmCards: [],
      notice: this.#notice,
      status: { kind: "connecting", attempt: 0 },
      isOpen: true,
      hasSynced: true,
    };
  }

  #changed() {
    this.#snapshot = this.#build();
    // the header's "Needs you", as your Sylo's presence says it while a card is open
    const shown = useSideChats.getState().current;
    const waiting = [...this.#cards.values()].filter((card) => (card.view.thread ?? null) === shown).length;
    usePresence.getState().setSnapshot({ pendingApprovals: waiting, approvalKind: waiting ? "other" : undefined, lastReplyNeedsApproval: waiting > 0 });
    for (const listener of this.#listeners) listener();
  }
}

const SAID = "Here’s the note for Priya. It goes from your account once you say yes.";

/** A short exchange for the card to sit under, and the pretend chat put in the live one's place. */
function stage(ctx: DevContext, prompt = "Tell Priya I’ll be ten minutes late on Thursday.", said = SAID): PretendChat {
  const words = stream(300, said, 61);
  ctx.seed({
    id: "ask-dev",
    prompt,
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...words.events, ev(words.end + 200, { type: "turn.completed" })],
  });
  const chat = new PretendChat();
  dropHeld();
  useStandInChat.setState({ chat: chat as unknown as ChatStore });
  useStandInContacts.setState({ contacts: DEV_CONTACTS });
  return chat;
}

const one =
  (action: keyof typeof ACTIONS, more: Parameters<PretendChat["open"]>[2] = {}, behaviour: Behaviour = {}) =>
  (ctx: DevContext) => {
    const chat = stage(ctx);
    chat.open("ask-1", ACTIONS[action] as TapeMap, more, behaviour);
    return chat;
  };

/** A message to a contact, from a turn that read what they sent. */
const toContact = (action: keyof typeof ACTIONS, who: string) => (ctx: DevContext) => {
  const chat = stage(ctx, `See what ${who} sent and answer about Thursday.`, `${who} asks when you land. Here’s an answer.`);
  chat.open("ask-1", ACTIONS[action] as TapeMap);
};

/** The card shows, then what became of it lands a moment later, as it would while you watch. */
const settled = (state: ApprovalReceipt["state"], outcome?: ApprovalReceipt["outcome"]) => (ctx: DevContext) => {
  const chat = one("send")(ctx);
  setTimeout(() => {
    chat.settle("ask-1", state);
    if (outcome) setTimeout(() => chat.settle("ask-1", state, outcome), ENDS_IN / ctx.pace);
  }, 1600 / ctx.pace);
};

const SIDE = "dev-side";
/** The sample store's Gmail account, which Always approve and Change settings open the settings of. */
const SAMPLE_MAIL = sampleId("gmail");

/** A send held under a pre-approval: counting down, then `then` once its 20 seconds pass (or stays counting with `then` absent). */
const held = (then?: "sent" | "cancelled") => (ctx: DevContext) => {
  useConnectors.getState().seed("gmail");
  const chat = stage(ctx, "Tell Priya I’ll be ten minutes late on Thursday.");
  const words = lookedUp(approvalWords({ ...ACTIONS.send, connection: SAMPLE_MAIL } as TapeMap, () => "maya@example.com"));
  // a hold of its own each time the state is staged: an ending already kept is never shown again
  const view: HeldView = { heldId: `held-${Date.now()}`, state: "holding", until: Date.now() + 20_000, words, connection: SAMPLE_MAIL };
  const ended = then === undefined ? undefined : { ...view, state: then, ...(then === "sent" ? { outcome: "done" as const } : {}) };
  // told again every few seconds, so a still look finds it however long it takes: counting from 20 again, or ended still on show
  const tell = () => chat.hold(ended ?? { ...view, until: Date.now() + 20_000 });
  setTimeout(() => {
    tell();
    setInterval(tell, 4000);
  }, 1200 / ctx.pace);
};

export const DEV: DevStates = {
  "ask-send": (ctx) => void one("send")(ctx),
  "ask-long": (ctx) => void one("long")(ctx),
  "ask-empty": (ctx) => void one("empty")(ctx),
  "ask-files": (ctx) => void one("files")(ctx),
  "ask-contact": toContact("contact", "Jack"),
  "ask-contact-initials": toContact("contact-initials", "Sam"),
  "ask-test": (ctx) => void one("test")(ctx),
  "ask-event": (ctx) => void one("event")(ctx),
  "ask-share": (ctx) => void one("share")(ctx),
  "ask-delete": (ctx) => void one("delete")(ctx),
  "ask-purchase": (ctx) => void one("purchase")(ctx),
  "ask-purchase-repeat": (ctx) => void one("purchase", { repeat: Date.now() - 20 * 60_000 })(ctx),
  "ask-call": (ctx) => void one("call")(ctx),
  "ask-call-allowed": (ctx) => {
    startSampleCalls("allowed");
    one("call-allowed")(ctx);
  },
  "ask-app": (ctx) => void one("app")(ctx),
  "ask-app-long": (ctx) => void one("app-long")(ctx),
  "ask-app-many": (ctx) => void one("app-many")(ctx),
  "ask-run": (ctx) => void one("send", { runId: "run-1" })(ctx),
  "ask-two": (ctx) => {
    const chat = one("send")(ctx);
    chat.open("ask-2", ACTIONS.event as TapeMap);
  },
  "ask-unreadable": (ctx) => void one("unreadable")(ctx),
  "ask-changed": (ctx) => {
    const chat = one("send")(ctx);
    setTimeout(() => chat.change("ask-1"), 1600 / ctx.pace);
  },
  "ask-past": (ctx) => void one("send", { expires: Date.now() - 60_000 })(ctx),
  "ask-unsigned": (ctx) => void one("send", {}, { unsigned: true })(ctx),
  "ask-refused": (ctx) => void one("send", {}, { yes: "refused" })(ctx),
  "ask-held": (ctx) => {
    const chat = one("send")(ctx);
    // the yes, through the same path the card's button takes, with a window long enough to look at
    setTimeout(() => holdYes(chatPort(chat as unknown as ChatStore), "ask-1", 60_000), 1600 / ctx.pace);
  },
  "ask-approving": (ctx) => {
    const chat = one("send", {}, { yes: "never" })(ctx);
    setTimeout(() => chat.approve("ask-1"), 1600 / ctx.pace);
  },
  "ask-done": settled("approved", "done"),
  "ask-failed": settled("approved", "failed"),
  "ask-interrupted": settled("approved", "interrupted"),
  "ask-declined": settled("declined"),
  "ask-expired": settled("expired"),
  "ask-closed": settled("closed"),
  "ask-elsewhere": (ctx) => {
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
    one("share", { thread: SIDE })(ctx);
  },
  // the same card with its own chat on screen: the dock draws it there and nowhere else
  "ask-in-side": (ctx) => {
    DEV["ask-elsewhere"]?.(ctx);
    useSideChats.getState().open(SIDE);
  },
  "ask-orphan": (ctx) => void one("send", { thread: "a-side-chat-not-in-your-list" })(ctx),
  "ask-always": (ctx) => {
    useConnectors.getState().seed("gmail");
    const chat = stage(ctx);
    chat.open("ask-1", { ...ACTIONS.send, connection: SAMPLE_MAIL } as TapeMap, { always: true });
  },
  "ask-always-delete": (ctx) => {
    useConnectors.getState().seed("gmail");
    const chat = stage(ctx);
    chat.open("ask-1", { ...ACTIONS.delete, connection: SAMPLE_MAIL } as TapeMap, { always: true });
  },
  "held-holding": held(),
  "held-sent": held("sent"),
  "held-cancelled": held("cancelled"),
  "autoplay-ask": (ctx) => {
    const chat = stage(ctx);
    setTimeout(() => chat.open("ask-1", ACTIONS.send as TapeMap), 1800 / ctx.pace);
  },
  "autoplay-ask-long": (ctx) => {
    // at the end of a conversation long enough to scroll: the end stays in view above the card as it arrives
    ctx.seed(scenarios.flight());
    ctx.seed(scenarios.long());
    const chat = stage(ctx);
    setTimeout(() => chat.open("ask-1", ACTIONS.send as TapeMap), 2400 / ctx.pace);
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=ask-send", label: "Approval dock · a message to send" },
  { href: "/chat?state=ask-long", label: "Approval dock · a long message (Show all), two files" },
  { href: "/chat?state=ask-empty", label: "Approval dock · a message with no text" },
  { href: "/chat?state=ask-contact", label: "Approval dock · a message to a contact, with their photo" },
  { href: "/chat?state=ask-contact-initials", label: "Approval dock · a message to a contact, by their initials" },
  { href: "/chat?state=ask-test", label: "Approval dock · a test action (nothing is sent)" },
  { href: "/chat?state=ask-event", label: "Approval dock · an event to add" },
  { href: "/chat?state=ask-share", label: "Approval dock · a file to share" },
  { href: "/chat?state=ask-delete", label: "Approval dock · a delete (hold)" },
  { href: "/chat?state=ask-purchase", label: "Approval dock · a purchase (hold; never the money slide)" },
  { href: "/chat?state=ask-purchase-repeat", label: "Approval dock · a purchase that repeats one made 20 minutes ago (says it is a second payment)" },
  { href: "/chat?state=ask-call", label: "Approval dock · a phone call" },
  { href: "/chat?state=ask-call-allowed", label: "Approval dock · a call to a number you allowed" },
  { href: "/chat?state=ask-app", label: "Approval dock · an app’s action (a GitHub issue)" },
  { href: "/chat?state=ask-app-long", label: "Approval dock · an app’s action with a long text" },
  { href: "/chat?state=ask-app-many", label: "Approval dock · an app’s action with many fields" },
  { href: "/chat?state=ask-run", label: "Approval dock · asked by a background run" },
  { href: "/chat?state=ask-two", label: "Approval dock · two at once, oldest first" },
  { href: "/chat?state=ask-unreadable", label: "Approval dock · this device can’t read it" },
  { href: "/chat?state=ask-changed", label: "Approval dock · the card changed while it waited" },
  { href: "/chat?state=ask-past", label: "Approval dock · its time has passed here" },
  { href: "/chat?state=ask-unsigned", label: "Approval dock · this device can’t sign (after the yes)" },
  { href: "/chat?state=ask-refused", label: "Approval dock · the yes isn’t taken: the card comes back" },
  { href: "/chat?state=ask-held", label: "Approval dock · the yes held, with Undo" },
  { href: "/chat?state=ask-approving", label: "Approval dock · the yes on its way" },
  { href: "/chat?state=ask-done", label: "Approval dock · approved, then done" },
  { href: "/chat?state=ask-failed", label: "Approval dock · approved, but it didn’t work" },
  { href: "/chat?state=ask-interrupted", label: "Approval dock · approved, may not have gone through" },
  { href: "/chat?state=ask-declined", label: "Approval dock · not now" },
  { href: "/chat?state=ask-expired", label: "Approval dock · out of time" },
  { href: "/chat?state=ask-closed", label: "Approval dock · withdrawn" },
  { href: "/chat?state=ask-elsewhere", label: "Approval dock · one waiting in a side chat" },
  { href: "/chat?state=ask-in-side", label: "Approval dock · the side chat's own card, in its side chat" },
  { href: "/chat?state=ask-orphan", label: "Approval dock · one naming a side chat that isn’t listed" },
  { href: "/chat?state=ask-always", label: "Approval dock · Always approve, where a pre-approval could cover it" },
  { href: "/chat?state=ask-always-delete", label: "Approval dock · Always approve under a hold" },
  { href: "/chat?state=held-holding", label: "Pre-approved send · its 20 seconds, with Cancel" },
  { href: "/chat?state=held-sent", label: "Pre-approved send · sent, with Change settings" },
  { href: "/chat?state=held-cancelled", label: "Pre-approved send · cancelled" },
  { href: "/chat?autoplay=ask", label: "Approval dock · autoplay, the card arrives" },
  { href: "/chat?autoplay=ask-long", label: "Approval dock · autoplay, the card arrives at the end of a long conversation" },
];
