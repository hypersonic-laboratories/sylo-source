/**
 * What waits on the person, and in which chat: the ONE list every "where does something wait" reader draws from (pure). The sidebar's dots,
 * the Chat tab's badge and the "Needs you" capsule all read it, so a new kind of ask is added here once and none of them can miss it.
 *
 *   asksOf(snapshot, shown)                // [{ kind: "approval", id, thread: "side-1" }, { kind: "question", id, thread: null }]
 *   asksOwnedBy(asks, shown)               // those that belong to `shown` (a side chat's id, null for the main chat): the dock, the header, the presence
 *   asksOutside(asks, shown)               // those in a chat other than `shown`: the dots, the Chat tab's badge, "Needs you" off Chat
 */
import type { ApprovalView, ChatSnapshot, SigninAsk } from "./store.ts";

/**
 * One ask waiting on the person, in the chat it was asked in: an approval card, a question (an open choice card), a routine card waiting for a signature, a
 * confirm card (a command, or a routine change, your Sylo asks about), or a sign-in (one for each task, in the chat the task was started in).
 */
export type OpenAskIn = {
  readonly kind: "approval" | "question" | "routine" | "confirm" | "signin" | "handoff";
  readonly id: string;
  /** A side chat's id; null for the main chat, which an ask with no thread names (client protocol, rule 33). */
  readonly thread: string | null;
};

/**
 * The part of a chat's snapshot the list is drawn from: the approval cards the session holds open, the open choice cards (oldest first), and the
 * cards this device settled. `settledCards` is the store's one fact for "no longer waiting here": the open `cards` already leave it out, and an
 * approval in it (a decision on its way) is not waiting either, until a refusal opens it again.
 */
export type AskFacts = {
  readonly approvals: readonly Pick<ApprovalView, "cardId" | "thread">[];
  readonly cards: readonly { readonly cardId: string; readonly thread?: string }[];
  /** The routine cards waiting for a signature; one that only looks (signed with no tap) and one whose decision is on its way wait for no one. */
  readonly routineCards: readonly {
    readonly card: { readonly cardId: string; readonly thread?: string; readonly look?: boolean };
    readonly answer: { readonly kind: string };
  }[];
  /** The confirm cards your Sylo holds; only an open one waits. */
  readonly confirmCards: readonly { readonly cardId: string; readonly thread?: string; readonly state: string }[];
  /** The sign-in requests waiting on the person, one for each task, oldest first (`ChatSnapshot.signinAsks`); absent in a snapshot that has none. */
  readonly signinAsks?: readonly SigninAsk[];
  /** The browser tasks waiting on a hand-over, each in the chat that owns the task (core/browser/tasks.ts `taskThread`); absent where there are none. */
  readonly handoffs?: readonly { readonly runId: string; readonly thread: string | null }[];
  readonly settledCards: ReadonlySet<string>;
};

/** The part of a chat's snapshot that says which side chats exist: what `reachOf` is drawn from. */
export type ReachFacts = Pick<ChatSnapshot, "items" | "threads" | "threadChanges" | "erasing" | "erased">;

/**
 * What a reader knows of the chats: `shown` is the chat on screen (a side chat's id, null for the main chat) and `canOpen` says whether a side chat
 * can be opened (`reachOf`).
 */
export type Reach = { readonly shown: string | null; readonly canOpen: (thread: string) => boolean };

/** What `openThreadsOf` last read for an item list, so a reader that spreads the snapshot into a new object still hits it. */
const openMemo = new WeakMap<object, { readonly from: Omit<ReachFacts, "items">; readonly open: ReadonlySet<string> }>();
/** The last set handed out, so a snapshot that changes nothing about the chats gives every reader the same set. */
let lastOpen: ReadonlySet<string> = new Set();

/**
 * The side chats that can be opened, decided from the conversation itself: the ones it holds a message or a run of, and the ones your Sylo or this
 * device keeps a name, pin or archive for, less those being erased or already erased (client protocol, rules 61 to 65). A snapshot is one moment of
 * the conversation, so every reader of it agrees, whatever list a screen fills and whenever it does. Read once per snapshot (kept by its item list), and
 * the same set while the chats are the same.
 */
export function openThreadsOf(facts: ReachFacts): ReadonlySet<string> {
  const known = openMemo.get(facts.items);
  if (
    known !== undefined &&
    known.from.threads === facts.threads &&
    known.from.threadChanges === facts.threadChanges &&
    known.from.erasing === facts.erasing &&
    known.from.erased === facts.erased
  ) {
    return known.open;
  }
  const found = new Set<string>();
  for (const it of facts.items) {
    if (it.kind !== "gap" && it.thread !== undefined) {
      found.add(it.thread);
    }
  }
  for (const id of facts.threads.keys()) {
    found.add(id);
  }
  for (const id of facts.threadChanges.keys()) {
    found.add(id);
  }
  for (const id of facts.erasing) {
    found.delete(id);
  }
  for (const id of facts.erased) {
    found.delete(id);
  }
  const same = found.size === lastOpen.size && [...found].every((id) => lastOpen.has(id));
  if (!same) {
    lastOpen = found;
  }
  openMemo.set(facts.items, {
    from: { threads: facts.threads, threadChanges: facts.threadChanges, erasing: facts.erasing, erased: facts.erased },
    open: lastOpen,
  });
  return lastOpen;
}

