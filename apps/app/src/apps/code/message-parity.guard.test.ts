/**
 * A message in a Remote session is held, replied to, selected and reacted to by the chat's own code, scoped to the session (features/chat/thread-scope): the
 * quote of a reply lands in this session's composer and goes to the program as the chat's quote lines, never into Chat's store; a take of the microphone is
 * only written down into the field, never sent to your Sylo as a voice message; nothing of the session's reaches the chat.
 */
import { describe, expect, it, vi } from "vitest";

// Chat's store and the side-chat list are stood in for: only the reference's and Select's own rules run, and Chat's own store is the one thing that must stay empty
vi.mock("@/features/sidechats/store", () => ({ useSideChats: { getState: () => ({ current: null }) } }));
vi.mock("@/features/chat/store", async () => {
  const { create } = await import("zustand");
  return {
    useChat: create<{ reference: unknown; selecting: string | null; setReference: (r: unknown) => void }>()((set) => ({
      reference: null,
      selecting: null,
      setReference: (reference) => set({ reference }),
    })),
  };
});

const { chatDraft } = await import("@/features/chat/draft");
const { clearReference, setReference } = await import("@/features/chat/reference-actions");
const { referenceQuote } = await import("@/features/chat/reference");
const { replyInput, withReply } = await import("@/features/chat/reply");
const { useChat } = await import("@/features/chat/store");
const { createThreadStore, draftOf } = await import("./data/scopeStore");
const { isKeptWords, KEEP_REACTIONS, withReaction } = await import("./words");

import { filePathOf } from "../../../test-support/file-path";
import type { RunWords } from "./words";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const thread = read("./thread/ThreadView.tsx");
const messages = read("../../features/chat/Messages.tsx");
const menu = read("../../features/chat/MessageMenu.tsx");
const composer = read("../../features/chat/Composer.tsx");
const portSend = read("../../features/chat/port-send.ts");
const bar = read("../../features/voice/VoiceRecorderBar.tsx");
const take = read("../../features/voice/use-voice-take.ts");

