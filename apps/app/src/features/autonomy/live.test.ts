// The live autonomy level's holder (./live), on a pretend chat that holds the level as your Sylo's session does (./pretend), and the
// words every screen draws from it (./words). What a person would read is taken from the holder's state; nothing draws.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { LiveAutonomy, READ_GRACE_MS, SLOW_MS } from "./live";
import { PretendAutonomyChat, type PretendAutonomyOptions } from "./pretend";
import type { AutonomyShown } from "./source";
import { autonomySays, autonomyView } from "./words";

const AT = Date.UTC(2026, 9, 14, 9, 41, 0);

function linked(options: PretendAutonomyOptions = { level: "proactive" }, sayAgain?: () => boolean) {
  const chat = new PretendAutonomyChat(options);
  let ops = 0;
  const live = new LiveAutonomy({ newId: () => `op-${++ops}`, ...(sayAgain === undefined ? {} : { sayAgain }) });
  live.link(chat);
  const shown = (): AutonomyShown => {
    const drawn = live.getState().shown;
    if (drawn === undefined) throw new Error("no level is shown");
    return drawn;
  };
  return { chat, live, state: () => live.getState(), shown, view: () => autonomyView(live.getState(), "Maple") };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reading the level", () => {
  test("a level never set shows Proactive, with no time: what your Sylo does until anyone chooses", () => {
    const t = linked({ level: "proactive" });
    expect(t.state()).toEqual({ status: "ready", shown: { level: "proactive" } });
    expect(t.view()).toMatchObject({ level: "proactive", empty: false, disabled: false, note: undefined, problem: false });
  });

  test("Transcendence chosen under the older wording says what it means now, once, and choosing it again turns that on", () => {
    const t = linked({ level: "transcendence", at: AT, actsFirst: false });
    expect(t.state().shown).toEqual({ level: "transcendence", at: AT, actsFirst: false });
    expect(t.view().note).toBe(
      "Transcendence now means Maple acts first and tells you after. Only payments and Vault changes ask. Choose it again to turn that on; until then Maple asks first.",
    );
    expect(t.view().problem).toBe(false);
    // the same level pressed again is sent, not answered as already so
    t.live.does.choose(t.shown(), "transcendence");
    expect(t.chat.asked).toEqual([{ opId: "op-1", level: "transcendence", version: 1, store: "pretend-store" }]);
    expect(t.state().shown).toEqual({ level: "transcendence", at: expect.any(Number), actsFirst: true });
    expect(t.view().note).toBeUndefined();
  });

  test("Transcendence chosen with the new wording, or from a Sylo that doesn't say, shows no line", () => {
    expect(linked({ level: "transcendence", at: AT, actsFirst: true }).view().note).toBeUndefined();
    expect(linked({ level: "transcendence", at: AT }).view().note).toBeUndefined();
    expect(linked({ level: "proactive", at: AT, actsFirst: false }).view().note).toBeUndefined();
  });

  test("a level set shows with when", () => {
    const t = linked({ level: "conservative", at: AT - 60_000 });
    expect(t.state()).toEqual({ status: "ready", shown: { level: "conservative", at: AT - 60_000 } });
  });

  test("nothing is shown until a level comes, then words, never a level that isn't there", async () => {
    const t = linked({ state: "waiting" });
    expect(t.state()).toEqual({ status: "loading" });
    expect(t.view()).toMatchObject({ level: undefined, empty: true, disabled: true, note: undefined });
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + 100);
    expect(t.state().status).toBe("silent");
    expect(t.view()).toMatchObject({ empty: true, disabled: true, problem: true, note: "Maple hasn’t sent it yet. Try again later." });
    t.chat.arrive({ level: "conservative", at: AT });
    expect(t.state()).toMatchObject({ status: "ready", shown: { level: "conservative" } });
  });

  test("an older Sylo has no level: older, nothing shown, the control off", () => {
    const t = linked({ state: "unsupported" });
    expect(t.state()).toEqual({ status: "older" });
    expect(t.view()).toMatchObject({ empty: true, disabled: true, note: "Maple needs an update before you can change this." });
  });

  test("a level your Sylo can't read sits at Conservative, as it acts, and says so; choosing one sets it again", () => {
    const t = linked({ state: "unavailable", version: 4 });
    expect(t.state()).toEqual({ status: "unavailable", shown: {} });
    expect(t.view()).toMatchObject({ level: "conservative", disabled: false, problem: true });
    expect(t.view().note).toBe("Maple can’t read it, so it asks first for now. Choose one to set it again.");
    t.live.does.choose(t.shown(), "proactive");
    expect(t.chat.asked).toEqual([{ opId: "op-1", level: "proactive", version: 4, store: "pretend-store" }]);
    expect(t.state()).toMatchObject({ status: "ready", shown: { level: "proactive" }, said: { kind: "done", level: "proactive" } });
  });

  test("a browser logged in through a phone shows the level and says where to change it, instead of failing when it is pressed", () => {
    const t = linked({ level: "conservative", at: AT, companion: true });
    expect(t.state()).toEqual({ status: "browser", shown: { level: "conservative", at: AT } });
    expect(t.view()).toMatchObject({
      level: "conservative",
      empty: false,
      disabled: true,
      problem: false,
      note: "Change this on your phone. A browser can show it, not change it.",
    });
    // pressed anyway (a stale press, a keyboard): nothing is sent, and nothing says it was refused
    t.live.does.choose(t.shown(), "proactive");
    expect(t.chat.asked).toEqual([]);
    expect(t.state().failed).toBeUndefined();
    // a level your Sylo can't read is no different there: this browser could not set it again either
    const unread = linked({ state: "unavailable", version: 2, companion: true });
    expect(unread.state().status).toBe("browser");
    expect(unread.view().note).toBe("Change this on your phone. A browser can show it, not change it.");
  });

  test("a change your Sylo refuses a browser says where to make it, not that it didn't take it", () => {
    // a chat that does not know it is a browser's: the refusal's own code is read
    const t = linked({ level: "proactive", at: AT, companion: "unaware" });
    expect(t.state().status).toBe("ready");
    t.live.does.choose(t.shown(), "conservative");
    expect(t.state().failed).toEqual({ level: "conservative", why: "device" });
    expect(t.view().note).toBe("Change this on your phone. A browser can show it, not change it.");
  });

  test("another device's change is said once, with the level it is now", () => {
    const t = linked({ level: "proactive", at: AT });
    t.chat.setElsewhere("conservative");
    const said = t.state().said;
    expect(said).toMatchObject({ kind: "moved" });
    expect(said && autonomySays(said, t.state().shown?.level)).toBe("Changed on another device: Conservative.");
  });
});

