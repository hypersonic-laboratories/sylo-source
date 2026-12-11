// The Autonomy step's flow (./flow), on the live level's holder (features/autonomy/live) linked to a pretend chat that holds the level
// as your Sylo's session does (features/autonomy/pretend): what the person sees, what is sent, and when the step moves on.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { LiveAutonomy, READ_GRACE_MS, SLOW_MS } from "../../autonomy/live";
import { PretendAutonomyChat, type PretendAutonomyOptions } from "../../autonomy/pretend";
import { AutonomyStep } from "./flow";

const AT = Date.UTC(2026, 9, 14, 9, 41, 0);

function onStep(options: PretendAutonomyOptions = { level: "proactive" }) {
  const chat = new PretendAutonomyChat(options);
  let ops = 0;
  const live = new LiveAutonomy({ newId: () => `op-${++ops}` });
  live.link(chat);
  const onward = vi.fn();
  const step = new AutonomyStep(live, onward, "Maple");
  step.start();
  return { chat, live, step, onward };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the Autonomy step", () => {
  test("opens on Proactive for a level never set, sets the level picked on Continue, and goes on once your Sylo says so", () => {
    const t = onStep({ level: "proactive" });
    t.chat.answerIn = undefined;
    expect(t.step.view).toEqual({ phase: "choosing", picked: "proactive" });
    t.step.pick("conservative");
    expect(t.chat.asked).toEqual([]);
    t.step.go();
    expect(t.step.view.phase).toBe("setting");
    expect(t.chat.asked.map((a) => a.level)).toEqual(["conservative"]);
    expect(t.onward).not.toHaveBeenCalled();
    t.chat.answer("op-1");
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("Proactive kept as it is is still set: the choice becomes the person's, and a quit after it skips the step", () => {
    const t = onStep({ level: "proactive" });
    t.step.go();
    expect(t.chat.asked.map((a) => a.level)).toEqual(["proactive"]);
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("a level held already (another device, or set here before a quit) goes on at once, showing nothing", () => {
    const t = onStep({ level: "conservative", at: AT - 1000 });
    expect(t.onward).toHaveBeenCalledTimes(1);
    expect(t.chat.asked).toEqual([]);
  });

  test("a held level that arrives after the person touched the dial doesn't take them away", () => {
    const t = onStep({ state: "waiting" });
    expect(t.step.view.phase).toBe("reading");
    t.step.pick("transcendence");
    t.chat.arrive({ level: "conservative", at: AT });
    expect(t.onward).not.toHaveBeenCalled();
    expect(t.step.view).toEqual({ phase: "choosing", picked: "transcendence" });
  });

  test("an older Sylo has no level to set: the step goes on", () => {
    const t = onStep({ state: "unsupported" });
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("Continue before the level has come waits for it, then sends what was picked", () => {
    const t = onStep({ state: "waiting" });
    t.step.pick("conservative");
    t.step.go();
    expect(t.step.view.phase).toBe("setting");
    expect(t.chat.asked).toEqual([]);
    t.chat.arrive({ level: "proactive" });
    expect(t.chat.asked.map((a) => a.level)).toEqual(["conservative"]);
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("a level that never comes ends in words, with Try again and Not now; never a dead end", async () => {
    const t = onStep({ state: "waiting" });
    t.step.go();
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + 100);
    expect(t.step.view).toEqual({ phase: "failed", picked: "proactive", line: "Maple hasn’t sent it yet. Try again later." });
    t.step.notNow();
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("a refusal is said plainly; Try again sends again and goes on once it is set", () => {
    const t = onStep({ level: "proactive" });
    t.chat.behaviour = "busy";
    t.step.pick("conservative");
    t.step.go();
    expect(t.step.view).toEqual({ phase: "failed", picked: "conservative", line: "Too many changes just now. Try again in a moment." });
    expect(t.onward).not.toHaveBeenCalled();
    t.chat.behaviour = "done";
    t.step.go();
    expect(t.chat.asked).toHaveLength(2);
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("not connected: said, and nothing is set", () => {
    const t = onStep({ level: "proactive" });
    t.chat.behaviour = "offline";
    t.step.go();
    expect(t.step.view).toMatchObject({ phase: "failed", line: "Not connected, so nothing changed." });
    // picking again clears the line
    t.step.pick("proactive");
    expect(t.step.view).toEqual({ phase: "choosing", picked: "proactive" });
  });

  test("a Sylo that can't read its level is set anew from the step", () => {
    const t = onStep({ state: "unavailable", version: 2 });
    expect(t.step.view).toEqual({ phase: "choosing", picked: "proactive" });
    t.step.go();
    expect(t.chat.asked).toEqual([{ opId: "op-1", level: "proactive", version: 2, store: "pretend-store" }]);
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("a change your Sylo is slow to answer says so, and Not now is there: never Setting… for good", async () => {
    const t = onStep({ level: "proactive" });
    t.chat.behaviour = "never";
    t.step.pick("conservative");
    t.step.go();
    expect(t.step.view).toEqual({ phase: "setting", picked: "conservative" });
    await vi.advanceTimersByTimeAsync(SLOW_MS + 100);
    expect(t.step.view).toEqual({ phase: "setting", picked: "conservative", line: "Still waiting for Maple…" });
    // the answer that comes after all still moves the step on
    t.chat.answer("op-1");
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("a change kept for when keys come says so, and Not now goes on with it still on its way", () => {
    const t = onStep({ level: "proactive" });
    t.chat.behaviour = "no_keys";
    t.step.go();
    expect(t.step.view).toEqual({ phase: "setting", picked: "proactive", line: "Maple is asleep. It goes once Maple wakes." });
    t.step.notNow();
    expect(t.onward).toHaveBeenCalledTimes(1);
  });

  test("goes on once only, whatever is pressed after", () => {
    const t = onStep({ level: "proactive" });
    t.step.go();
    t.step.go();
    t.step.notNow();
    expect(t.onward).toHaveBeenCalledTimes(1);
  });
});
