import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSnapshot } from "../../core/chat/store";
import type { ThreadItem } from "../../core/chat/thread";
import type { DesktopNotice } from "../../core/desktop/hands-commands";
import type { SigninCard } from "../../core/vault/signin-core";
import { linkDesktopNotices, SIGNIN_QUIET_MS } from "./desktop-link";
import { BURST_MS } from "./desktop-notices";

/** A chat store that the test moves along, with what the link reads of it. */
function chat() {
  const listeners = new Set<() => void>();
  let snapshot = { items: [] as ThreadItem[], approvals: [], runs: [], isSynced: true, profile: { name: "Hedgie" } } as unknown as ChatSnapshot;
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    /** A task the chat knows, in the side chat `thread` (the main chat without one). */
    run(runId: string, thread?: string) {
      snapshot = { ...snapshot, runs: [...snapshot.runs, { runId, ...(thread === undefined ? {} : { thread }) }] } as unknown as ChatSnapshot;
    },
    say(seq: number, text: string) {
      snapshot = { ...snapshot, items: [...snapshot.items, { kind: "sylo", key: `s${seq}`, text, isStreaming: false, seq }] };
      for (const listener of listeners) listener();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the desktop window's notifications", () => {
  it("ask once a burst is over, while the person isn't looking", () => {
    const store = chat();
    const shown: DesktopNotice[] = [];
    const stop = linkDesktopNotices(store, { show: (notice) => shown.push(notice), looking: () => false });
    store.say(1, "Found three tables");
    store.say(2, "Nopi has one at 8");
    vi.advanceTimersByTime(BURST_MS - 1);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual([{ kind: "message", title: "Hedgie", body: "Nopi has one at 8", chat: "main" }]);
    stop();
    store.say(3, "Booked");
    vi.advanceTimersByTime(BURST_MS);
    expect(shown).toHaveLength(1);
  });

  it("tell the code step of the same card no more, and still drop a card answered before its burst is over", () => {
    const cards = signins([login("r1", "open", "etsy.com", "run-1", "card-1")]);
    const shown: DesktopNotice[] = [];
    linkDesktopNotices(chat(), { show: (notice) => shown.push(notice), looking: () => false, signins: cards });
    vi.advanceTimersByTime(SIGNIN_QUIET_MS + BURST_MS);
    expect(shown).toHaveLength(1);
    // the password step was answered and the code step replaced it in place: a new request, the same card
    cards.set([login("r2", "open", "etsy.com", "run-1", "card-1")]);
    vi.advanceTimersByTime(SIGNIN_QUIET_MS + BURST_MS);
    expect(shown, "one push per need").toHaveLength(1);
    // told, then its card ends before the burst does: a newer request of it does not keep it
    const other = signins([]);
    const quiet: DesktopNotice[] = [];
    linkDesktopNotices(chat(), { show: (notice) => quiet.push(notice), looking: () => false, signins: other });
    other.set([login("r5", "open", "trello.com", "run-5", "card-5")]);
    other.set([login("r6", "filled", "trello.com", "run-5", "card-5")]);
    vi.advanceTimersByTime(SIGNIN_QUIET_MS + BURST_MS);
    expect(quiet).toEqual([]);
  });

  it("show nothing while the person looks at the window", () => {
    const store = chat();
    const shown: DesktopNotice[] = [];
    let looking = true;
    linkDesktopNotices(store, { show: (notice) => shown.push(notice), looking: () => looking });
    store.say(1, "Hi");
    vi.advanceTimersByTime(BURST_MS);
    expect(shown).toEqual([]);
    looking = false;
    vi.advanceTimersByTime(BURST_MS);
    expect(shown, "what came while they looked isn't told later").toEqual([]);
    store.say(2, "Still there?");
    vi.advanceTimersByTime(BURST_MS);
    expect(shown.map((notice) => notice.body)).toEqual(["Still there?"]);
  });
});

