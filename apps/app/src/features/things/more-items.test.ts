import { describe, expect, it, vi } from "vitest";

import { moreItems } from "./more-items";
import type { ThingAct, TodoActs } from "./shape";
import type { Thing } from "./types";

const act = (id: ThingAct["id"], label: string, extra: Partial<ThingAct> = {}): ThingAct => ({ id, label, hint: "", run: vi.fn(), ...extra });
const todoActs = (over: Partial<TodoActs> = {}): TodoActs => ({
  tick: vi.fn(),
  press: vi.fn(),
  move: vi.fn(),
  rename: vi.fn(),
  canRename: () => true,
  ...over,
});
const todoThing = (over: Partial<Thing> = {}): Thing => ({
  id: "t-1",
  title: "Connect your email",
  state: "watching",
  todo: { addedAt: 1, description: "", cta: null, ...(over.todo ?? {}) },
  ...over,
});
const runThing: Thing = { id: "run-1", title: "Finding dentists", state: "on" };
const base = { open: vi.fn(), rename: vi.fn(), close: vi.fn() };

describe("what a task's ... offers", () => {
  it("offers a to-do rename and mark done, and reset once it has a name of its own", () => {
    expect(moreItems({ ...base, thing: todoThing(), todo: todoActs() }).map((i) => i.key)).toEqual(["rename", "tick"]);
    expect(
      moreItems({ ...base, thing: todoThing({ todo: { addedAt: 1, description: "", cta: null, renamed: true } }), todo: todoActs() }).map((i) => i.key),
    ).toEqual(["rename", "reset", "tick"]);
  });

  it("offers a ticked to-do mark not done, and a Sylo that keeps no names only that", () => {
    const done = todoThing({ state: "done" });
    expect(moreItems({ ...base, thing: done, todo: todoActs({ canRename: () => false }) }).map((i) => i.label)).toEqual(["Mark not done"]);
  });

  it("offers a task Sylo is on a reply, its chat and stop, in that order, and not a stop already on its way", () => {
    const reply = act("reply", "Reply to it");
    const stop = act("stop", "Stop");
    const chat = act("open-chat", "Open chat");
    expect(moreItems({ ...base, thing: runThing, acts: [reply, stop], chat }).map((i) => i.key)).toEqual(["reply", "chat", "stop"]);
    expect(moreItems({ ...base, thing: runThing, acts: [reply, act("stop", "Stopping…", { busy: true })], chat }).map((i) => i.key)).toEqual(["reply", "chat"]);
  });

  it("offers an ended task its chat, and opening it when it has none, so every row's ... opens something", () => {
    const ended: Thing = { ...runThing, state: "done" };
    expect(moreItems({ ...base, thing: ended, chat: act("open-chat", "Open chat") }).map((i) => i.key)).toEqual(["chat"]);
    const only = moreItems({ ...base, thing: ended });
    expect(only.map((i) => i.key)).toEqual(["open"]);
    only[0]?.run();
    expect(base.open).toHaveBeenCalled();
    expect(base.close).toHaveBeenCalled();
  });

  it("runs the act it names and closes the menu", () => {
    const reply = act("reply", "Reply to it");
    const [first] = moreItems({ ...base, thing: runThing, acts: [reply] });
    first?.run();
    expect(reply.run).toHaveBeenCalled();
  });
});