describe("who is told", () => {
  // a connection that comes back says the level again, several times; each telling drew every reader of the Vault step and of the run book again
  test("a level heard again as it was tells nobody, and one that moved tells once", () => {
    const t = linked({ level: "proactive", at: AT });
    let told = 0;
    const before = t.state();
    t.live.subscribe(() => {
      told += 1;
    });
    for (let again = 0; again < 5; again += 1) t.chat.arrive({ level: "proactive", at: AT });
    expect(told).toBe(0);
    expect(t.state()).toBe(before);
    t.chat.setElsewhere("conservative");
    expect(told).toBe(1);
    expect(t.state().shown?.level).toBe("conservative");
  });
});

describe("changing the level", () => {
  test("sends the change from the version and marker drawn, shows it on its way, then the level as your Sylo answered", () => {
    const t = linked({ level: "proactive", version: 3, at: AT });
    t.chat.answerIn = undefined;
    t.live.does.choose(t.shown(), "conservative");
    expect(t.chat.asked).toEqual([{ opId: "op-1", level: "conservative", version: 3, store: "pretend-store" }]);
    // still what your Sylo holds: the thumb sits on what is on its way, and nothing else is taken
    expect(t.state()).toMatchObject({ shown: { level: "proactive" }, doing: { level: "conservative" } });
    expect(t.view()).toMatchObject({ level: "conservative", busy: true, disabled: true });
    t.live.does.choose(t.shown(), "transcendence");
    expect(t.chat.asked).toHaveLength(1);
    t.chat.answer("op-1");
    expect(t.state()).toMatchObject({ status: "ready", shown: { level: "conservative" }, said: { kind: "done", level: "conservative" } });
    expect(t.state().doing).toBeUndefined();
    const said = t.state().said;
    expect(said && autonomySays(said, "conservative")).toBe("Conservative is set.");
  });

  test("a level never set, chosen as it is, is still sent: the choice becomes the person's", () => {
    const t = linked({ level: "proactive" });
    t.live.does.choose(t.shown(), "proactive");
    expect(t.chat.asked).toHaveLength(1);
    expect(t.state().shown).toMatchObject({ level: "proactive", at: AT });
  });

  test("a level already set as asked sends nothing, and is said as set", () => {
    const t = linked({ level: "conservative", at: AT });
    t.live.does.choose(t.shown(), "conservative");
    expect(t.chat.asked).toEqual([]);
    expect(t.state().said).toMatchObject({ kind: "done", level: "conservative" });
  });

  test("a level already set as asked is sent when the person's choosing it again is what a to-do waits on", () => {
    const t = linked({ level: "conservative", at: AT }, () => true);
    t.live.does.choose(t.shown(), "conservative");
    expect(t.chat.asked).toHaveLength(1);
    expect(t.chat.asked[0]).toMatchObject({ level: "conservative" });
  });

  test("each refusal is said plainly, and nothing reads as changed", () => {
    const cases = [
      ["busy", "Too many changes just now. Try again in a moment."],
      ["refused", "Maple didn’t take that. Try again."],
      ["stale", "Maple read it again. This is how it is now."],
      ["offline", "Not connected, so nothing changed."],
    ] as const;
    for (const [behaviour, line] of cases) {
      const t = linked({ level: "proactive", at: AT });
      t.chat.behaviour = behaviour;
      t.live.does.choose(t.shown(), "conservative");
      expect(t.view()).toMatchObject({ level: "proactive", busy: false, disabled: false, problem: true, note: line });
      t.live.does.settle();
      expect(t.view()).toMatchObject({ note: undefined, problem: false });
    }
  });

  test("changed on another device first: said once, by the answer, and the level shown as it is", () => {
    const t = linked({ level: "proactive", at: AT });
    t.chat.behaviour = "changed";
    t.live.does.choose(t.shown(), "transcendence");
    expect(t.state()).toMatchObject({ failed: { level: "transcendence", why: "changed" }, shown: { level: "conservative" } });
    expect(t.state().said).toBeUndefined();
    expect(t.view().note).toBe("It was changed on another device. This is how it is now.");
  });

  test("a press drawn from a level that has moved on sends nothing, and says it changed", () => {
    const t = linked({ level: "proactive", at: AT });
    const old = t.shown();
    t.chat.setElsewhere("conservative");
    t.live.does.choose(old, "transcendence");
    expect(t.chat.asked).toEqual([]);
    expect(t.state().failed).toEqual({ level: "transcendence", why: "changed" });
  });

  test("a sleeping Sylo keeps the change for when it wakes, and a slow answer is said in words", async () => {
    const asleep = linked({ level: "proactive", at: AT });
    asleep.chat.behaviour = "no_keys";
    asleep.live.does.choose(asleep.shown(), "conservative");
    expect(asleep.view()).toMatchObject({ busy: true, note: "Maple is asleep. It goes once Maple wakes." });
    const slow = linked({ level: "proactive", at: AT });
    slow.chat.answerIn = undefined;
    slow.live.does.choose(slow.shown(), "conservative");
    expect(slow.view().note).toBeUndefined();
    await vi.advanceTimersByTimeAsync(SLOW_MS + 100);
    expect(slow.view().note).toBe("Still waiting for Maple…");
  });

  test("unlinking lets go of everything: no level shows under the next session", () => {
    const t = linked({ level: "conservative", at: AT });
    t.live.unlink();
    expect(t.state().shown).toBeUndefined();
  });
});

test("a level never set that reads as asked is not a change made: a refusal stays a refusal", () => {
  const chat = new PretendAutonomyChat({ level: "proactive" });
  chat.behaviour = "busy";
  const live = new LiveAutonomy({ newId: () => "op-1" });
  live.link(chat);
  const shown = live.getState().shown;
  if (shown === undefined) throw new Error("no level is shown");
  live.does.choose(shown, "proactive");
  expect(live.getState()).toMatchObject({ failed: { level: "proactive", why: "busy" } });
  expect(live.getState().said).toBeUndefined();
});
