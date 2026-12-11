// When this device asks your Sylo for its greeting (client protocol, rules 213 to 221): once onboarding is over where the greeting is due,
// once a connection, never an older Sylo, and no more once your Sylo says none will come of asking.
import { describe, expect, it, vi } from "vitest";

vi.mock("@/core/platform/random", () => ({ newId: () => "unused" }));
vi.mock("@/session/session", () => ({ useSession: { subscribe: () => () => undefined } }));
vi.mock("@/state/onboarding", () => ({
  greetingDue: () => false,
  greetingSettled: () => undefined,
  onboardingOver: () => false,
  useOnboarding: { getState: () => ({}) },
}));

import type { GreetingEvent } from "../../core/chat/store.ts";
import { type GreetingChat, type GreetingDevice, linkGreeting, settles } from "./greeting.ts";

class FakeChat implements GreetingChat {
  takesGreeting = false;
  readonly asked: string[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #heard = new Set<(event: GreetingEvent) => void>();

  greet(opId: string): void {
    this.asked.push(opId);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onGreeting(listener: (event: GreetingEvent) => void): () => void {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  }

  /** The connection opens or closes: a new snapshot. */
  connected(takes: boolean): void {
    this.takesGreeting = takes;
    for (const listener of this.#listeners) listener();
  }

  answer(event: GreetingEvent): void {
    for (const listener of this.#heard) listener(event);
  }

  get listening(): number {
    return this.#listeners.size + this.#heard.size;
  }
}

function device(state: { due: boolean; over: boolean }) {
  const watchers = new Set<() => void>();
  let ids = 0;
  const here: GreetingDevice & { changed(): void } = {
    due: () => state.due,
    over: () => state.over,
    settled: () => {
      state.due = false;
      here.changed();
    },
    watch: (listener) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    newId: () => `greet-${++ids}`,
    changed: () => {
      for (const watcher of watchers) watcher();
    },
  };
  return here;
}

describe("asking for the greeting", () => {
  it("asks once onboarding is over where it is due, once a connection, and again on the next connection while it is still due", () => {
    const chat = new FakeChat();
    const state = { due: true, over: false };
    const here = device(state);
    linkGreeting(chat, here);
    chat.connected(true);
    // still on the guide: nothing
    expect(chat.asked).toEqual([]);
    state.over = true;
    here.changed();
    expect(chat.asked).toEqual(["greet-1"]);
    // more snapshots on the same connection ask nothing more
    chat.connected(true);
    here.changed();
    expect(chat.asked).toEqual(["greet-1"]);
    chat.answer({ kind: "greeting", opId: "greet-1", outcome: "started" });
    // a reconnect while it is still due asks again: your Sylo answers under_way or not_new, never a second greeting
    chat.connected(false);
    chat.connected(true);
    expect(chat.asked).toEqual(["greet-1", "greet-2"]);
  });

  it("never asks a Sylo that doesn't take it, nor where it isn't due: an existing tester, a second device", () => {
    const older = new FakeChat();
    linkGreeting(older, device({ due: true, over: true }));
    older.connected(false);
    expect(older.asked).toEqual([]);
    const tester = new FakeChat();
    linkGreeting(tester, device({ due: false, over: true }));
    tester.connected(true);
    expect(tester.asked).toEqual([]);
  });

  it("stops asking once your Sylo says none will come of it, and keeps asking after anything else", () => {
    const chat = new FakeChat();
    const state = { due: true, over: true };
    linkGreeting(chat, device(state));
    chat.connected(true);
    for (const outcome of ["offline", "unsupported"] as const) {
      chat.answer({ kind: "greeting", opId: "greet-1", outcome });
    }
    chat.answer({ kind: "greeting", opId: "greet-1", outcome: "refused", code: "under_way" });
    chat.answer({ kind: "greeting", opId: "greet-1", outcome: "refused", code: "unavailable" });
    chat.answer({ kind: "greeting", opId: "greet-1", outcome: "refused", code: "some_later_code" });
    expect(state.due).toBe(true);
    chat.answer({ kind: "greeting", opId: "greet-1", outcome: "refused", code: "greeted" });
    expect(state.due).toBe(false);
    chat.connected(false);
    chat.connected(true);
    expect(chat.asked).toEqual(["greet-1"]);
  });

  it("asks again on the next connection after an ask that went unanswered or was refused for now, and stops once your Sylo says not_new", () => {
    const chat = new FakeChat();
    const state = { due: true, over: true };
    linkGreeting(chat, device(state));
    chat.connected(true);
    // the socket drops before any answer comes: the session tells the ask offline
    chat.answer({ kind: "greeting", opId: "greet-1", outcome: "offline" });
    chat.connected(false);
    chat.connected(true);
    expect(chat.asked).toEqual(["greet-1", "greet-2"]);
    // refused for now (a lost storage not read back yet, no model): asked again on the next connection, not on this one
    chat.answer({ kind: "greeting", opId: "greet-2", outcome: "refused", code: "unavailable" });
    chat.connected(true);
    expect(chat.asked).toEqual(["greet-1", "greet-2"]);
    chat.connected(false);
    chat.connected(true);
    expect(chat.asked).toEqual(["greet-1", "greet-2", "greet-3"]);
    // the conversation holds the opening chat or a message of the person's: not_new, and never asked again here
    chat.answer({ kind: "greeting", opId: "greet-3", outcome: "refused", code: "not_new" });
    chat.connected(false);
    chat.connected(true);
    expect(chat.asked).toEqual(["greet-1", "greet-2", "greet-3"]);
    expect(state.due).toBe(false);
  });

  it("settles on not_new and greeted alone", () => {
    expect(settles({ kind: "greeting", opId: "g", outcome: "refused", code: "not_new" })).toBe(true);
    expect(settles({ kind: "greeting", opId: "g", outcome: "refused", code: "greeted" })).toBe(true);
    expect(settles({ kind: "greeting", opId: "g", outcome: "started" })).toBe(false);
    expect(settles({ kind: "greeting", opId: "g", outcome: "refused", code: "under_way" })).toBe(false);
  });

  it("lets go of everything it listens to when unlinked", () => {
    const chat = new FakeChat();
    const unlink = linkGreeting(chat, device({ due: true, over: true }));
    expect(chat.listening).toBe(2);
    unlink();
    expect(chat.listening).toBe(0);
    chat.connected(true);
    expect(chat.asked).toEqual([]);
  });
});