describe("a reply in a Remote session", () => {
  it("makes its reference in the session's own store and draft, and leaves Chat's alone", () => {
    const store = createThreadStore([]);
    const draft = draftOf("parity-a");
    const input = replyInput({ id: "3-0", who: "sylo", text: "Found it. flushQueue sends a row and clears it afterwards" });
    expect(input).not.toBeNull();
    if (input === null) return;
    const made = setReference(input, { store, chat: "parity-a", draft });
    expect(store.getState().reference).toEqual(made);
    expect(made.chat).toBe("parity-a");
    expect(useChat.getState().reference).toBeNull();
    clearReference({ store, chat: "parity-a", draft });
    expect(store.getState().reference).toBeNull();
  });

  it("goes to the program as the chat's quote lines above the person's words, once the quote is taken off the composer", () => {
    const store = createThreadStore([]);
    const input = replyInput({ id: "3-0", who: "sylo", text: "Found it. flushQueue sends a row" });
    if (input === null) throw new Error("no quote");
    setReference(input, { store, chat: "parity-b" });
    const about = store.getState().reference;
    expect(about).not.toBeNull();
    if (about === null) return;
    expect(withReply("Which test?", referenceQuote(about))).toBe("> Found it. flushQueue sends a row\n\nWhich test?");
    // the composer's send reads the reference from the thread's store and drops it with the send, and hands the thread both the words and the person's own
    // (pictures with no words are about nothing: as in the main chat, the reference goes with words only)
    expect(portSend).toMatch(/const about = typed === "" \? null : o\.reference\.get\(\);/);
    expect(portSend).toMatch(/const text = about \? withReply\(typed, referenceQuote\(about\)\) : typed;/);
    expect(portSend).toMatch(/o\.port\.send\(text, typed\)/);
    expect(composer).toMatch(
      /reference: \{ get: \(\) => threadStore\.getState\(\)\.reference, clear: \(\) => threadStore\.getState\(\)\.setReference\(null\) \}/,
    );
    expect(composer).toContain("<ComposerReference name={name} />");
    expect(composer).not.toMatch(/port \? null : <ComposerReference/);
    // a send that was not taken stays in the thread as the person's own bubble with its try again (the words with the quote lines are what it sends again), and
    // nothing is put back in the field to be sent twice
    expect(read("./CodeComposer.tsx")).toMatch(/\(words: string, _typed: string, attachments\?: readonly AttachmentRef\[\], uploading\?: Uploading\)/);
    expect(thread).not.toContain("draft.set(");
  });

  it("never falls back to Chat's store or composer when a thread's scope leaves its key out", () => {
    const messageThread = read("../../features/chat/message-thread.ts");
    expect(messageThread).toMatch(/reference: \(\) => \(isChat \? undefined : \{ store: scope\.store, chat: scope\.chat \?\? "thread"/);
    expect(messageThread).toMatch(/focus: scope\.focusComposer \?\? \(isChat \? bumpComposerFocus : nothing\)/);
    // the screens that start a session or list its tasks only read their rows: nothing there is held
    for (const file of [read("./NewThread.tsx"), read("./TaskTranscript.tsx")]) expect(file).toMatch(/can: \{ hold: false, report: false, remove: false \}/);
    // a reference made through a scope with no key lands in that thread's store
    const store = createThreadStore([]);
    const input = replyInput({ id: "first", who: "you", text: "Fix the sync bug" });
    if (input === null) throw new Error("no quote");
    setReference(input, { store, chat: "thread" });
    expect(store.getState().reference?.label).toBe("Fix the sync bug");
    expect(useChat.getState().reference).toBeNull();
  });

  it("keeps Select in the session's own store", () => {
    const store = createThreadStore([]);
    store.getState().setSelecting("3-0", { x: 1, y: 2 }, { x: 3, y: 4 });
    expect(store.getState().selecting).toBe("3-0");
    expect(store.getState().selectAt).toEqual({ x: 1, y: 2 });
    expect(useChat.getState().selecting).toBeNull();
    store.getState().setSelecting(null);
    expect(store.getState().selecting).toBeNull();
    expect(store.getState().selectAt).toBeNull();
  });

  it("is held, swiped, selected and reacted to through the thread's scope, not through Chat's store", () => {
    for (const file of [messages, menu]) expect(file).not.toMatch(/useChat\.getState\(\)/);
    expect(messages).not.toMatch(/\bplain\b.*useThreadScope|useThreadScope\(\);\s*\n.*\bplain\b/);
    expect(menu).toMatch(/thread\.store\.getState\(\)\.react\(/);
    expect(thread).toMatch(/can: \{ hold: true, report: false, remove: false \}/);
    expect(thread).toMatch(/agent: programLabel,\s*chat: sessionKey,/);
    // the report goes to your Sylo's makers about a reply of your Sylo's, and a delete is of its record: neither is offered on a program's words
    expect(menu).toMatch(/message\.reportable && \(thread\?\.can\.report \?\? true\)/);
    expect(menu).toMatch(/thread\?\.can\.remove === false \? \[\] : deleteItems/);
  });
});

describe("a reaction in a Remote session", () => {
  it("is kept on this device for the session, taken back with null, and bounded", () => {
    const one = withReaction(undefined, "3-0", "👍");
    expect(one).toEqual({ "3-0": "👍" });
    expect(withReaction(one, "3-0", null)).toEqual({});
    expect(withReaction(one, "3-0", "❤️")).toEqual({ "3-0": "❤️" });
    let many: Record<string, string> = {};
    for (let i = 0; i < KEEP_REACTIONS + 10; i += 1) many = withReaction(many, `k${i}`, "👍");
    expect(Object.keys(many)).toHaveLength(KEEP_REACTIONS);
    expect(many[`k${KEEP_REACTIONS + 9}`]).toBe("👍");
  });

  it("is read back from the sealed cache only when it is a map of words", () => {
    const run: RunWords = { host: "h", first: undefined, sent: [], markers: [], reacted: { "3-0": "👍" }, at: 1 };
    expect(isKeptWords({ v: 1, runs: { a: run } })).toBe(true);
    expect(isKeptWords({ v: 1, runs: { a: { ...run, reacted: { "3-0": 5 } } } })).toBe(false);
    expect(isKeptWords({ v: 1, runs: { a: { host: "h", sent: [], markers: [], at: 1 } } })).toBe(true);
  });

  it("goes nowhere: the thread's store takes a reaction without error, and Chat's react is never reached", () => {
    // the one thread builds its own store and never reads Chat's: a reaction pressed here cannot reach Chat's react (the thread keeps none yet: its store's `react` is a no-op)
    expect(thread).toContain("createThreadStore(");
    expect(thread).not.toMatch(/useChat\b/);
    const store = createThreadStore([]);
    expect(() => store.getState().react("3-0", "👍")).not.toThrow();
  });
});

describe("the microphone in a Remote session's composer", () => {
  it("writes the take into the field and has no way to send it as a voice message", () => {
    expect(composer).toMatch(/dictation=\{!!port\}/);
    expect(take).toMatch(/if \(!dictating\.current\) sendTake\(take\)/);
    expect(bar).toMatch(/dictation \? \(stopped \? controller\.writeAgain\(\) : controller\.stop\(\)\) : controller\.send\(\)/);
    expect(chatDraft.get()).toBe("");
  });
});
