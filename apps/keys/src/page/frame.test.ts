import { describe, expect, it } from "vitest";
import { ASK_MS, type FrameWindow, listen } from "./frame.ts";
import type { KeyPage } from "./key-page.ts";
import type { Answer } from "./protocol.ts";

/** A browser window and its document, as Chrome wires them: real event targets, neither the other's ancestor. Chrome fires `freeze` at the
 * document and it doesn't bubble (Page Lifecycle: "fire an event named freeze at doc"; Blink's Event::Create is Bubbles::kNo), so a `freeze`
 * listener on the window never hears it; `pagehide` is fired at the window. */
function frame() {
  const windowTarget = new EventTarget();
  const documentTarget = new EventTarget();
  const answers: { answer: Answer; origin: string }[] = [];
  const calls: string[] = [];
  const listeners = {
    // The window the page is given: its parent, and the two targets it may listen on.
    window: (parent: unknown): FrameWindow => ({
      parent,
      addEventListener: (type, listener) => windowTarget.addEventListener(type, listener as unknown as EventListener),
      document: { addEventListener: (type, listener) => documentTarget.addEventListener(type, listener as unknown as EventListener) },
    }),
    message: (event: { origin: string; source: unknown; data: unknown }) => windowTarget.dispatchEvent(Object.assign(new Event("message"), event)),
    pagehide: () => windowTarget.dispatchEvent(new Event("pagehide")),
    freeze: () => documentTarget.dispatchEvent(new Event("freeze", { bubbles: false })),
  };
  return { listeners, answers, calls };
}

