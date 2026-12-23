// The signed-in build's reminders (./live-reminders.ts): the list as the connection says it, a cancel shown at once and settled by the next list,
// nothing from a Sylo older than reminders, and the last list kept while the connection comes back.
import type { ListedReminder, RemindersFrame } from "@sylo/protocol/client/reminders";
import { describe, expect, it } from "vitest";

import type { RemindersEvent } from "@/core/chat/store";

import { CANCEL_GRACE_MS, LiveReminders, type RemindersLink } from "./live-reminders";

const A = "m-aaaaaaaaaa";
const B = "m-bbbbbbbbbb";
const at = (id: string, n: number): ListedReminder => ({ id, at: n, zone: "UTC", text: id });
const frame = (...reminders: ListedReminder[]): RemindersFrame => ({ type: "reminders", reminders });

class FakeChat implements RemindersLink {
  takesReminders = false;
  reminders: RemindersFrame | undefined;
  open = false;
  sent: string[] = [];
  readonly #subs = new Set<() => void>();
  readonly #heard = new Set<(event: RemindersEvent) => void>();
  getSnapshot = () => ({ isOpen: this.open });
  subscribe = (listener: () => void) => {
    this.#subs.add(listener);
    return () => this.#subs.delete(listener);
  };
  onReminders = (listener: (event: RemindersEvent) => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };
  cancelReminder = (id: string) => {
    this.sent.push(id);
    return true;
  };
  welcome(minor: number) {
    this.open = true;
    this.takesReminders = minor >= 89;
    for (const each of this.#subs) each();
  }
  close() {
    this.open = false;
    this.takesReminders = false;
    this.reminders = undefined;
    for (const each of this.#subs) each();
    for (const each of this.#heard) each({ kind: "reminders" });
  }
  say(next: RemindersFrame) {
    this.reminders = next;
    for (const each of this.#heard) each({ kind: "reminders" });
  }
}

function setup() {
  const timers: { run: () => void; ms: number }[] = [];
  const live = new LiveReminders({
    setTimer: (run, ms) => {
      const timer = { run, ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      const i = timers.indexOf(timer as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const chat = new FakeChat();
  live.link(chat);
  return { live, chat, timers };
}

describe("the reminders a connection says", () => {
  it("shows nothing until a list comes, then the list as said", () => {
    const { live, chat } = setup();
    chat.welcome(89);
    expect(live.read()).toBeNull();
    chat.say(frame(at(A, 1), at(B, 2)));
    expect(live.read()?.map((each) => each.id)).toEqual([A, B]);
    chat.say(frame(at(B, 2)));
    expect(live.read()?.map((each) => each.id)).toEqual([B]);
  });

  it("holds the record a reminder made from a contact's card stands for", () => {
    const { live, chat } = setup();
    const made = { ...at(A, 1), text: "A contact's request", request: "A".repeat(22) };
    chat.welcome(89);
    chat.say(frame(made));
    expect(live.read()).toEqual([made]);
  });

  it("shows an empty list as none, which is not the same as not read", () => {
    const { live, chat } = setup();
    chat.welcome(89);
    chat.say(frame());
    expect(live.read()).toEqual([]);
  });

  it("keeps the last list while the connection is down, and drops it for a Sylo older than reminders", () => {
    const { live, chat } = setup();
    chat.welcome(89);
    chat.say(frame(at(A, 1)));
    chat.close();
    expect(live.read()?.map((each) => each.id)).toEqual([A]);
    expect(live.canCancel()).toBe(false);
    chat.welcome(88);
    expect(live.read()).toBeNull();
  });

  it("tells its listeners when the list changes and when a cancel becomes possible or not", () => {
    const { live, chat } = setup();
    let heard = 0;
    live.subscribe(() => heard++);
    chat.welcome(89);
    expect(live.canCancel()).toBe(true);
    expect(heard).toBe(1);
    chat.say(frame(at(A, 1)));
    expect(heard).toBe(2);
    chat.close();
    expect(heard).toBeGreaterThan(2);
  });

  it("forgets everything when unlinked", () => {
    const { live, chat } = setup();
    chat.welcome(89);
    chat.say(frame(at(A, 1)));
    live.unlink(chat);
    expect(live.read()).toBeNull();
    expect(live.canCancel()).toBe(false);
  });
});

describe("a cancel", () => {
  it("is sent once, hides the reminder at once, and the next list settles it for good", () => {
    const { live, chat } = setup();
    chat.welcome(89);
    chat.say(frame(at(A, 1), at(B, 2)));
    expect(live.cancel(A)).toBe(true);
    expect(chat.sent).toEqual([A]);
    expect(live.gone().has(A)).toBe(true);
    chat.say(frame(at(B, 2)));
    expect(live.gone().has(A)).toBe(false);
    expect(live.read()?.map((each) => each.id)).toEqual([B]);
  });

  it("stays hidden through a list that was already on its way, and is back after the wait if the list still names it", () => {
    const { live, chat, timers } = setup();
    chat.welcome(89);
    chat.say(frame(at(A, 1)));
    live.cancel(A);
    chat.say(frame(at(A, 1)));
    expect(live.gone().has(A)).toBe(true);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.ms).toBe(CANCEL_GRACE_MS);
    timers[0]?.run();
    expect(live.gone().has(A)).toBe(false);
  });

  it("is not sent where the connection does not take it, for a reminder that is not listed, or after it is unlinked", () => {
    const { live, chat } = setup();
    chat.welcome(88);
    chat.reminders = frame(at(A, 1));
    expect(live.cancel(A)).toBe(false);
    chat.welcome(89);
    chat.say(frame(at(A, 1)));
    expect(live.cancel(B)).toBe(false);
    live.unlink(chat);
    expect(live.cancel(A)).toBe(false);
    expect(chat.sent).toEqual([]);
  });
});
