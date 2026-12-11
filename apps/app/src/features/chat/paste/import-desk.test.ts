// A paste on its way as a source: the local bubble's states, the refusals, the try again, and what is held.

import { HISTORY_PARTS_A_MINUTE } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import { HISTORY_WINDOW, HISTORY_WINDOW_MS, ImportDesk, type ImportPorts, madeWords } from "./import-desk";

const TEXT = "My sister Ana lives in Porto.\nMy dog Biscuit is a spaniel.\nI am allergic to penicillin.";

function desk(more: Partial<ImportPorts> = {}) {
  const sent: { importId: string; text: string; from: string; recognised: string }[] = [];
  let ids = 0;
  const ports: ImportPorts = {
    now: () => 1000,
    newId: () => `imp-${++ids}`,
    thread: () => null,
    takes: () => true,
    connecting: () => false,
    wait: async () => undefined,
    send: (importId, paste) => {
      sent.push({ importId, ...paste });
      return true;
    },
    ...more,
  };
  return { desk: new ImportDesk(ports), sent };
}

describe("start", () => {
  test("hands the words to the session under a new import and shows a bubble with the row id the message will have", () => {
    const { desk: d, sent } = desk();
    expect(d.start(TEXT, "claude", "sure", "chat")).toBe("taken");
    expect(sent).toEqual([{ importId: "imp-1", text: TEXT, from: "claude", recognised: "sure" }]);
    expect(d.getState().imports[0]).toMatchObject({ id: "p:imp-1", status: "sending", lines: 3, parts: 1, received: 0, thread: null });
  });
  test("white space alone is no paste", () => {
    const { desk: d, sent } = desk();
    expect(d.start("  \n ", "claude", "sure", "chat")).toBe("message");
    expect(sent).toEqual([]);
    expect(d.getState().imports).toEqual([]);
  });
  test("more than 1 MB is turned away in words and nothing is sent", () => {
    const { desk: d, sent } = desk();
    expect(d.start("My word is long. ".repeat(80_000), "claude", "sure", "chat")).toBe("taken");
    expect(sent).toEqual([]);
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "too_large", again: false });
  });
  test("a session that would send nothing leaves no bubble and the words with the caller", () => {
    const { desk: d } = desk({ send: () => false });
    expect(d.start(TEXT, "claude", "sure", "chat")).toBe("busy");
    expect(d.getState().imports).toEqual([]);
  });
  test("a paste in a side chat stands in that chat", () => {
    const { desk: d } = desk({ thread: () => "side-1" });
    d.start(TEXT, "gemini", "asked", "chat");
    expect(d.inChat("side-1")).toHaveLength(1);
    expect(d.inChat(null)).toHaveLength(0);
  });
  test("the Import screen's paste is not a chat's bubble", () => {
    const { desk: d } = desk();
    d.start(TEXT, "file", "asked", "screen");
    expect(d.inChat(null)).toHaveLength(0);
    expect(d.onScreen()?.importId).toBe("imp-1");
  });
  test("a long paste counts its parts", () => {
    const { desk: d } = desk();
    d.start("I like tea.\n".repeat(5000), "chatgpt", "sure", "chat");
    expect(d.getState().imports[0]?.parts).toBe(4);
  });
});

describe("hear", () => {
  test("counts the parts your Sylo holds, and is made when it names the source", () => {
    const { desk: d } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "done", import: "imp-1", part: 1, received: 1 });
    expect(d.getState().imports[0]).toMatchObject({ status: "sending", received: 1 });
    d.hear({ outcome: "done", import: "imp-1", part: 2, received: 2, source: "src123" });
    expect(d.getState().imports[0]).toMatchObject({ status: "made", source: "src123", again: false });
  });
  test("a refusal says why, and a later part's answer does not mend it", () => {
    const { desk: d } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 });
    d.hear({ outcome: "done", import: "imp-1", part: 2, received: 1 });
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "busy", again: true });
  });
  test("a new import turned away while a history is held says which, and only for the codes that mean another is being read", () => {
    const { desk: d } = desk({ holding: () => "stopped" });
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 });
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "busy", holding: "stopped" });
    d.dismiss("imp-1");
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "full", import: "imp-2", part: 1 });
    expect(d.getState().imports.at(-1)?.holding).toBeUndefined();
  });
  test("a part that never got an answer is a refusal of its own", () => {
    const { desk: d } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "unknown", import: "imp-1", part: 1 });
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "unknown" });
  });
  test("a code that waits on the person holds no words", () => {
    const { desk: d, sent } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "unavailable", import: "imp-1", part: 1 });
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", again: false });
    d.again("imp-1");
    expect(sent).toHaveLength(1);
  });
  test("an answer for another device's paste, or for one not shown, changes nothing", () => {
    const { desk: d } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    const before = d.getState();
    d.hear({ outcome: "done", import: "someone-else", received: 1 });
    d.hear({ outcome: "done", received: 1 });
    expect(d.getState()).toBe(before);
  });
});

