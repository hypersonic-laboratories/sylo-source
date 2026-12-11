/**
 * The composer's field is uncontrolled (./use-field-text.ts): what is typed in it reaches the draft store and nothing in React draws; words put
 * in from elsewhere reach the field. The real hook runs in a headless React root with a stand-in for the field.
 */
import { createElement, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";

const platform = vi.hoisted(() => ({ OS: "android" }));
vi.mock("react-native", () => ({ Platform: platform }));

const { getDraft, setDraft } = await import("./draft");
const { CLEARED_MS, QUIET_MS, RELAYOUT_LATE_MS, staleBefore, useFieldText } = await import("./use-field-text");

type Field = {
  clear: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  isFocused: ReturnType<typeof vi.fn>;
  setSelection: ReturnType<typeof vi.fn>;
  setSelectionRange: ReturnType<typeof vi.fn>;
  value?: string;
};
const makeField = (focused = false): Field => ({
  clear: vi.fn(),
  focus: vi.fn(),
  isFocused: vi.fn(() => focused),
  setSelection: vi.fn(),
  setSelectionRange: vi.fn(),
});

let root: HookRoot;
let field: Field;
let draws = 0;
let mounts = 0;
let latest!: ReturnType<typeof useFieldText>;
/** What the field stand-in was handed on each draw: its starting words, and the `value` pushed for one commit. */
let handed: { defaultValue: string; value: string | undefined }[] = [];

/** Stands in for the TextInput the composer draws: counts how many times it is mounted, as the screen would (a mount drops focus and the keyboard). */
function FieldStandIn({ defaultValue, value }: { defaultValue: string; value: string | undefined }) {
  useEffect(() => {
    mounts++;
  }, []);
  // a draw that hands the same as the last (the clear's counter) is no new push
  const last = handed.at(-1);
  if (last?.defaultValue !== defaultValue || last.value !== value) handed.push({ defaultValue, value });
  return null;
}

function Probe() {
  draws++;
  latest = useFieldText({ current: field as never });
  // the composer gives its field whatever `key` the hook returns (none now); a new key is a new field
  return createElement(FieldStandIn, { key: (latest as { key?: number }).key, defaultValue: latest.defaultValue, value: latest.value });
}

beforeEach(() => {
  platform.OS = "android";
  setDraft("");
  field = makeField();
  draws = 0;
  mounts = 0;
  handed = [];
  root = hookRoot();
  root.render(createElement(Probe));
  draws = 0;
});
afterEach(() => root.unmount());

/** The field follows the draft one microtask later; this lets it, then commits what that scheduled. */
async function settle() {
  await Promise.resolve();
  root.flush();
}

describe("keys typed before a clear lands", () => {
  it("keeps the keys and drops the sent words: 'alpha' sent, 'beta' typed before the field cleared, is 'beta' and not 'alphabeta'", async () => {
    latest.typed("alpha");
    setDraft(""); // the send
    await settle();
    expect(field.clear).toHaveBeenCalledTimes(1);
    handed = [];
    // the field dropped the clear as stale (a key moved its count first), so the keys arrive behind the sent words
    latest.typed("alphabeta");
    root.flush();
    expect(getDraft()).toBe("beta");
    expect(handed.map((h) => h.value)).toContain("beta");
    expect(latest.defaultValue).toBe("beta");
  });

  it("every key of a burst typed behind the sent words is kept and the words stay out: 'beta' typed key by key is 'beta', and the field is brought to it once typing is quiet", async () => {
    vi.useFakeTimers();
    try {
      latest.typed("alpha");
      setDraft("");
      await settle();
      handed = [];
      // the field still holds the sent words (it dropped the clear and every push while keys arrived): each key is behind them
      for (const text of ["alphab", "alphabe", "alphabet", "alphabeta"]) {
        latest.typed(text);
        root.flush();
      }
      expect(getDraft()).toBe("beta");
      vi.advanceTimersByTime(QUIET_MS + 1);
      root.flush();
      // the last push is the keys alone, which the field takes once no key is in flight
      expect(handed.filter((h) => h.value !== undefined).at(-1)?.value).toBe("beta");
      expect(latest.defaultValue).toBe("beta");
      // and then it is the person's: more words typed are not cut
      latest.typed("beta!");
      expect(getDraft()).toBe("beta!");
    } finally {
      vi.useRealTimers();
    }
  });

  it("one key after the send is that key alone", async () => {
    latest.typed("alpha");
    setDraft("");
    await settle();
    latest.typed("alphab");
    root.flush();
    expect(getDraft()).toBe("b");
  });

  it("a field that did clear is not touched: the keys that come are the words", async () => {
    latest.typed("alpha");
    setDraft("");
    await settle();
    latest.typed("b");
    latest.typed("be");
    root.flush();
    expect(getDraft()).toBe("be");
    latest.typed("bealpha");
    expect(getDraft()).toBe("bealpha");
  });

  it("a stale clear is told only by the first words typed: later ones that begin with the sent words are the person's", async () => {
    latest.typed("alpha");
    setDraft("");
    await settle();
    latest.typed("b");
    latest.typed("balpha");
    root.flush();
    expect(getDraft()).toBe("balpha");
  });

  it("words put back in the field (a held send cancelled) are its own again: typing after them is never cut", async () => {
    latest.typed("restore me");
    setDraft("");
    await settle();
    setDraft("restore me");
    await settle();
    await settle();
    latest.typed("restore me now");
    root.flush();
    expect(getDraft()).toBe("restore me now");
  });

  it("a change that begins with the sent words a second after a clear that landed is the person's own, kept whole (glide typing, a paste)", async () => {
    vi.useFakeTimers();
    try {
      latest.typed("ok");
      setDraft(""); // the send
      await settle();
      vi.advanceTimersByTime(CLEARED_MS + 500);
      latest.typed("okay"); // one change event: the word glided in
      root.flush();
      expect(getDraft()).toBe("okay");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a key typed inside the window is still behind the sent words when the JS thread was too busy to handle it until after the window ran out: the window ends by its timer, not the clock", async () => {
    vi.useFakeTimers();
    try {
      latest.typed("alpha");
      setDraft(""); // the send
      await settle();
      // the thread stalls (a long thread rendering): the wall clock moves on 900 ms before the queued change is handled, and the window's timer has not run yet
      vi.setSystemTime(Date.now() + 900);
      latest.typed("alphabeta");
      root.flush();
      expect(getDraft()).toBe("beta");
    } finally {
      vi.useRealTimers();
    }
  });

  it("web: a textarea is cleared in the same tick, so a paste of the sent words with more is the person's own and kept whole", async () => {
    platform.OS = "web";
    try {
      latest.typed("https://x.com");
      setDraft(""); // the send
      await settle();
      latest.typed("https://x.com/page");
      root.flush();
      expect(getDraft()).toBe("https://x.com/page");
    } finally {
      platform.OS = "android";
    }
  });

  it("is judged by what stands in front of the keys, and for a moment only", () => {
    const sent = { text: "alpha", open: true };
    expect(staleBefore(sent, "alphabeta")).toBe(true);
    expect(staleBefore(sent, "alpha")).toBe(false);
    expect(staleBefore(sent, "beta")).toBe(false);
    expect(staleBefore({ ...sent, open: false }, "alphabeta")).toBe(false);
  });
});

describe("useFieldText", () => {
  it("starts the field with the draft there is, and a key that stays", () => {
    root.unmount();
    setDraft("kept words");
    root = hookRoot();
    root.render(createElement(Probe));
    expect(latest.defaultValue).toBe("kept words");
    expect(latest.value).toBeUndefined();
  });

  it("takes what is typed into the draft and draws nothing, key after key", () => {
    for (const typed of ["h", "he", "hel", "hell", "hello"]) latest.typed(typed);
    root.flush();
    expect(getDraft()).toBe("hello");
    expect(draws).toBe(0);
    expect(field.clear).not.toHaveBeenCalled();
  });

  it("clears the field when the draft is emptied from outside (a send), and the field is drawn once more only to be laid out again", async () => {
    latest.typed("hello");
    setDraft("");
    await settle();
    expect(field.clear).toHaveBeenCalledTimes(1);
    // nothing is handed to the field: a value would be a push, and the clear stands
    expect(handed.every((h) => h.value === undefined)).toBe(true);
    expect(draws).toBe(1);
  });

  it("a phone's clear changes `relayouts` every time, so the composer lays a tall field out again after each send (the race: a clear sends no state update, and the layout measured the field with its lines)", async () => {
    expect(latest.relayouts).toBe(0);
    for (let i = 1; i <= 3; i++) {
      latest.typed(`one\ntwo\nthree\nfour ${i}`);
      setDraft("");
      await settle();
      expect(latest.relayouts).toBe(i);
    }
  });

  it("lays the field out again when it reports its size after the clear, and once more after a moment: the clear lands on the phone's UI thread later than the first measure", async () => {
    vi.useFakeTimers();
    try {
      latest.typed("one\ntwo\nthree\nfour");
      setDraft("");
      await settle();
      expect(latest.relayouts).toBe(1);
      latest.sized();
      root.flush();
      expect(latest.relayouts).toBe(2);
      latest.sized(); // only the first report after a clear counts
      root.flush();
      expect(latest.relayouts).toBe(2);
      vi.advanceTimersByTime(RELAYOUT_LATE_MS);
      root.flush();
      expect(latest.relayouts).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("web: the cleared textarea is written in place, nothing to lay out again", async () => {
    platform.OS = "web";
    field.value = "x";
    latest.typed("one\ntwo");
    setDraft("");
    await settle();
    expect(latest.relayouts).toBe(0);
    expect(draws).toBe(0);
  });

  it("does not clear a field the person already emptied", () => {
    latest.typed("a");
    latest.typed("");
    root.flush();
    expect(field.clear).not.toHaveBeenCalled();
  });

  it("puts words that arrive from elsewhere in the field that is on screen: handed for one commit, cursor at their end, never mounted again", async () => {
    field = makeField(true);
    root.unmount();
    root = hookRoot();
    mounts = 0;
    handed = [];
    root.render(createElement(Probe));
    setDraft("Order the lenses");
    await settle();
    expect(mounts).toBe(1); // the one mount of the first draw
    expect(handed.map((h) => h.value)).toEqual([undefined, "Order the lenses", undefined]);
    expect(latest.defaultValue).toBe("Order the lenses");
    expect(latest.value).toBeUndefined();
    expect(field.setSelection).toHaveBeenCalledWith(16, 16);
    expect(field.focus).not.toHaveBeenCalled(); // focus was kept, not asked for
  });

  it("empties a draft that was there at mount (restored, never typed over) by a push of nothing too, not a clear", async () => {
    root.unmount();
    setDraft("Words kept from before");
    root = hookRoot();
    handed = [];
    root.render(createElement(Probe));
    expect(handed.at(-1)?.defaultValue).toBe("Words kept from before");
    handed = [];
    setDraft(""); // sent without a key typed
    await settle();
    expect(field.clear).not.toHaveBeenCalled();
    expect(handed.map((h) => h.value)).toEqual(["", undefined]);
    expect(latest.defaultValue).toBe("");
  });

  it("empties words that were pushed in (a handed-off request) by a push of nothing, never a clear the field drops as stale, and keeps focus", async () => {
    field = makeField(true);
    setDraft("Audit the Remind me skill");
    await settle();
    handed = [];
    setDraft(""); // the send
    await settle();
    expect(field.clear).not.toHaveBeenCalled();
    expect(handed.map((h) => h.value)).toEqual(["", undefined]);
    expect(latest.defaultValue).toBe("");
    expect(field.focus).not.toHaveBeenCalled();
    // typed words after that are cleared the plain way again
    latest.typed("hi");
    setDraft("");
    await settle();
    expect(field.clear).toHaveBeenCalledTimes(1);
  });

  it("restores words cleared by a send (a held send cancelled) in the same field: not mounted again, so focus and the keyboard stay", async () => {
    field = makeField(true);
    root.unmount();
    root = hookRoot();
    mounts = 0;
    handed = [];
    root.render(createElement(Probe));
    latest.typed("restore me draft");
    setDraft(""); // the send clears the field
    await settle();
    expect(field.clear).toHaveBeenCalledTimes(1);
    setDraft("restore me draft"); // Cancel brings the same words back
    await settle();
    await settle();
    expect(mounts).toBe(1);
    // React Native sends only a `value` that differs from the words it last saw (a clear is not one of them): an empty one goes first
    expect(handed.map((h) => h.value)).toEqual([undefined, "", "restore me draft", undefined]);
    expect(latest.defaultValue).toBe("restore me draft");
    expect(field.setSelection).toHaveBeenLastCalledWith(16, 16);
    expect(getDraft()).toBe("restore me draft");
  });

  it("restores other words after a clear in one push, no empty value first", async () => {
    latest.typed("first");
    setDraft("");
    await settle();
    setDraft("something else");
    await settle();
    expect(mounts).toBe(1);
    expect(handed.map((h) => h.value)).toEqual([undefined, "something else", undefined]);
  });

  it("on the web writes the words into the textarea and draws nothing", async () => {
    platform.OS = "web";
    root.unmount();
    root = hookRoot();
    root.render(createElement(Probe));
    draws = 0;
    setDraft("pasted");
    await settle();
    expect(field.value).toBe("pasted");
    setDraft("");
    await settle();
    expect(field.value).toBe("");
    expect(draws).toBe(0);
  });

  it("takes focus with words put in on an unfocused field (a recording written down): focused in place, cursor at their end", async () => {
    // the mic shows on an empty field, often with the keyboard down
    setDraft("what I said", { focus: true });
    await settle();
    expect(mounts).toBe(1);
    expect(latest.defaultValue).toBe("what I said");
    expect(field.focus).toHaveBeenCalled();
    expect(field.setSelection).toHaveBeenCalledWith(11, 11);
  });

  it("asks for focus once: the next words from elsewhere do not ask again", async () => {
    setDraft("one", { focus: true });
    await settle();
    expect(field.focus).toHaveBeenCalledTimes(1);
    setDraft("two");
    await settle();
    expect(field.focus).toHaveBeenCalledTimes(1);
    expect(mounts).toBe(1);
    expect(latest.defaultValue).toBe("two");
  });

  it("focuses an emptied field, and a textarea on the web, when focus is asked with the words", async () => {
    latest.typed("hello");
    setDraft("", { focus: true });
    await settle();
    expect(field.clear).toHaveBeenCalledTimes(1);
    expect(field.focus).toHaveBeenCalledTimes(1);
    platform.OS = "web";
    root.unmount();
    root = hookRoot();
    root.render(createElement(Probe));
    field.focus.mockClear();
    setDraft("web words", { focus: true });
    await settle();
    expect(field.value).toBe("web words");
    expect(field.focus).toHaveBeenCalledTimes(1);
    expect(field.setSelectionRange).toHaveBeenCalledWith(9, 9);
  });

  it("web: words restored with focus (Cancel on a held send, whose press took focus off the field) focus the same textarea, caret at the end", async () => {
    platform.OS = "web";
    root.unmount();
    root = hookRoot();
    mounts = 0;
    handed = [];
    root.render(createElement(Probe));
    latest.typed("restore me draft");
    setDraft(""); // the send clears the field
    await settle();
    expect(field.value).toBe("");
    field.focus.mockClear();
    field.setSelectionRange.mockClear();
    setDraft("restore me draft", { focus: true }); // Cancel: the field was blurred by the press on the button
    await settle();
    expect(field.value).toBe("restore me draft");
    expect(field.focus).toHaveBeenCalledTimes(1);
    expect(field.setSelectionRange).toHaveBeenCalledWith(16, 16);
    expect(mounts).toBe(1);
  });

  it("web: words restored without asking for focus leave it where it is", async () => {
    platform.OS = "web";
    root.unmount();
    root = hookRoot();
    root.render(createElement(Probe));
    latest.typed("x");
    setDraft("");
    await settle();
    setDraft("x");
    await settle();
    expect(field.focus).not.toHaveBeenCalled();
  });

  it("folds words cleared and put back in one tick into nothing: no clear, no redraw", async () => {
    latest.typed("held words");
    setDraft("");
    setDraft("held words");
    await settle();
    expect(field.clear).not.toHaveBeenCalled();
    expect(draws).toBe(0);
    expect(handed).toHaveLength(1);
  });

  it("folds words cleared and then other words in one tick into one push, never a clear", async () => {
    latest.typed("old chat words");
    setDraft("");
    setDraft("the next chat's draft");
    await settle();
    expect(field.clear).not.toHaveBeenCalled();
    expect(mounts).toBe(1);
    expect(latest.defaultValue).toBe("the next chat's draft");
  });

  it("keeps the draft and the screen the same when a key is typed before the redraw: the key is neither lost nor kept unseen", async () => {
    setDraft("Order the lenses");
    // the old field is still on screen and the person types one more letter before the follower looks
    latest.typed("Order the lenses!");
    await settle();
    expect(getDraft()).toBe("Order the lenses!");
    expect(handed).toHaveLength(1); // the field already shows it: nothing to put in
  });

  it("hands the field the draft again when a key got in after the follower looked, before the words were in", async () => {
    setDraft("Order the lenses");
    // the follower's microtask runs first and hands the words; this one runs before React commits them
    queueMicrotask(() => latest.typed("Order the lenses!"));
    await settle();
    await settle(); // the words are in; the field sees the draft has a key it was not given
    await settle();
    expect(getDraft()).toBe("Order the lenses!");
    expect(latest.defaultValue).toBe("Order the lenses!");
    expect(mounts).toBe(1);
    // and from here on it is a plain field again: nothing more to put in
    const handedBefore = handed.length;
    await settle();
    expect(handed).toHaveLength(handedBefore);
    expect(latest.value).toBeUndefined();
  });
});