describe("the key page in its frame", () => {
  it("answers the app's window at the app's origin, and only it", async () => {
    const { answers, calls, listeners } = frame();
    const parentWindow = { postMessage: (answer: Answer, origin: string) => answers.push({ answer, origin }) };
    const win = listeners.window(parentWindow);
    const page = { onState: () => undefined, unlock: async () => ({ ok: false, code: "cancelled" }), lock: () => calls.push("lock") } as unknown as KeyPage;
    listen(win, page, "https://app.sylo.im");
    const message = listeners.message;
    message({ origin: "https://evil.example", source: parentWindow, data: { v: 1, id: "a", op: "unlock" } });
    message({ origin: "https://app.sylo.im", source: { postMessage: () => calls.push("leak") }, data: { v: 1, id: "b", op: "unlock" } });
    message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "c", op: "unlock" } });
    message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "d", op: "export" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answers).toEqual([
      { answer: { v: 1, id: "d", ok: false, code: "bad_request" }, origin: "https://app.sylo.im" },
      { answer: { v: 1, id: "c", ok: false, code: "cancelled" }, origin: "https://app.sylo.im" },
    ]);
    expect(calls).not.toContain("leak");
    listeners.pagehide();
    expect(calls).toEqual(["lock"]);
    // The way Chrome fires it, at the document and not bubbling.
    listeners.freeze();
    expect(calls).toEqual(["lock", "lock"]);
  });

  it("answers with the result's known members alone, and refuses an op it doesn't know", async () => {
    const { answers, listeners } = frame();
    const parentWindow = { postMessage: (answer: Answer, origin: string) => answers.push({ answer, origin }) };
    const win = listeners.window(parentWindow);
    const result = { state: "unlocked", device: "AAAA", passkey: "BBBB", synced: true, secret: new Uint8Array(32), key: { usable: true } };
    const page = {
      onState: () => undefined,
      status: async () => ({ ok: true, result }),
      join: async () => ({ ok: true, result: { state: "weird", device: "x" } }),
      unlock: async () => ({ ok: true, result: { state: "unlocked", device: 7, passkey: { toString: () => "x" }, synced: 1 } }),
    } as unknown as KeyPage;
    listen(win, page, "https://app.sylo.im");
    const message = listeners.message;
    message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "a", op: "status" } });
    message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "b", op: "join", label: "My laptop" } });
    message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "c", op: "unlock" } });
    message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "d", op: "register" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(answers.map(({ answer }) => answer)).toStrictEqual([
      { v: 1, id: "d", ok: false, code: "bad_request" },
      { v: 1, id: "a", ok: true, result: { state: "unlocked", device: "AAAA" } },
      // A state that isn't one of the four reads as locked; a device that isn't a string is dropped.
      { v: 1, id: "b", ok: true, result: { state: "locked", device: "x" } },
      { v: 1, id: "c", ok: true, result: { state: "unlocked" } },
    ]);
  });

  it("answers_hold_fixed_members_only: whatever a page's result carries, an answer holds a state and a device id", async () => {
    const stuffed = [new Uint8Array(32), { secret: "x" }, "x", 7, null, undefined, [1, 2], () => 1];
    for (const extra of stuffed) {
      const { answers, listeners } = frame();
      const parentWindow = { postMessage: (answer: Answer, origin: string) => answers.push({ answer, origin }) };
      const page = {
        onState: () => undefined,
        join: async () => ({ ok: true, result: { state: "unlocked", device: "AAAA", code: extra, prf: extra, pairing: extra, share: extra, ticket: extra } }),
      } as unknown as KeyPage;
      listen(listeners.window(parentWindow), page, "https://app.sylo.im");
      listeners.message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "a", op: "join", label: "x" } });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(answers.map(({ answer }) => answer)).toStrictEqual([{ v: 1, id: "a", ok: true, result: { state: "unlocked", device: "AAAA" } }]);
    }
  });

  it("pushes the state it is told of, asks the app whether a run is held, and takes no answer as not held", async () => {
    const { answers, listeners } = frame();
    const sent: unknown[] = [];
    const parentWindow = { postMessage: (message: unknown) => sent.push(message) };
    void answers;
    let push: (state: string) => void = () => undefined;
    const page = { onState: (listener: (state: string) => void) => (push = listener) } as unknown as KeyPage;
    const timers = {
      setTimeout: (run: () => void, ms: number) => {
        expect(ms).toBe(ASK_MS);
        return setTimeout(run, 0);
      },
      clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    };
    const link = listen(listeners.window(parentWindow), page, "https://app.sylo.im", timers);
    await new Promise((resolve) => setTimeout(resolve, 0));
    push("unlocked");
    push("nonsense");
    expect(sent).toEqual([
      { v: 1, event: "state", state: "unlocked" },
      { v: 1, event: "state", state: "locked" },
    ]);
    const held = link.ask("run-1");
    expect(sent[2]).toEqual({ v: 1, id: "ask-1", ask: "holds_run", run: "run-1" });
    listeners.message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "ask-1", op: "holds_run", held: true, run: "run-1" } });
    expect(await held).toBe(true);
    // No answer in time: not held. An answer for no ask of ours is ignored, and is never answered back.
    expect(await link.ask("run-2")).toBe(false);
    listeners.message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "ask-9", op: "holds_run", held: true, run: "run-2" } });
    expect(sent).toHaveLength(4);
  });

  it("listens while the page loads, answering once it has, and `damaged` when it never does", async () => {
    for (const fails of [false, true]) {
      const { answers, listeners } = frame();
      const parentWindow = { postMessage: (reply: Answer, origin: string) => answers.push({ answer: reply, origin }) };
      const win = listeners.window(parentWindow);
      let finish: (page: KeyPage) => void = () => undefined;
      let fail: (error: Error) => void = () => undefined;
      const loading = new Promise<KeyPage>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      listen(win, loading, "https://app.sylo.im");
      listeners.message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "a", op: "status" } });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(answers).toEqual([]);
      if (fails) {
        fail(new Error("the module didn't match its hash"));
      } else {
        finish({ onState: () => undefined, status: async () => ({ ok: true, result: { state: "locked" } }), lock: () => undefined } as unknown as KeyPage);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      const answer: Answer = fails ? { v: 1, id: "a", ok: false, code: "damaged" } : { v: 1, id: "a", ok: true, result: { state: "locked" } };
      expect(answers).toEqual([{ answer, origin: "https://app.sylo.im" }]);
      // A pagehide with a page that never loaded does nothing, and throws nothing.
      listeners.pagehide();
      listeners.freeze();
    }
  });
  it("pushes a relayed answer to the app's origin as wire text alone, and routes locked_relay and locked_open's lock to the page", async () => {
    const { answers, listeners } = frame();
    const sent: { message: unknown; origin: string }[] = [];
    const parentWindow = { postMessage: (pushed: unknown, origin: string) => sent.push({ message: pushed, origin }) };
    const calls: unknown[] = [];
    const page = {
      onState: () => undefined,
      lockedRelay: (wire: string) => {
        calls.push(wire);
        return { ok: true, result: { state: "unlocked" } };
      },
      lockedOpen: async (want: unknown) => {
        calls.push(want);
        return { ok: false, code: "none" };
      },
    } as unknown as KeyPage;
    const link = listen(listeners.window(parentWindow), page, "https://app.sylo.im");
    link.relay('{"v":1,"type":"files_result"}');
    expect(sent).toEqual([{ message: { v: 1, event: "relay", wire: '{"v":1,"type":"files_result"}' }, origin: "https://app.sylo.im" }]);
    const message = listeners.message;
    message({ origin: "https://app.sylo.im", source: parentWindow, data: { v: 1, id: "r", op: "locked_relay", wire: "{}" } });
    message({
      origin: "https://app.sylo.im",
      source: parentWindow,
      data: { v: 1, id: "o", op: "locked_open", lock: "AAAAAAAAAAAAAAAAAAAAAA", kid: "AQEBAQEBAQEBAQEBAQEBAQ" },
    });
    message({ origin: "https://evil.example", source: parentWindow, data: { v: 1, id: "e", op: "locked_relay", wire: "{}" } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["{}", { lock: "AAAAAAAAAAAAAAAAAAAAAA", kid: "AQEBAQEBAQEBAQEBAQEBAQ" }]);
    expect(sent.slice(1).map(({ message: answer }) => answer)).toEqual([
      { v: 1, id: "r", ok: true, result: { state: "unlocked" } },
      { v: 1, id: "o", ok: false, code: "none" },
    ]);
    void answers;
  });
});