describe("again", () => {
  test("sends the same paste under the same import", () => {
    const { desk: d, sent } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 });
    d.again("imp-1");
    expect(sent.map((each) => each.importId)).toEqual(["imp-1", "imp-1"]);
    expect(sent[1]?.text).toBe(TEXT);
    expect(d.getState().imports[0]).toMatchObject({ status: "sending", received: 0 });
  });
  test("a send that cannot go is told as a refusal", () => {
    let calls = 0;
    const { desk: d } = desk({ send: () => ++calls === 1 });
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 });
    d.again("imp-1");
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "offline" });
  });
});

describe("what is held", () => {
  test("nothing once the source is made", () => {
    const { desk: d, sent } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "done", import: "imp-1", part: 1, received: 1, source: "src123" });
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 });
    d.again("imp-1");
    expect(sent).toHaveLength(1);
  });
  test("nothing once the person lets the refusal go, or the chat is left", () => {
    const { desk: d, sent } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 });
    d.dismiss("imp-1");
    d.again("imp-1");
    expect(d.getState().imports).toEqual([]);
    expect(sent).toHaveLength(1);
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "refused", code: "busy", import: "imp-2", part: 1 });
    d.reset();
    d.again("imp-2");
    expect(sent).toHaveLength(2);
  });
});

describe("settle", () => {
  test("a main-chat bubble goes once the message your Sylo wrote has its row", () => {
    const { desk: d } = desk();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "done", import: "imp-1", part: 1, received: 1, source: "src123" });
    expect(d.settle(new Set(["p:other"]))).toBe(false);
    expect(d.settle(new Set(["p:imp-1"]))).toBe(true);
    expect(d.getState().imports).toEqual([]);
  });
  test("a side chat's bubble stays: the message landed in the main chat", () => {
    const { desk: d } = desk({ thread: () => "side-1" });
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "done", import: "imp-1", part: 1, received: 1, source: "src123" });
    expect(d.settle(new Set(["p:imp-1"]))).toBe(false);
    expect(d.inChat("side-1")).toHaveLength(1);
  });
  test("the Import screen's progress stays until the person is done with it", () => {
    const { desk: d } = desk();
    d.start(TEXT, "file", "asked", "screen");
    d.hear({ outcome: "done", import: "imp-1", part: 1, received: 1, source: "src123" });
    expect(d.settle(new Set(["p:imp-1"]))).toBe(false);
  });
});

test("madeWords is the message's own fixed copy", () => {
  expect(madeWords({ from: "chatgpt", lines: 148 })).toBe("Pasted 148 lines from ChatGPT");
  expect(madeWords({ from: "unknown", lines: 1 })).toBe("Pasted 1 line");
});

describe("steps for the app's log", () => {
  function stepping() {
    const steps: { step: string; counts: Readonly<Record<string, number | string>> }[] = [];
    return { steps, ...desk({ step: (step, counts) => void steps.push({ step, counts }) }) };
  }

  test("tell a code and counts at each step, and never the words", () => {
    const { steps, desk: d } = stepping();
    d.start(TEXT, "claude", "sure", "chat");
    d.hear({ outcome: "done", import: "imp-1", part: 1, received: 1 });
    d.hear({ outcome: "done", import: "imp-1", part: 2, received: 2, source: "src123" });
    expect(steps).toEqual([
      { step: "start", counts: { lines: 3, parts: 1, surface: "chat" } },
      { step: "part_done", counts: { received: 1, parts: 1 } },
      { step: "made", counts: { received: 2, parts: 1 } },
    ]);
    expect(JSON.stringify(steps)).not.toContain("Ana");
  });

  test("tell a refusal, a try again, a paste that is too large and one the session would not take", () => {
    const { steps, desk: d } = stepping();
    d.start("My word is long. ".repeat(80_000), "claude", "sure", "chat");
    d.start(TEXT, "claude", "sure", "screen");
    d.hear({ outcome: "refused", code: "busy", import: "imp-2", part: 1 });
    d.again("imp-2");
    expect(steps.map((each) => each.step)).toEqual(["refused", "start", "refused", "again"]);
    expect(steps[0]?.counts).toMatchObject({ code: "too_large" });
    expect(steps[2]?.counts).toMatchObject({ code: "busy" });
  });

  test("tell a send the session would not take", () => {
    const steps: string[] = [];
    const { desk: d } = desk({ send: () => false, step: (step) => void steps.push(step) });
    expect(d.start(TEXT, "claude", "sure", "chat")).toBe("busy");
    expect(steps).toEqual(["busy"]);
  });
});