/** The chats as `shown` (the chat on screen) sees them, drawn from the snapshot: the one `Reach` every reader of what waits where is given. */
export function reachOf(facts: ReachFacts, shown: string | null): Reach {
  const open = openThreadsOf(facts);
  return { shown, canOpen: (thread) => open.has(thread) };
}

/**
 * The chat an ask shows in (null: the main chat): the one it names, or, for a side chat that can't be opened (`reachOf`), the chat on screen,
 * since an ask is never left where nobody can reach it. Decided here once: the dock, the rows, the sidebar's dots, the Chat tab's badge and
 * "Needs you" all place an ask by this.
 */
export function homeOf(thread: string | null | undefined, reach: Reach): string | null {
  const named = thread ?? null;
  return named === null || reach.canOpen(named) ? named : reach.shown;
}

/**
 * Every ask waiting on the person, in any chat: approvals first, then questions, routines, confirms, sign-ins and hand-overs, each group oldest first, each in the chat it shows in (`homeOf`).
 * What this device settled is not waiting: the open `cards` leave it out, and an approval whose decision is on its way is dropped here, both by
 * the store's `settledCards`.
 */
export function openAsksByChat(
  { approvals, cards, routineCards, confirmCards, signinAsks = [], handoffs = [], settledCards }: AskFacts,
  reach: Reach,
): readonly OpenAskIn[] {
  return [
    ...approvals
      .filter((approval) => !settledCards.has(approval.cardId))
      .map((approval): OpenAskIn => ({ kind: "approval", id: approval.cardId, thread: homeOf(approval.thread, reach) })),
    ...cards
      .filter((card) => !settledCards.has(card.cardId))
      .map((card): OpenAskIn => ({ kind: "question", id: card.cardId, thread: homeOf(card.thread, reach) })),
    ...routineCards
      .filter(({ card, answer }) => card.look !== true && answer.kind !== "sending")
      .map(({ card }): OpenAskIn => ({ kind: "routine", id: card.cardId, thread: homeOf(card.thread, reach) })),
    ...confirmCards
      .filter((card) => card.state === "open")
      .map((card): OpenAskIn => ({ kind: "confirm", id: card.cardId, thread: homeOf(card.thread, reach) })),
    ...signinAsks.map((ask): OpenAskIn => ({ kind: "signin", id: ask.requestId, thread: homeOf(ask.thread, reach) })),
    ...handoffs.map((ask): OpenAskIn => ({ kind: "handoff", id: ask.runId, thread: homeOf(ask.thread, reach) })),
  ];
}

/** The asks waiting, from one snapshot, placed by what that same snapshot says of the chats: what every reader calls. */
export function asksOf(facts: AskFacts & ReachFacts, shown: string | null): readonly OpenAskIn[] {
  return openAsksByChat(facts, reachOf(facts, shown));
}

/**
 * The asks that belong to the chat on screen: the one rule for "which chat owns this ask". What the dock above the composer shows, the header's "Needs you"
 * and the presence's hand up all read this and nothing wider; every other chat's asks are marked in the list of chats and counted on the Chat tab, and
 * shown nowhere else.
 */
export function asksOwnedBy(asks: readonly OpenAskIn[], shown: string | null): readonly OpenAskIn[] {
  return asks.filter((ask) => ask.thread === shown);
}

/** The cards (or receipts) of a dock that belong to the chat on screen: each is placed by the chat it names (`homeOf`), as every other reader places it. */
export function ownedHere<T extends { readonly thread?: string | undefined }>(cards: readonly T[], reach: Reach): T[] {
  return cards.filter((card) => homeOf(card.thread, reach) === reach.shown);
}

/** The asks waiting in a chat other than the one on screen. */
export function asksOutside(asks: readonly OpenAskIn[], shown: string | null): readonly OpenAskIn[] {
  return asks.filter((ask) => ask.thread !== shown);
}

/** Where asks wait away from the chat on screen: the first of them, and how many there are. */
export type AsksElsewhere = { readonly thread: string | null; readonly count: number };

/** The asks in a chat other than the one on screen, as the chat that "Needs you" points to and how many wait; null when none do. */
export function elsewhereOf(asks: readonly OpenAskIn[], shown: string | null): AsksElsewhere | null {
  const away = asksOutside(asks, shown);
  const [first] = away;
  return first === undefined ? null : { thread: first.thread, count: away.length };
}
