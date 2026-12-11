/** What the device keeps of the person's changes to the ideas until your Sylo answers: shared by the tab and an open idea. */
import { beforeEach, describe, expect, it } from "vitest";

import { forgetLocalIdeas, useLocalIdeas } from "./live-store";

describe("the device's changes to the ideas", () => {
  beforeEach(() => useLocalIdeas.getState().reset());

  it("hides an idea once and shows it again when it is taken back", () => {
    const s = useLocalIdeas.getState();
    s.hide("a");
    s.hide("a");
    expect(useLocalIdeas.getState().hidden).toEqual(["a"]);
    useLocalIdeas.getState().unhide("a");
    useLocalIdeas.getState().unhide("a");
    expect(useLocalIdeas.getState().hidden).toEqual([]);
  });

  it("holds a thumb asked for until it is answered", () => {
    useLocalIdeas.getState().rate("a", true);
    useLocalIdeas.getState().rate("b", false);
    expect(useLocalIdeas.getState().rated).toEqual({ a: true, b: false });
    useLocalIdeas.getState().unrate("a");
    useLocalIdeas.getState().unrate("zzz");
    expect(useLocalIdeas.getState().rated).toEqual({ b: false });
  });

  it("answers a thumb without bringing back an idea that was turned down since, and a turn down without touching a thumb", () => {
    const s = useLocalIdeas.getState();
    s.rate("a", true);
    s.hide("a");
    useLocalIdeas.getState().settle({ kind: "rate", id: "a" });
    expect(useLocalIdeas.getState().hidden).toEqual(["a"]);
    expect(useLocalIdeas.getState().rated).toEqual({});
    useLocalIdeas.getState().rate("b", true);
    useLocalIdeas.getState().hide("b");
    useLocalIdeas.getState().settle({ kind: "state", id: "b" });
    expect(useLocalIdeas.getState().hidden).toEqual(["a"]);
    expect(useLocalIdeas.getState().rated).toEqual({ b: true });
  });

  // A double tap: the second, before your Sylo answered the first, would toggle the thumb back, and the first answer would then drop the second's
  // override while its op was still in flight, showing the first's thumb for a moment. While a thumb is in flight, another changes nothing.
  it("takes a second tap on a thumb while the first is in flight as nothing, and a tap after the answer as a new one", () => {
    expect(useLocalIdeas.getState().thumb("a", true)).toBe(true);
    expect(useLocalIdeas.getState().thumb("a", false)).toBe(false);
    expect(useLocalIdeas.getState().rated).toEqual({ a: true });
    useLocalIdeas.getState().settle({ kind: "rate", id: "a" });
    expect(useLocalIdeas.getState().rated).toEqual({});
    expect(useLocalIdeas.getState().thumb("a", false)).toBe(true);
    expect(useLocalIdeas.getState().rated).toEqual({ a: false });
  });

  it("holds a thumb's override until the last op asked for it is answered, so an earlier answer never shows an older thumb", () => {
    // a thumb up, then Undo putting it back, both in flight
    useLocalIdeas.getState().rate("a", true);
    useLocalIdeas.getState().rate("a", false);
    useLocalIdeas.getState().settle({ kind: "rate", id: "a" });
    expect(useLocalIdeas.getState().rated).toEqual({ a: false });
    useLocalIdeas.getState().settle({ kind: "rate", id: "a" });
    expect(useLocalIdeas.getState().rated).toEqual({});
  });

  // Turned down, Undo, turned down again, all three in flight: the answer to Undo, heard while the last is still on its way, comes with a list
  // that shows the idea again. Unhidden then, it came back until the last answer took it away.
  it("keeps an idea hidden until the last change asked for it is answered, so an earlier answer never brings it back", () => {
    const s = useLocalIdeas.getState();
    s.hide("a");
    s.sent({ kind: "state", id: "a" });
    useLocalIdeas.getState().unhide("a");
    useLocalIdeas.getState().sent({ kind: "state", id: "a" });
    useLocalIdeas.getState().hide("a");
    useLocalIdeas.getState().sent({ kind: "state", id: "a" });
    useLocalIdeas.getState().settle({ kind: "state", id: "a" });
    useLocalIdeas.getState().settle({ kind: "state", id: "a" });
    expect(useLocalIdeas.getState().hidden).toEqual(["a"]);
    useLocalIdeas.getState().settle({ kind: "state", id: "a" });
    expect(useLocalIdeas.getState().hidden).toEqual([]);
    // a thumb in flight is its own: its answer leaves a change of state alone
    useLocalIdeas.getState().hide("b");
    useLocalIdeas.getState().sent({ kind: "state", id: "b" });
    useLocalIdeas.getState().sent({ kind: "rate", id: "b" });
    useLocalIdeas.getState().settle({ kind: "rate", id: "b" });
    expect(useLocalIdeas.getState().hidden).toEqual(["b"]);
  });

  it("lets go of a line only if it is still the one offered, so an old timer never clears a later line", () => {
    const first = { words: "one", ids: ["a"], thumbs: [] };
    const second = { words: "two", ids: ["b"], thumbs: [] };
    useLocalIdeas.getState().setUndo(first);
    useLocalIdeas.getState().setUndo(second);
    useLocalIdeas.getState().forgetUndo(first);
    expect(useLocalIdeas.getState().undo).toBe(second);
    useLocalIdeas.getState().forgetUndo(second);
    expect(useLocalIdeas.getState().undo).toBeNull();
  });

  it("forgets everything when the session ends: no Undo, nothing hidden, no thumb, for the next person", () => {
    const s = useLocalIdeas.getState();
    s.hide("a");
    s.rate("b", true);
    s.setUndo({ words: "Dismissed", ids: ["a"], thumbs: [] });
    forgetLocalIdeas();
    expect(useLocalIdeas.getState()).toMatchObject({ hidden: [], rated: {}, undo: null });
  });
});