describe("ready", () => {
  test("takes at once on a connection that takes pastes", async () => {
    const { desk: d } = desk();
    expect(await d.ready()).toBe("takes");
  });
  test("says older when there is no connection to wait for, or an open one that does not take pastes", async () => {
    const { desk: d } = desk({ takes: () => false, connecting: () => false });
    expect(await d.ready()).toBe("older");
  });
  test("waits for a connection that is coming back, and takes once it is open", async () => {
    let looks = 0;
    const open = () => looks >= 3;
    const { desk: d } = desk({ takes: open, connecting: () => !open(), wait: async () => void (looks += 1) });
    expect(await d.ready()).toBe("takes");
    expect(looks).toBe(3);
  });
  test("a connection that comes back without taking pastes is an older one", async () => {
    let looks = 0;
    const { desk: d } = desk({ takes: () => false, connecting: () => looks < 2, wait: async () => void (looks += 1) });
    expect(await d.ready()).toBe("older");
  });
  test("gives up on a connection that never comes back, as away, and never as older", async () => {
    let looks = 0;
    const { desk: d } = desk({ takes: () => false, connecting: () => true, wait: async () => void (looks += 1) });
    expect(await d.ready()).toBe("away");
    expect(looks).toBe(40);
  });
});

// A deep import's history: a body of megabytes in up to 1,200 parts, sent as a history in windows so no minute holds more parts than your Sylo takes
describe("a history", () => {
  // about 9 MB in 563 parts: more than one window of parts
  const BODY = `${"a".repeat(999)}\n`.repeat(9000);
  function history(more: Partial<ImportPorts> = {}) {
    const sent: { importId: string; history?: true; window?: { first: number; count: number } }[] = [];
    const waits: number[] = [];
    let ids = 0;
    const gate = { open: true };
    const d = new ImportDesk({
      now: () => 1000,
      newId: () => `imp-${++ids}`,
      thread: () => null,
      takes: () => true,
      takesHistory: () => true,
      connecting: () => false,
      wait: async (ms) => {
        waits.push(ms);
        await Promise.resolve();
      },
      send: (importId, paste) => {
        sent.push({ importId, ...(paste.history ? { history: true as const } : {}), ...(paste.window ? { window: paste.window } : {}) });
        return gate.open;
      },
      ...more,
    });
    return { d, sent, waits, gate };
  }
  const settle = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };

  test("is sent as a history, whole, in windows a minute apart, the first at once", async () => {
    const { d, sent, waits } = history();
    expect(d.startHistory(BODY, "chatgpt", "sure")).toBe("taken");
    const entry = d.getState().imports[0];
    expect(entry).toMatchObject({ full: true, status: "sending", surface: "screen", lines: 8999 });
    expect(entry?.parts).toBeGreaterThan(HISTORY_WINDOW);
    expect(sent).toEqual([{ importId: "imp-1", history: true, window: { first: 1, count: HISTORY_WINDOW } }]);
    await settle();
    // the rest follows the minute after, the parts that are left and no more
    expect(waits).toEqual([HISTORY_WINDOW_MS]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual({ importId: "imp-1", history: true, window: { first: HISTORY_WINDOW + 1, count: (entry?.parts ?? 0) - HISTORY_WINDOW } });
  });

  test("never sends a window of more parts than your Sylo takes a minute", async () => {
    const { d, sent } = history();
    d.startHistory(BODY, "chatgpt", "sure");
    await settle();
    for (const each of sent) expect(each.window?.count ?? 0).toBeLessThan(HISTORY_PARTS_A_MINUTE);
  });

  test("a refusal stops the windows that were to follow", async () => {
    const { d, sent } = history({ wait: async () => (d2.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 }), undefined) });
    const d2 = d;
    d.startHistory(BODY, "chatgpt", "sure");
    await settle();
    expect(sent).toHaveLength(1);
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "busy", again: true });
  });

  test("a try again sends it from the first window, under the same import", async () => {
    const { d, sent } = history();
    d.startHistory(BODY, "chatgpt", "sure");
    await settle();
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 3 });
    d.again("imp-1");
    expect(sent.at(-1)).toEqual({ importId: "imp-1", history: true, window: { first: 1, count: HISTORY_WINDOW } });
  });

  test("a window that cannot go is the refusal of the import", async () => {
    const { d, gate } = history();
    d.startHistory(BODY, "chatgpt", "sure");
    gate.open = false;
    await settle();
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "offline" });
  });

  test("on a connection that did not say history_import nothing is sent and nothing is shown", () => {
    const { d, sent } = history({ takesHistory: () => false });
    expect(d.startHistory(BODY, "chatgpt", "sure")).toBe("older");
    expect(sent).toEqual([]);
    expect(d.getState().imports).toEqual([]);
  });

  test("waits for a connection on its way back, and says older when it is open without the capability", async () => {
    let open = false;
    const { d } = history({ takesHistory: () => open, connecting: () => !open, wait: async () => void (open = true) });
    expect(await d.ready(true)).toBe("takes");
    const { d: old } = history({ takesHistory: () => false, connecting: () => false });
    expect(await old.ready(true)).toBe("older");
  });

  test("a history over 16 MiB is turned away in words and nothing is sent", () => {
    const { d, sent } = history();
    expect(d.startHistory("a\n".repeat(9_000_000), "chatgpt", "sure")).toBe("taken");
    expect(sent).toEqual([]);
    expect(d.getState().imports[0]).toMatchObject({ status: "refused", code: "too_large" });
  });

  test("a paste still goes as a paste: one send, no history, no window", () => {
    const { d, sent } = history();
    d.start("I like tea.\n".repeat(5000), "chatgpt", "sure", "chat");
    expect(sent).toEqual([{ importId: "imp-1" }]);
  });
});

