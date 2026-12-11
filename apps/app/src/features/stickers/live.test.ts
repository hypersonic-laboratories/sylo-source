import type { StickersFrame } from "@sylo/protocol/client/frames";
import { beforeEach, describe, expect, it } from "vitest";

import type { StickersEvent } from "@/core/chat/store";

import { followStickers } from "./celebrate/follow";
import { EMPTY_QUEUE, type QueuedSticker, showIds } from "./celebrate/queue";
import { finishShowing, keepShowing, showNext, useCelebration } from "./celebrate/store";
import { type Claims, LiveStickers, RETRY_MS, SEEN_PER_OP, type StickersLink } from "./live";

type Sent = { type: "seen"; opId: string; ids: readonly string[]; introduced?: true } | { type: "claim"; opId: string; id: string };

/** A chat as the live book reads it: a connection that opens, says its book, and answers ops when told to. */
class FakeChat implements StickersLink {
  takesStickers = false;
  stickers: StickersFrame | undefined;
  open = false;
  sent: Sent[] = [];
  readonly #subs = new Set<() => void>();
  readonly #heard = new Set<(event: StickersEvent) => void>();
  getSnapshot = () => ({ isOpen: this.open });
  subscribe = (listener: () => void) => {
    this.#subs.add(listener);
    return () => this.#subs.delete(listener);
  };
  onStickers = (listener: (event: StickersEvent) => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };
  markStickersSeen = (opId: string, ids: readonly string[], introduced?: true) => {
    this.sent.push({ type: "seen", opId, ids, ...(introduced ? { introduced } : {}) });
    return true;
  };
  claimSticker = (opId: string, id: string) => {
    this.sent.push({ type: "claim", opId, id });
    return true;
  };
  /** A `welcome` of `minor`. */
  welcome(minor: number) {
    this.open = true;
    this.takesStickers = minor >= 19;
    for (const each of this.#subs) each();
  }
  close() {
    this.open = false;
    this.takesStickers = false;
    for (const each of this.#subs) each();
    const had = this.stickers !== undefined;
    this.stickers = undefined;
    if (had) this.#say({ kind: "stickers" });
  }
  book(frame: Omit<StickersFrame, "type">) {
    this.stickers = { type: "stickers", ...frame };
    this.#say({ kind: "stickers" });
  }
  answer(opId: string, outcome: "done" | "refused" | "offline" | "unsupported", code?: string) {
    this.#say({ kind: "sticker_result", opId, outcome, ...(code === undefined ? {} : { code }) });
  }
  #say(event: StickersEvent) {
    for (const each of this.#heard) each(event);
  }
}

function world() {
  let n = 0;
  const pending = new Set<string>();
  const claimWatchers = new Set<() => void>();
  const claims: Claims = {
    pending: () => [...pending],
    settled: (id) => pending.delete(id),
    watch: (listener) => {
      claimWatchers.add(listener);
      return () => claimWatchers.delete(listener);
    },
  };
  const timers: { run: () => void; ms: number }[] = [];
  const live = new LiveStickers({
    newId: () => `op${++n}`,
    currentSpecies: () => "owl",
    species: ["hedgehog", "fox", "owl"],
    claims,
    setTimer: (run, ms) => {
      const timer = { run, ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => timers.splice(timers.indexOf(timer as never), 1),
  });
  const chat = new FakeChat();
  const claim = (id: string) => {
    pending.add(id);
    for (const each of claimWatchers) each();
  };
  const tick = () => {
    const due = timers.splice(0);
    for (const each of due) each.run();
    return due.map((each) => each.ms);
  };
  // the celebration follows this book as the root host does (one follower, the real store)
  followStickers(live);
  return { live, chat, pending, claim, tick, timers };
}

/** What waits in the celebration's queue now. */
const queued = (): QueuedSticker[] => {
  const { queue } = useCelebration.getState();
  return [...queue.quiet, ...queue.waiting];
};

/** The host: the next card goes on show; its ids. */
function show(): string[] | null {
  if (!showNext()) return null;
  const { showing } = useCelebration.getState();
  return showing ? showIds(showing.show) : null;
}

/** The card on show is kept and goes. */
function keep() {
  keepShowing();
  finishShowing();
}

const seenOps = (chat: FakeChat) => chat.sent.flatMap((each) => (each.type === "seen" ? [each] : []));

beforeEach(() => useCelebration.setState({ queue: EMPTY_QUEUE, introduced: true, onboarding: false, showing: null }));

const AT = 1_760_000_000_000;

describe("the live sticker book", () => {
  it("is not ready until the first stickers frame lands, then reads it", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    expect(live.read().ready).toBe(false);
    chat.book({ earned: [{ id: "hello-named", at: AT, seen: true, species: "fox" }], offered: ["hello-named", "link-gmail"], introduced: true });
    expect(live.read()).toEqual({
      ready: true,
      earned: [{ id: "hello-named", at: AT, seen: true, species: "fox" }],
      offered: ["hello-named", "link-gmail"],
      introduced: true,
    });
  });

  it("tells its listeners when the book changes, and keeps one object between changes", () => {
    const { live, chat } = world();
    let told = 0;
    live.subscribe(() => told++);
    live.link(chat);
    chat.welcome(19);
    chat.book({ earned: [], offered: [], introduced: false });
    expect(told).toBeGreaterThan(0);
    expect(live.read()).toBe(live.read());
  });

  it("draws a sticker without a look, or with a look it doesn't know, in the current look; keeps quiet", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    chat.book({
      earned: [
        { id: "hello-named", at: AT, seen: true },
        { id: "mem-noted", at: AT + 1, seen: true, species: "dragon" },
        { id: "link-gmail", at: AT + 2, seen: true, quiet: true, species: "hedgehog" },
      ],
      offered: [],
      introduced: true,
    });
    expect(live.read().earned.map((each) => [each.id, each.species, each.quiet ?? false])).toEqual([
      ["hello-named", "owl", false],
      ["mem-noted", "owl", false],
      ["link-gmail", "hedgehog", true],
    ]);
  });

  it("keeps an id this catalog doesn't know", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    chat.book({ earned: [{ id: "far-future-thing", at: AT, seen: false, species: "fox" }], offered: ["far-future-thing"], introduced: true });
    expect(live.read().earned.map((each) => each.id)).toEqual(["far-future-thing"]);
    expect(queued().map((each) => each.id)).toEqual(["far-future-thing"]);
  });

  it("hides the book with a Sylo older than it, and lets go of what was read before", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(18);
    expect(live.read().ready).toBe(false);
    chat.welcome(19);
    chat.book({ earned: [], offered: ["hello-named"], introduced: false });
    expect(live.read().ready).toBe(true);
    chat.close();
    expect(live.read().ready).toBe(true); // kept while the connection comes back
    chat.welcome(18);
    expect(live.read().ready).toBe(false);
  });

  it("says kept stickers seen at once, the dot goes before your Sylo answers, and the intro rides on the first op", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    chat.book({ earned: [{ id: "link-gmail", at: AT, seen: false, species: "fox" }], offered: [], introduced: false });
    live.markSeen(["link-gmail"], true);
    expect(chat.sent).toEqual([{ type: "seen", opId: "op1", ids: ["link-gmail"], introduced: true }]);
    expect(live.read().earned[0]?.seen).toBe(true);
    expect(live.read().introduced).toBe(true);
    live.markSeen(["link-gmail"]);
    expect(chat.sent).toHaveLength(1); // never twice
  });

