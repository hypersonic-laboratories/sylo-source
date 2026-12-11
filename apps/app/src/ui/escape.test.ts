import { describe, expect, it } from "vitest";
import { type EscapeKey, type EscapeTarget, escapeStack } from "./escape.ts";

type Listener = (e: EscapeKey) => void;

/**
 * A document as far as a keydown goes: the capture listeners first, then the target, then the bubble listeners. A react-native-web
 * TextInput stops its keys at the target (`stopsKeys`), as the real one does.
 */
function page() {
  const capture: Listener[] = [];
  const bubble: Listener[] = [];
  const target: EscapeTarget = {
    addEventListener: (_type, listener, isCapture) => (isCapture ? capture : bubble).push(listener),
    removeEventListener: (_type, listener, isCapture) => {
      const list = isCapture ? capture : bubble;
      const at = list.indexOf(listener);
      if (at >= 0) list.splice(at, 1);
    },
  };
  const press = (key: string, from: { tagName?: string; readOnly?: boolean; stopsKeys?: boolean } = {}, extra: Partial<EscapeKey> = {}) => {
    let stopped = false;
    let prevented = false;
    const e: EscapeKey = {
      key,
      target: { tagName: from.tagName ?? "DIV", readOnly: from.readOnly ?? false },
      get defaultPrevented() {
        return prevented;
      },
      preventDefault: () => {
        prevented = true;
      },
      stopImmediatePropagation: () => {
        stopped = true;
      },
      ...extra,
    };
    for (const listener of [...capture]) if (!stopped) listener(e);
    if (from.stopsKeys) stopped = true;
    for (const listener of [...bubble]) if (!stopped) listener(e);
    return { prevented, stopped };
  };
  return { target, press, listening: () => capture.length + bubble.length, bubble };
}

describe("Escape typed in a field", () => {
  it("never reaches a listener that waits for the bubble (the cause: the field stops its keys)", () => {
    const doc = page();
    let closed = 0;
    doc.bubble.push((e) => {
      if (e.key === "Escape") closed++;
    });
    doc.press("Escape", { tagName: "INPUT", stopsKeys: true });
    expect(closed).toBe(0);
  });

  it("reaches the layer, which hears it on the way down", () => {
    const doc = page();
    const stack = escapeStack(doc.target);
    let closed = 0;
    stack.push(() => {
      closed++;
    });
    doc.press("Escape", { tagName: "INPUT", stopsKeys: true });
    expect(closed).toBe(1);
  });

  it("leaves a key that is part of composing text, and every other key", () => {
    const doc = page();
    const stack = escapeStack(doc.target);
    let closed = 0;
    stack.push(() => {
      closed++;
    });
    doc.press("Escape", { tagName: "INPUT" }, { isComposing: true });
    doc.press("Escape", { tagName: "INPUT" }, { keyCode: 229 });
    doc.press("a", { tagName: "INPUT" });
    expect(closed).toBe(0);
  });

  it("listens only while a layer shows", () => {
    const doc = page();
    const stack = escapeStack(doc.target);
    expect(doc.listening()).toBe(0);
    const remove = stack.push(() => undefined);
    expect(doc.listening()).toBe(1);
    remove();
    remove();
    expect(doc.listening()).toBe(0);
    expect(stack.size()).toBe(0);
  });
});

describe("Escape with layers over layers", () => {
  it("goes to the topmost layer alone, and stops there", () => {
    const doc = page();
    const stack = escapeStack(doc.target);
    const closed: string[] = [];
    let heardBelow = 0;
    doc.bubble.push(() => heardBelow++);
    stack.push(() => closed.push("globe pick"));
    stack.push(() => closed.push("search"));
    const removeCelebration = stack.push(() => closed.push("celebration"));
    const pressed = doc.press("Escape");
    expect(closed).toEqual(["celebration"]);
    expect(pressed).toEqual({ prevented: true, stopped: true });
    expect(heardBelow).toBe(0);
    removeCelebration();
    doc.press("Escape");
    expect(closed).toEqual(["celebration", "search"]);
  });

  it("hands it down when a layer passes", () => {
    const doc = page();
    const stack = escapeStack(doc.target);
    const closed: string[] = [];
    stack.push(() => closed.push("select"));
    stack.push(() => false);
    doc.press("Escape");
    expect(closed).toEqual(["select"]);
  });

  it("from a field, skips the modes under the page's fields, and lets the field have it if nobody takes it", () => {
    const doc = page();
    const stack = escapeStack(doc.target);
    const closed: string[] = [];
    stack.push(() => closed.push("select"), { fromField: false });
    expect(doc.press("Escape", { tagName: "TEXTAREA" })).toEqual({ prevented: false, stopped: false });
    expect(closed).toEqual([]);
    // Select's own words, read-only, are no field
    doc.press("Escape", { tagName: "TEXTAREA", readOnly: true, stopsKeys: true });
    expect(closed).toEqual(["select"]);
    stack.push(() => closed.push("search"));
    doc.press("Escape", { tagName: "INPUT" });
    expect(closed).toEqual(["select", "search"]);
  });

  it("leaves a key already taken on the way down, and one a Modal over the layers holds", () => {
    const doc = page();
    let modalOpen = false;
    const stack = escapeStack(doc.target, () => modalOpen);
    const closed: string[] = [];
    stack.push(() => closed.push("reader"));
    doc.press("Escape", {}, { defaultPrevented: true });
    modalOpen = true;
    doc.press("Escape");
    expect(closed).toEqual([]);
  });
});
