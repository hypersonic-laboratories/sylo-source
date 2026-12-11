import type { CustomWord } from "@sylo/protocol/client/voice";
import { describe, expect, it } from "vitest";

import { LiveWords, type WordsLink } from "./live";

type Snap = ReturnType<WordsLink["getSnapshot"]>;

/** A chat that holds what the tests set, and tells its listeners when they change it. */
function fakeChat(start: { profile?: boolean; open?: boolean; takesVoice?: boolean; words?: readonly CustomWord[]; accepts?: boolean } = {}) {
  const listeners = new Set<() => void>();
  const chat = {
    profile: start.profile ?? true,
    open: start.open ?? true,
    takesVoice: start.takesVoice ?? true,
    words: start.words ?? ([] as readonly CustomWord[]),
    accepts: start.accepts ?? true,
    sent: [] as (readonly CustomWord[])[],
    status: { kind: "open" } as unknown,
    change() {
      for (const each of [...listeners]) each();
    },
  };
  const link: WordsLink = {
    get words() {
      return chat.words;
    },
    get takesVoice() {
      return chat.takesVoice;
    },
    setWords(words) {
      if (!chat.accepts) return false;
      chat.sent.push(words);
      return true;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => ({ isOpen: chat.open, status: chat.status, profile: chat.profile ? {} : undefined }) as unknown as Snap,
  };
  return { chat, link };
}

describe("LiveWords", () => {
  it("is loading until it is linked, and again once it isn't", () => {
    const words = new LiveWords();
    expect(words.getState()).toMatchObject({ status: "loading", editable: false });
    const { link } = fakeChat({ words: [{ word: "Sylo" }] });
    words.link(link);
    expect(words.getState()).toMatchObject({ status: "ready", editable: true, waiting: false, words: [{ word: "Sylo" }] });
    words.unlink(link);
    expect(words.getState()).toMatchObject({ status: "loading", editable: false, words: [] });
  });

  it("waits for the profile before it shows a list", () => {
    const { chat, link } = fakeChat({ profile: false });
    const words = new LiveWords();
    words.link(link);
    expect(words.getState().status).toBe("loading");
    chat.profile = true;
    chat.words = [{ word: "Zed" }];
    chat.change();
    expect(words.getState()).toMatchObject({ status: "ready", words: [{ word: "Zed" }] });
  });

  it("draws a saved list at once and marks it waiting until the profile shows it", () => {
    const { chat, link } = fakeChat({ words: [{ word: "Sylo" }] });
    const words = new LiveWords();
    words.link(link);
    const next = [{ word: "Sylo" }, { word: "Mepedia", heard: ["me pedia"] }];
    expect(words.save(next)).toBe(true);
    expect(chat.sent).toEqual([next]);
    expect(words.getState()).toMatchObject({ waiting: true, words: next });
    chat.words = next;
    chat.change();
    expect(words.getState()).toMatchObject({ waiting: false, words: next });
  });

  it("goes on drawing a saved list while the profile still shows the old one", () => {
    const { chat, link } = fakeChat({ words: [] });
    const words = new LiveWords();
    words.link(link);
    words.save([{ word: "Sylo" }]);
    chat.change();
    expect(words.getState()).toMatchObject({ waiting: true, words: [{ word: "Sylo" }] });
  });

  it("notifies only when something drawn changed", () => {
    const { chat, link } = fakeChat({ words: [{ word: "Sylo" }] });
    const words = new LiveWords();
    words.link(link);
    let told = 0;
    words.subscribe(() => told++);
    chat.words = [{ word: "Sylo" }];
    chat.change();
    expect(told).toBe(0);
    chat.words = [{ word: "Zed" }];
    chat.change();
    expect(told).toBe(1);
  });

  it("refuses to save what the session won't take", () => {
    const { link } = fakeChat({ accepts: false });
    const words = new LiveWords();
    words.link(link);
    expect(words.save([{ word: "Sylo" }])).toBe(false);
    expect(words.getState().waiting).toBe(false);
  });

  it("is older where the connection is open and doesn't take voice, and takes no change", () => {
    const { chat, link } = fakeChat({ takesVoice: false });
    const words = new LiveWords();
    words.link(link);
    expect(words.getState()).toMatchObject({ status: "older", editable: false, words: [] });
    expect(words.save([{ word: "Sylo" }])).toBe(false);
    expect(chat.sent).toEqual([]);
  });

  it("keeps a known list editable while offline, and says so", () => {
    const { chat, link } = fakeChat({ open: false, words: [{ word: "Sylo" }] });
    chat.status = { kind: "retrying", attempt: 4 };
    const words = new LiveWords();
    words.link(link);
    expect(words.getState()).toMatchObject({ status: "offline", editable: true, words: [{ word: "Sylo" }] });
  });

  it("is offline with nothing to show when it never read a list", () => {
    const { chat, link } = fakeChat({ open: false, profile: false });
    chat.status = { kind: "no_credentials" };
    const words = new LiveWords();
    words.link(link);
    expect(words.getState()).toMatchObject({ status: "offline", editable: false, words: [] });
  });

  it("lets go of a saved list when the chat goes", () => {
    const { link } = fakeChat();
    const words = new LiveWords();
    words.link(link);
    words.save([{ word: "Sylo" }]);
    words.unlink(link);
    words.link(link);
    expect(words.getState().waiting).toBe(false);
  });
});