  it("splits a long run into ops of at most 50, and drops ids that aren't sticker ids", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    const ids = Array.from({ length: SEEN_PER_OP + 3 }, (_, i) => `s${i}`);
    live.markSeen([...ids, "Not An Id"]);
    expect(chat.sent.map((each) => (each.type === "seen" ? each.ids.length : 0))).toEqual([SEEN_PER_OP, 3]);
  });

  it("sends a seen made offline once the connection takes it, and again under the same id after offline", () => {
    const { live, chat } = world();
    live.link(chat);
    live.markSeen(["link-gmail"]);
    expect(chat.sent).toEqual([]);
    chat.welcome(19);
    expect(chat.sent).toEqual([{ type: "seen", opId: "op1", ids: ["link-gmail"] }]);
    chat.answer("op1", "offline");
    chat.close();
    chat.welcome(19);
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1", "op1"]);
    chat.answer("op1", "done");
    chat.close();
    chat.welcome(19);
    expect(chat.sent).toHaveLength(2);
  });

  it("waits and sends again after busy or no_keys, longer each time; settles on another refusal or an older Sylo", () => {
    const { live, chat, tick } = world();
    live.link(chat);
    chat.welcome(19);
    live.markSeen(["link-gmail"]);
    chat.answer("op1", "refused", "busy");
    expect(chat.sent).toHaveLength(1);
    expect(tick()).toEqual([RETRY_MS]);
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1", "op1"]);
    chat.answer("op1", "refused", "no_keys");
    expect(tick()).toEqual([RETRY_MS * 2]);
    chat.answer("op1", "refused", "unavailable");
    expect(tick()).toEqual([]);
    live.markSeen(["mem-noted"]);
    chat.answer("op2", "unsupported");
    chat.close();
    chat.welcome(19);
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1", "op1", "op1", "op2"]);
  });

  it("ignores an answer to an op it didn't send", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    expect(() => chat.answer("someone-else", "done")).not.toThrow();
  });

  it("claims a sticker until a sticker_result answers it, resending on every connection that takes it", () => {
    const { live, chat, claim, pending } = world();
    live.link(chat);
    claim("hello-kept-words");
    expect(chat.sent).toEqual([]);
    chat.welcome(18);
    expect(chat.sent).toEqual([]);
    chat.close();
    chat.welcome(19);
    expect(chat.sent).toEqual([{ type: "claim", opId: "op1", id: "hello-kept-words" }]);
    chat.answer("op1", "offline");
    chat.close();
    chat.welcome(19);
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1", "op1"]);
    chat.answer("op1", "unsupported");
    expect(pending.has("hello-kept-words")).toBe(true); // an older Sylo: waits for one that takes it
    chat.close();
    chat.welcome(19);
    chat.answer("op1", "refused", "not_claimable");
    expect(pending.has("hello-kept-words")).toBe(false);
    chat.close();
    chat.welcome(19);
    expect(chat.sent).toHaveLength(3);
  });

  it("settles a claim once the book shows the sticker earned", () => {
    const { live, chat, claim, pending } = world();
    live.link(chat);
    claim("hello-kept-words");
    chat.welcome(19);
    chat.answer("op1", "offline");
    chat.book({ earned: [{ id: "hello-kept-words", at: AT, seen: false }], offered: [], introduced: false });
    expect(pending.has("hello-kept-words")).toBe(false);
  });

  it("lets go of everything when unlinked, and reads nothing from the chat after", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    chat.book({ earned: [{ id: "hello-named", at: AT, seen: true }], offered: [], introduced: true });
    live.unlink(chat);
    expect(live.read().ready).toBe(false);
    chat.book({ earned: [], offered: [], introduced: true });
    expect(live.read().ready).toBe(false);
  });
});

