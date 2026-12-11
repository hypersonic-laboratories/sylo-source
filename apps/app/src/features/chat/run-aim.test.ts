// The composer's aim by itself (./run-aim.ts): what one send may take of it, and what lets it go. features/things/live.test.ts runs it over
// the real chat, where a press on "Reply to it" sets it.
import { afterEach, describe, expect, test } from "vitest";

import { dropAim, keepAimAmong, setAim, takeAim, useRunAim } from "./run-aim";

const AIM = { runId: "run-1", title: "Finding dentists", thread: null };
const going = (...ids: string[]) => new Set(ids);

afterEach(() => dropAim());

describe("the composer's aim", () => {
  test("is taken by one send, from the chat it was set in, for a run still going", () => {
    setAim(AIM);
    expect(takeAim(null, going("run-1", "run-2"))).toEqual(AIM);
    expect(useRunAim.getState()).toEqual({ aim: null, ended: null });
    expect(takeAim(null, going("run-1"))).toBeNull();
  });

  test("is not taken from another chat, and is gone all the same", () => {
    setAim({ ...AIM, thread: "side-1" });
    expect(takeAim(null, going("run-1"))).toBeNull();
    expect(useRunAim.getState().aim).toBeNull();
    setAim(AIM);
    expect(takeAim("side-1", going("run-1"))).toBeNull();
    expect(useRunAim.getState().aim).toBeNull();
  });

  test("is not taken for a run that is no longer going, and is gone all the same", () => {
    setAim(AIM);
    expect(takeAim(null, going("run-2"))).toBeNull();
    expect(useRunAim.getState().aim).toBeNull();
  });

  test("stays while its run is going, and is dropped with its title kept once it isn't", () => {
    setAim(AIM);
    keepAimAmong(going("run-1", "run-2"));
    expect(useRunAim.getState()).toEqual({ aim: AIM, ended: null });
    keepAimAmong(going("run-2"));
    expect(useRunAim.getState()).toEqual({ aim: null, ended: { title: "Finding dentists" } });
    // the word about it stays until a send, a drop or another aim
    keepAimAmong(going("run-2"));
    expect(useRunAim.getState().ended).toEqual({ title: "Finding dentists" });
    setAim({ runId: "run-2", title: "Planning Lisbon", thread: null });
    expect(useRunAim.getState()).toEqual({ aim: { runId: "run-2", title: "Planning Lisbon", thread: null }, ended: null });
  });

  test("dropping it clears the aim and the word about one that ended, and changes nothing when there is neither", () => {
    setAim(AIM);
    keepAimAmong(going());
    dropAim();
    const empty = useRunAim.getState();
    expect(empty).toEqual({ aim: null, ended: null });
    dropAim();
    expect(useRunAim.getState()).toBe(empty);
  });
});