// The other side's answers (capability history_replies): the body with them goes only where the connection says your Sylo keeps them
describe("a history with the other side's answers", () => {
  const PLAIN = '{"history":1,"from":"chatgpt","messages":1,"conversations":1}\n{"c":0,"at":1,"t":"Where should we eat?"}\n';
  const ANSWERED = '{"history":1,"from":"chatgpt","messages":1,"conversations":1}\n{"c":0,"at":1,"t":"Where should we eat?","a":"Try Roscioli."}\n';
  function answering(replies: { on: boolean }) {
    const texts: string[] = [];
    let ids = 0;
    const d = new ImportDesk({
      now: () => 1000,
      newId: () => `imp-${++ids}`,
      thread: () => null,
      takes: () => true,
      takesHistory: () => true,
      takesHistoryReplies: () => replies.on,
      connecting: () => false,
      wait: async () => undefined,
      send: (_importId, paste) => {
        texts.push(paste.text);
        return true;
      },
    });
    return { d, texts };
  }

  test("sends the body with answers where the connection said history_replies, and the plain one where it did not", () => {
    // Break: answers sent to a Sylo whose parse refuses them, or never sent to one that keeps them.
    const on = answering({ on: true });
    expect(on.d.startHistory(PLAIN, "chatgpt", "sure", ANSWERED)).toBe("taken");
    expect(on.texts).toEqual([ANSWERED]);
    const off = answering({ on: false });
    expect(off.d.startHistory(PLAIN, "chatgpt", "sure", ANSWERED)).toBe("taken");
    expect(off.texts).toEqual([PLAIN]);
  });

  test("a try again sends the body it started with, though the connection's answer changed between", () => {
    // Break: a try again mixing parts of the plain body into an import begun with answers (or the other way), under one import id.
    const replies = { on: true };
    const { d, texts } = answering(replies);
    d.startHistory(PLAIN, "chatgpt", "sure", ANSWERED);
    d.hear({ outcome: "refused", code: "busy", import: "imp-1", part: 1 });
    replies.on = false;
    d.again("imp-1");
    expect(texts).toEqual([ANSWERED, ANSWERED]);
  });
});