describe("the celebration over the live book (one follower, one way to say seen)", () => {
  it("queues the unseen in the look earned, forgets the seen, and follows introduced", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    useCelebration.setState({ queue: { ...EMPTY_QUEUE, waiting: [{ id: "hello-imported", at: AT }], known: ["hello-imported"] } });
    chat.book({
      earned: [
        { id: "hello-imported", at: AT, seen: true, species: "fox" },
        { id: "link-mac", at: AT + 1, seen: false, species: "fox" },
        { id: "mem-noted", at: AT + 2, seen: false, quiet: true },
      ],
      offered: [],
      introduced: false,
    });
    expect(queued()).toEqual([
      { id: "mem-noted", at: AT + 2, species: "owl", quiet: true },
      { id: "link-mac", at: AT + 1, species: "fox" },
    ]);
    expect(useCelebration.getState().introduced).toBe(false);
  });

  it("says each kept card seen once, the introduction with it, and every sticker shown is said: none twice, none never", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    const earned = ["hello-kept-words", "hello-connected", "link-mac"].map((id, i) => ({ id, at: AT + i, seen: false, species: "fox" }));
    chat.book({ earned, offered: [], introduced: false });
    // the connect and the Mac are one card, the recovery words kept with it
    expect(show()).toEqual(["hello-connected", "link-mac", "hello-kept-words"]);
    keepShowing();
    keepShowing(); // Keep it, then a tap outside before it has gone
    finishShowing();
    // your Sylo's next book doesn't say so yet, and has one more: nothing comes back but the new one, and the dots are gone already
    const more = [...earned, { id: "day-done", at: AT + 4, seen: false, species: "fox" }];
    chat.book({ earned: more, offered: [], introduced: false });
    expect(
      live
        .read()
        .earned.filter((each) => !each.seen)
        .map((each) => each.id),
    ).toEqual(["day-done"]);
    expect(show()).toEqual(["day-done"]);
    keep();
    expect(show()).toBeNull();
    expect(seenOps(chat)).toEqual([
      { type: "seen", opId: "op1", ids: ["hello-connected", "link-mac", "hello-kept-words"], introduced: true },
      { type: "seen", opId: "op2", ids: ["day-done"] },
    ]);
    expect(live.read().earned.every((each) => each.seen)).toBe(true);
  });

  it("a retired sticker unseen in the book stays in it but is never queued, shown or said seen", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    const old = [
      { id: "hello-named", at: AT, seen: false, species: "fox" },
      { id: "beat-three", at: AT + 1, seen: false, species: "fox", quiet: true as const },
    ];
    chat.book({ earned: [...old, { id: "day-routine", at: AT + 2, seen: false, species: "fox" }], offered: [], introduced: true });
    expect(live.read().earned.map((each) => each.id)).toEqual(["hello-named", "beat-three", "day-routine"]);
    expect(queued().map((each) => each.id)).toEqual(["day-routine"]);
    expect(show()).toEqual(["day-routine"]);
    keep();
    expect(seenOps(chat)).toEqual([{ type: "seen", opId: "op1", ids: ["day-routine"] }]);
    expect(
      live
        .read()
        .earned.filter((each) => each.seen)
        .map((each) => each.id),
    ).toEqual(["day-routine"]);
  });

  it("with a Sylo older than the book: nothing shown, nothing queued, no op sent, and a book read before is let go with its queue", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(18);
    expect(live.read().ready).toBe(false);
    expect(queued()).toEqual([]);
    chat.close();
    chat.welcome(19);
    chat.book({ earned: [{ id: "link-mac", at: AT, seen: false, species: "fox" }], offered: [], introduced: true });
    expect(queued().map((each) => each.id)).toEqual(["link-mac"]);
    expect(show()).toEqual(["link-mac"]);
    // the Sylo rolls back mid-card: the book hides, the card on show is never said, nothing waits
    chat.close();
    chat.welcome(18);
    expect(live.read().ready).toBe(false);
    keep();
    expect(queued()).toEqual([]);
    expect(chat.sent).toEqual([]);
  });

  it("a reconnect mid-celebration: the card plays on, the book said again queues nothing twice, and a keep while away goes once back", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    const book = { earned: [{ id: "link-mac", at: AT, seen: false, species: "fox" }], offered: [], introduced: true };
    chat.book(book);
    expect(show()).toEqual(["link-mac"]);
    chat.close();
    expect(live.read().ready).toBe(true);
    keep(); // kept while the connection is away
    expect(chat.sent).toEqual([]);
    chat.welcome(19);
    chat.book(book); // the sync says it again, still unseen there
    expect(seenOps(chat)).toEqual([{ type: "seen", opId: "op1", ids: ["link-mac"] }]);
    expect(show()).toBeNull();
    chat.answer("op1", "done");
    chat.close();
    chat.welcome(19);
    expect(seenOps(chat)).toHaveLength(1);
  });

  it("a sticker earned or celebrated on another device while this one celebrates", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    const a = { id: "link-mac", at: AT, seen: false, species: "fox" };
    const b = { id: "day-done", at: AT + 1, seen: false, species: "fox" };
    chat.book({ earned: [a, b], offered: [], introduced: true });
    expect(show()).toEqual(["link-mac", "day-done"]);
    // the other device kept both first, and earned one more meanwhile
    const c = { id: "day-sent", at: AT + 2, seen: false, species: "fox" };
    chat.book({ earned: [{ ...a, seen: true }, { ...b, seen: true }, c], offered: [], introduced: true });
    keep();
    // the card on show plays to its end (both may play: rare, harmless), but says nothing your Sylo already has
    expect(chat.sent).toEqual([]);
    expect(show()).toEqual(["day-sent"]);
    keep();
    expect(seenOps(chat)).toEqual([{ type: "seen", opId: "op1", ids: ["day-sent"] }]);
  });

  it("signed out mid-card: the next account's book never hears of it, and its own introduction is its own", () => {
    const { live, chat } = world();
    live.link(chat);
    chat.welcome(19);
    chat.book({ earned: [{ id: "link-mac", at: AT, seen: false, species: "fox" }], offered: [], introduced: false });
    expect(show()).toEqual(["link-mac"]);
    live.unlink(chat);
    const next = new FakeChat();
    live.link(next);
    next.welcome(19);
    keep();
    expect(next.sent).toEqual([]);
    expect(chat.sent).toEqual([]);
    next.book({ earned: [{ id: "day-done", at: AT, seen: false, species: "fox" }], offered: [], introduced: false });
    expect(useCelebration.getState().introduced).toBe(false);
    expect(show()).toEqual(["day-done"]);
  });
});