/** A core's sign-in cards, moved by the test. */
function signins(first: SigninCard[]) {
  const listeners = new Set<() => void>();
  let cards = first;
  return {
    getSnapshot: () => cards,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: SigninCard[]) {
      cards = next;
      for (const listener of listeners) listener();
    },
  };
}
const login = (requestId: string, phase: SigninCard["phase"], site = "etsy.com", runId = "run-1", cardId = requestId) =>
  ({ requestId, cardId, runId, phase, site }) as SigninCard;

describe("the desktop window's notifications of a sign-in", () => {
  it("tell one already open at the first look, once, though the sync brought it", () => {
    const store = chat();
    const cards = signins([login("r1", "open")]);
    const shown: DesktopNotice[] = [];
    linkDesktopNotices(store, { show: (notice) => shown.push(notice), looking: () => false, signins: cards });
    vi.advanceTimersByTime(SIGNIN_QUIET_MS + BURST_MS);
    expect(shown).toEqual([{ kind: "card", title: "Hedgie", body: "Sign in to etsy.com?", chat: "main" }]);
    cards.set([login("r1", "open"), login("r1b", "sent")]);
    vi.advanceTimersByTime(SIGNIN_QUIET_MS + BURST_MS);
    expect(shown, "the same request, and one answered by itself, add nothing").toHaveLength(1);
  });

  it("open the chat the card's task runs in, from the chat's own record of its runs, and the main chat for a run it does not know", () => {
    const store = chat();
    store.run("run-side", "side-1");
    const shown: DesktopNotice[] = [];
    linkDesktopNotices(store, { show: (notice) => shown.push(notice), looking: () => false, signins: signins([login("r1", "open", "etsy.com", "run-side")]) });
    vi.advanceTimersByTime(SIGNIN_QUIET_MS + BURST_MS);
    expect(shown).toEqual([{ kind: "card", title: "Hedgie", body: "Sign in to etsy.com?", chat: "side-1" }]);
    const other: DesktopNotice[] = [];
    linkDesktopNotices(chat(), { show: (notice) => other.push(notice), looking: () => false, signins: signins([login("r2", "open", "etsy.com", "run-gone")]) });
    vi.advanceTimersByTime(SIGNIN_QUIET_MS + BURST_MS);
    expect(other.map((notice) => notice.chat)).toEqual(["main"]);
  });

  it("tell nothing for one answered by itself, or answered before the burst is over", () => {
    const store = chat();
    const cards = signins([]);
    const shown: DesktopNotice[] = [];
    linkDesktopNotices(store, { show: (notice) => shown.push(notice), looking: () => false, signins: cards });
    cards.set([login("r1", "sent")]);
    cards.set([login("r2", "open")]);
    cards.set([login("r2", "filled")]);
    vi.advanceTimersByTime(BURST_MS);
    expect(shown).toEqual([]);
  });

  it("show nothing while the person looks at the window", () => {
    const shown: DesktopNotice[] = [];
    linkDesktopNotices(chat(), { show: (notice) => shown.push(notice), looking: () => true, signins: signins([login("r1", "open")]) });
    vi.advanceTimersByTime(BURST_MS);
    expect(shown).toEqual([]);
  });
});

describe("the desktop window's notifications of a sign-in this device may answer by itself", () => {
  it("tell nothing within the quiet window, then one still open after it", () => {
    const cards = signins([login("r1", "open"), login("r2", "open", "trello.com")]);
    const shown: DesktopNotice[] = [];
    linkDesktopNotices(chat(), { show: (notice) => shown.push(notice), looking: () => false, signins: cards });
    vi.advanceTimersByTime(SIGNIN_QUIET_MS - 1);
    cards.set([login("r1", "sent"), login("r2", "open", "trello.com")]);
    vi.advanceTimersByTime(1 + BURST_MS);
    expect(
      shown.map((notice) => notice.body),
      "r1 was answered by itself; r2 still waits on the person",
    ).toEqual(["Sign in to trello.com?"]);
  });
});
