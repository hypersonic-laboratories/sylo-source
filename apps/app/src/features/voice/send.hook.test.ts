/**
 * Whether a take can be written down, as the mic reads it (`useTranscribesVoice`), in a headless React root. A page opened straight on Remote draws the composer before
 * the chat links and before your Sylo's welcome says it writes takes down: the mic must appear when either comes, with no remount, and go when it stops.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCache } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";
import type { ChatStore as CoreChat } from "@/core/chat/store";
import { attach, endLive } from "@/features/chat/live-chat";
import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { useVoiceKept, VOICE_SLOT } from "./kept";
import { takeWriter, useTranscribesVoice } from "./send";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// the take desk and the pretend writer draw on the native modules; the reader under test uses neither
vi.mock("./link", () => ({ transcripts: { write: () => {} }, voiceDesk: { add: () => {} } }));
vi.mock("./pretend", () => ({ pretendTake: () => {}, pretendWrite: () => {} }));

/** A chat whose welcome can come after it is linked: `transcribesVoice` is read live, and a change tells the subscribers as the store does. */
function fakeChat(writes: boolean, welcomed = true) {
  const listeners = new Set<() => void>();
  const chat = {
    transcribesVoice: writes,
    // a welcome has come on this run (`serverMinor`), over a connection that is open
    serverMinor: welcomed ? 80 : (undefined as number | undefined),
    online: welcomed,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    chat: chat as unknown as CoreChat,
    listeners,
    set: (next: boolean) => {
      chat.transcribesVoice = next;
      chat.serverMinor = 80;
      chat.online = true;
      for (const listener of [...listeners]) listener();
    },
  };
}

let root: HookRoot;
const seen: boolean[] = [];
function Mic() {
  seen.push(useTranscribesVoice());
  return null;
}
const shown = () => seen[seen.length - 1];

beforeEach(() => {
  seen.length = 0;
  useVoiceKept.getState().clear();
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  endLive();
  useVoiceKept.getState().clear();
  closeCache({ wipe: true });
});

describe("the mic's reader", () => {
  it("hides the mic with nothing linked, shows it when the chat links after the first render, and follows the welcome's word with no remount", () => {
    root.render(createElement(Mic));
    expect(shown()).toBe(false);
    const live = fakeChat(true);
    attach(live.chat, () => {}, "user-1");
    root.flush();
    expect(shown()).toBe(true);
    live.set(false);
    root.flush();
    expect(shown()).toBe(false);
    live.set(true);
    root.flush();
    expect(shown()).toBe(true);
  });

  it("shows the mic when the chat links before the welcome says it writes takes down, and follows a chat that replaces it", () => {
    root.render(createElement(Mic));
    const first = fakeChat(false);
    attach(first.chat, () => {}, "user-1");
    root.flush();
    expect(shown()).toBe(false);
    first.set(true);
    root.flush();
    expect(shown()).toBe(true);
    // signed out: the chat is let go at once and the mic goes with it, and the old chat's later words are not heard
    // (the cache is wiped with it, and the kept word with the cache: session/SessionBridge)
    endLive();
    closeCache({ wipe: true });
    root.flush();
    expect(shown()).toBe(false);
    expect(first.listeners.size).toBe(0);
    const next = fakeChat(true);
    attach(next.chat, () => {}, "user-2");
    root.flush();
    expect(shown()).toBe(true);
  });

  it("lets go of what it listened to when the screen goes", () => {
    const live = fakeChat(true);
    attach(live.chat, () => {}, "user-1");
    root.render(createElement(Mic));
    expect(live.listeners.size).toBe(1);
    root.unmount();
    expect(live.listeners.size).toBe(0);
    root = hookRoot();
  });
});

function shelf(): CacheShelf {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
  open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
};

describe("the mic at the first frame, from the last welcome's word", () => {
  it("is there at the first render with a kept word and no welcome yet, linked or not, and a take is still only written by the live connection", () => {
    useVoiceKept.getState().keep(true);
    root.render(createElement(Mic));
    // the very first render: nothing linked, no welcome
    expect(seen[0]).toBe(true);
    const live = fakeChat(false, false);
    attach(live.chat, () => {}, "user-1");
    root.flush();
    expect(shown()).toBe(true);
    // the kept word paints the mic; it never lets a take be written before the connection says it can
    expect(takeWriter.available()).toBe(false);
    live.set(true);
    root.flush();
    expect(shown()).toBe(true);
    expect(takeWriter.available()).toBe(true);
  });

  it("draws no mic with nothing kept, and with a kept no", () => {
    root.render(createElement(Mic));
    expect(seen[0]).toBe(false);
    useVoiceKept.getState().keep(false);
    root.flush();
    expect(shown()).toBe(false);
  });

  it("is corrected by the welcome: a no takes the kept yes back, and is kept for the next launch's first frame", () => {
    useVoiceKept.getState().keep(true);
    root.render(createElement(Mic));
    const live = fakeChat(false, false);
    attach(live.chat, () => {}, "user-1");
    root.flush();
    expect(shown()).toBe(true);
    live.set(false);
    root.flush();
    expect(shown()).toBe(false);
    expect(useVoiceKept.getState().kept.transcribes).toBe(false);
    live.set(true);
    root.flush();
    expect(shown()).toBe(true);
    expect(useVoiceKept.getState().kept.transcribes).toBe(true);
  });

  it("keeps nothing from a connection that is down, even after a welcome", () => {
    useVoiceKept.getState().keep(true);
    root.render(createElement(Mic));
    const live = fakeChat(true);
    attach(live.chat, () => {}, "user-1");
    root.flush();
    // the link drops: the live word is no, the kept one stays yes
    Object.assign(live.chat, { online: false, transcribesVoice: false });
    for (const listener of [...live.listeners]) listener();
    root.flush();
    expect(shown()).toBe(false);
    expect(useVoiceKept.getState().kept.transcribes).toBe(true);
  });

  it("comes back from the sealed cache when it opens after the first render, and not over a welcome that came first", () => {
    const store = shelf();
    expect(openCache(sealer, store)).toBe(true);
    useVoiceKept.getState().keep(true);
    closeCache({ wipe: false });
    useVoiceKept.getState().clear();
    root.render(createElement(Mic));
    expect(seen[0]).toBe(false);
    expect(openCache(sealer, store)).toBe(true);
    root.flush();
    expect(shown()).toBe(true);
    expect(useVoiceKept.getState().kept.transcribes).toBe(true);
    expect(VOICE_SLOT).toBe("voice-transcribes");
    // another account: the shelf and the word go
    closeCache({ wipe: true });
    root.flush();
    expect(shown()).toBe(false);
  });
});

describe("the one reader React uses", () => {
  it("is the hook: the voice row does not read the writer once at render", () => {
    const row = fs.readFileSync(new URL("./VoiceRow.tsx", import.meta.url), "utf8");
    expect(row).toContain("useTranscribesVoice()");
    expect(row).not.toMatch(/takeWriter/u);
    expect(row).not.toMatch(/\.available\(/u);
  });
});
