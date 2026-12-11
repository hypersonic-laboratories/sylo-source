import { afterEach, describe, expect, it } from "vitest";

import { MAX_STILLS, useTaskStills } from "./taskStills.ts";

const still = (at: number, host = "example.com") => ({ uri: `data:${at}`, host, at, w: 400, h: 900 });

afterEach(() => useTaskStills.getState().reset());

describe("the page stills held in memory", () => {
  it("keeps the newest still of a task and ignores an older or equal one", () => {
    const { set } = useTaskStills.getState();
    set("r1", still(200));
    set("r1", still(100));
    set("r1", still(200, "other.com"));
    expect(useTaskStills.getState().answers.r1).toEqual(still(200));
    set("r1", still(300));
    expect(useTaskStills.getState().answers.r1).toEqual(still(300));
  });

  it("holds at most MAX_STILLS tasks, the one with the oldest still going first, and never the one just set", () => {
    const { set } = useTaskStills.getState();
    for (let i = 1; i <= MAX_STILLS; i += 1) set(`r${i}`, still(1000 + i));
    set("fresh", still(5000));
    let held = Object.keys(useTaskStills.getState().answers);
    expect(held).toHaveLength(MAX_STILLS);
    expect(held).not.toContain("r1");
    expect(held).toContain("fresh");
    set("late", still(1));
    held = Object.keys(useTaskStills.getState().answers);
    expect(held).toHaveLength(MAX_STILLS);
    expect(held).toContain("late");
  });

  it("holds the last page of every task of a long Done: 30 tasks, none lost to the ones after it", () => {
    const { set } = useTaskStills.getState();
    for (let i = 1; i <= 30; i += 1) set(`r${i}`, still(1000 + i));
    const held = Object.keys(useTaskStills.getState().answers);
    expect(held).toHaveLength(30);
    expect(held).toContain("r1");
  });

  it("lets go of the oldest task no screen shows over the cap, so a row in view keeps its picture", () => {
    const { set, show } = useTaskStills.getState();
    for (let i = 1; i <= 40; i += 1) set(`r${i}`, still(1000 + i));
    show("r1");
    set("r41", still(2000));
    const held = Object.keys(useTaskStills.getState().answers);
    expect(held).toHaveLength(40);
    expect(held).toContain("r1");
    expect(held).not.toContain("r2");
  });

  it("lets go of nothing a screen shows, even past the cap, and counts the screens", () => {
    const { set, show, hide } = useTaskStills.getState();
    for (let i = 1; i <= 41; i += 1) show(`r${i}`);
    for (let i = 1; i <= 41; i += 1) set(`r${i}`, still(1000 + i));
    expect(Object.keys(useTaskStills.getState().answers)).toHaveLength(41);
    show("r1");
    hide("r1");
    set("r42", still(3000));
    expect(Object.keys(useTaskStills.getState().answers)).toContain("r1");
    for (let i = 1; i <= 41; i += 1) hide(`r${i}`);
    hide("r1");
    expect(useTaskStills.getState().shown).toEqual({});
  });

  it("holds none for a task with no still, but never over a still", () => {
    const { set, setNone } = useTaskStills.getState();
    setNone("r1");
    expect(useTaskStills.getState().answers.r1).toBe("none");
    set("r1", still(10));
    expect(useTaskStills.getState().answers.r1).toEqual(still(10));
    setNone("r1");
    expect(useTaskStills.getState().answers.r1).toEqual(still(10));
  });

  it("drops a none first when over the cap", () => {
    const { set, setNone } = useTaskStills.getState();
    setNone("none");
    for (let i = 1; i <= MAX_STILLS; i += 1) set(`r${i}`, still(1000 + i));
    expect(Object.keys(useTaskStills.getState().answers)).not.toContain("none");
  });

  it("ends the wait when an answer comes, and all of it goes with the chat", () => {
    const { markAsked, setNone, reset } = useTaskStills.getState();
    markAsked("r1", 5);
    expect(useTaskStills.getState().asked).toEqual({ r1: 5 });
    setNone("r1");
    expect(useTaskStills.getState().asked).toEqual({});
    markAsked("r2", 6);
    reset();
    expect(useTaskStills.getState()).toMatchObject({ answers: {}, asked: {} });
  });
});
