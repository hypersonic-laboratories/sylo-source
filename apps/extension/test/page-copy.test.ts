// The scripts the extension runs in the person's page to learn what it copied, run for real in a stand-in page: what they note, what they never read, and that a
// text left in the page by anything but the person's own input is forgotten before their next one.
import vm from "node:vm";
import { MAX_COPIED_CHARS } from "@sylo/protocol/box/view";
import { describe, expect, it } from "vitest";
import { hookSource, SELECTED_SOURCE, takeSource, textOf } from "../src/page-copy.ts";

type Listener = (event: unknown) => void;

function page() {
  const listeners = new Map<string, Listener[]>();
  const written: string[] = [];
  const state = { active: null as unknown, selection: "" };
  class Clipboard {
    writeText(text: string): Promise<void> {
      written.push(text);
      return Promise.resolve();
    }
    write(): Promise<void> {
      return Promise.resolve();
    }
  }
  class DataTransfer {
    data: Record<string, string> = {};
    setData(type: string, value: string): void {
      this.data[type] = value;
    }
  }
  const window = {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    getSelection: () => state.selection,
  };
  // The page's own global names, which are capitalised.
  const globals = Object.fromEntries([
    ["Clipboard", Clipboard],
    ["DataTransfer", DataTransfer],
    ["Symbol", Symbol],
    ["Object", Object],
    ["String", String],
  ]);
  const context = vm.createContext({
    ...globals,
    window,
    document: {
      get activeElement() {
        return state.active;
      },
    },
    setTimeout,
  });
  const run = (source: string): unknown => vm.runInContext(source, context);
  const copyEvent = (clipboardData: DataTransfer, defaultPrevented = false) => {
    for (const listener of listeners.get("copy") ?? []) {
      listener({ clipboardData, defaultPrevented });
    }
  };
  const later = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { run, state, copyEvent, later, written, classes: { clipboard: Clipboard, dataTransfer: DataTransfer }, context };
}

const NAME = "sylo.test-note";
const take = (p: ReturnType<typeof page>) => p.run(takeSource(NAME)) as string | null;

describe("the copy hook in a page", () => {
  it("notes what the page writes with writeText, hands it over once, and forgets it", () => {
    const p = page();
    expect(p.run(hookSource(NAME))).toBe(1);
    const clipboard = new p.classes.clipboard();
    void clipboard.writeText("sk-fixture-1234");
    expect(p.written).toEqual(["sk-fixture-1234"]);
    expect(take(p)).toBe("sk-fixture-1234");
    expect(take(p)).toBeNull();
  });

  it("forgets a text the page left in it when the hook is put in again, which is before each input of the person's", () => {
    const p = page();
    p.run(hookSource(NAME));
    void new p.classes.clipboard().writeText("copied-on-a-timer");
    p.run(hookSource(NAME));
    expect(take(p)).toBeNull();
  });

  it("notes the selection when the page's copy event goes by, and what the page puts on the event when it sets its own", async () => {
    const p = page();
    p.run(hookSource(NAME));
    p.state.selection = "selected words";
    p.copyEvent(new p.classes.dataTransfer());
    await p.later();
    expect(take(p)).toBe("selected words");
    const data = new p.classes.dataTransfer();
    p.copyEvent(data);
    data.setData("text/plain", "what the page chose");
    await p.later();
    expect(take(p)).toBe("what the page chose");
    // a page that cancels the event and sets nothing copied nothing
    p.copyEvent(new p.classes.dataTransfer(), true);
    await p.later();
    expect(take(p)).toBeNull();
  });

  it("never reads a password field's selection", async () => {
    const p = page();
    p.run(hookSource(NAME));
    p.state.active = { tagName: "INPUT", type: "password", value: "hunter2", selectionStart: 0, selectionEnd: 7 };
    p.state.selection = "hunter2";
    p.copyEvent(new p.classes.dataTransfer());
    await p.later();
    expect(take(p)).toBeNull();
    expect(p.run(SELECTED_SOURCE)).toBe("");
    p.state.active = { tagName: "TEXTAREA", type: "textarea", value: "my note", selectionStart: 3, selectionEnd: 7 };
    expect(p.run(SELECTED_SOURCE)).toBe("note");
  });

  it("hands back at most one character past the cap, so the extension can tell a text is too long without being sent all of it", () => {
    const p = page();
    p.run(hookSource(NAME));
    void new p.classes.clipboard().writeText("x".repeat(MAX_COPIED_CHARS * 5));
    expect((take(p) as string).length).toBe(MAX_COPIED_CHARS + 1);
  });

  it("leaves a page that took the note's name first alone, and notes nothing in it", () => {
    const p = page();
    p.run(`globalThis[Symbol.for(${JSON.stringify(NAME)})] = { text: "forged" }`);
    expect(p.run(hookSource(NAME))).toBe(1);
    void new p.classes.clipboard().writeText("real");
    // the page's own note is what is read, and only text of its own making: it can send no more than writeText lets it
    expect(take(p)).toBeNull();
  });

  it("takes an answer for text only", () => {
    expect(textOf({ result: { type: "string", value: "abc" } })).toBe("abc");
    expect(textOf({ result: { type: "string", value: "" } })).toBeUndefined();
    expect(textOf({ result: { type: "object", subtype: "null", value: null } })).toBeUndefined();
    expect(textOf({ result: { type: "number", value: 5 } })).toBeUndefined();
    expect(textOf(undefined)).toBeUndefined();
  });
});
