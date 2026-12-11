import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatStore } from "@/core/chat/store";

// the call link reaches the screens and the media stack; none of it is needed to see what the link copies
vi.mock("../chat/browser/live/peer", () => ({ viewPeer: {} }));
vi.mock("../chat/live-chat", () => ({ answerLive: () => undefined }));
vi.mock("./listen-audio", () => ({ playListen: () => undefined }));

const CALL = { call: { callId: "c1", status: "ringing", at: 1 } };

/** A chat holding one call, which says so to whoever listens. */
function chatWith() {
  const heard: ((event: { kind: string }) => void)[] = [];
  const chat = {
    calls: new Map<string, unknown>(),
    onCalls: (listener: (event: { kind: string }) => void) => {
      heard.push(listener);
      return () => undefined;
    },
  };
  return {
    chat: chat as unknown as ChatStore,
    // the server sends a call frame
    frame: () => {
      chat.calls.set("c1", CALL);
      for (const listener of heard) listener({ kind: "call" });
    },
  };
}

async function link(store: string | undefined) {
  vi.stubEnv("EXPO_PUBLIC_SYLO_STORE", store);
  vi.resetModules();
  const { linkCalls } = await import("./link");
  const { useCall } = await import("./store");
  return { linkCalls, useCall };
}

afterEach(() => vi.unstubAllEnvs());

describe("linkCalls", () => {
  it("copies a call frame into the call store in a build that is not for a store", async () => {
    const { linkCalls, useCall } = await link(undefined);
    const { chat, frame } = chatWith();
    const changed = vi.fn();
    const unlink = linkCalls(chat, changed);
    frame();
    expect(Object.keys(useCall.getState().calls)).toEqual(["c1"]);
    expect(changed).toHaveBeenCalled();
    unlink();
    expect(Object.keys(useCall.getState().calls)).toEqual([]);
  });

  it("copies a call frame in a store build as in any other", async () => {
    const { linkCalls, useCall } = await link("1");
    const { chat, frame } = chatWith();
    const unlink = linkCalls(chat, () => undefined);
    frame();
    expect(Object.keys(useCall.getState().calls)).toEqual(["c1"]);
    unlink();
  });

  it("takes an answer only for the question it is for: another question in its place, or none, and nothing is sent", async () => {
    const { linkCalls, useCall } = await link(undefined);
    const sent: { words: string; to: object }[] = [];
    const held = {
      call: { callId: "c1", state: "asking", at: 1, thread: "t1", ask: { id: 7, cardId: "card-7", question: "When?", options: [], until: 9 } },
      lines: [],
    };
    const chat = {
      calls: new Map<string, unknown>([["c1", held]]),
      onCalls: () => () => undefined,
      getSnapshot: () => ({ cards: [] }),
      send: (words: string, to: object) => void sent.push({ words, to }),
    };
    const unlink = linkCalls(chat as unknown as ChatStore, () => undefined);
    // an answer typed for question 6 (one that has closed) or for question 8 (not yet asked) is not an answer to 7
    expect(useCall.getState().answer("c1", { ask: 6, words: "Thursday" })).toBe(false);
    expect(useCall.getState().answer("c1", { ask: 8, words: "Thursday" })).toBe(false);
    expect(sent).toEqual([]);
    expect(useCall.getState().answer("c1", { ask: 7, words: "Thursday" })).toBe(true);
    expect(sent).toEqual([{ words: "Thursday", to: { thread: "t1" } }]);
    // the question is gone: nothing to answer, and the caller is told so it can keep the words
    chat.calls.set("c1", { call: { callId: "c1", state: "live", at: 1 }, lines: [] });
    expect(useCall.getState().answer("c1", { ask: 7, words: "Friday" })).toBe(false);
    expect(sent).toHaveLength(1);
    unlink();
  });
});
