import { describe, expect, it } from "vitest";

import { LiveSoul, type SoulLink } from "./live";

type Snap = ReturnType<SoulLink["getSnapshot"]>;
type Told = { text: string; default: string; edited: boolean };

const DEFAULT = "You're warm and kind.";

/** A chat that holds what the tests set, and tells its listeners when they change it. */
function fakeChat(start: { profile?: boolean; open?: boolean; told?: Told | null; accepts?: boolean } = {}) {
  const listeners = new Set<() => void>();
  const chat = {
    profile: start.profile ?? true,
    open: start.open ?? true,
    told: start.told === undefined ? ({ text: DEFAULT, default: DEFAULT, edited: false } as Told | null) : start.told,
    accepts: start.accepts ?? true,
    sent: [] as (string | null)[],
    status: { kind: "open" } as unknown,
    change() {
      for (const each of [...listeners]) each();
    },
  };
  const link: SoulLink = {
    get personality() {
      return chat.told ?? undefined;
    },
    setPersonality(text) {
      if (!chat.accepts) return false;
      chat.sent.push(text);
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

describe("LiveSoul", () => {
  it("keeps an unsaved draft in memory until the session ends", () => {
    const soul = new LiveSoul();
    const { link } = fakeChat();
    soul.link(link);
    expect(soul.keptDraft()).toBeUndefined();
    soul.keepDraft("Very terse.");
    expect(soul.keptDraft()).toBe("Very terse.");
    soul.keepDraft(undefined);
    expect(soul.keptDraft()).toBeUndefined();
    soul.keepDraft("Very terse.");
    soul.unlink(link);
    expect(soul.keptDraft()).toBeUndefined();
  });

  it("is loading until it is linked, and again once it isn't", () => {
    const soul = new LiveSoul();
    expect(soul.getState()).toMatchObject({ status: "loading", editable: false });
    const { link } = fakeChat();
    soul.link(link);
    expect(soul.getState()).toMatchObject({ status: "ready", editable: true, waiting: false, text: DEFAULT, defaultText: DEFAULT, edited: false });
    soul.unlink(link);
    expect(soul.getState().status).toBe("loading");
  });

  it("shows the default, and the person's own text with the default beside it", () => {
    const soul = new LiveSoul();
    const { chat, link } = fakeChat({ told: { text: "Very terse.", default: DEFAULT, edited: true } });
    soul.link(link);
    expect(soul.getState()).toMatchObject({ text: "Very terse.", defaultText: DEFAULT, edited: true });
    chat.told = { text: DEFAULT, default: DEFAULT, edited: false };
    chat.change();
    expect(soul.getState()).toMatchObject({ text: DEFAULT, edited: false });
  });

  it("is loading before the profile is told, and older once a connection that is up told one without a personality", () => {
    const soul = new LiveSoul();
    const { chat, link } = fakeChat({ profile: false, told: null });
    soul.link(link);
    expect(soul.getState()).toMatchObject({ status: "loading", editable: false });
    chat.profile = true;
    chat.change();
    expect(soul.getState()).toMatchObject({ status: "older", editable: false });
  });

  it("draws a saved text at once, marked waiting, until the profile shows it", () => {
    const soul = new LiveSoul();
    const { chat, link } = fakeChat();
    soul.link(link);
    expect(soul.save("Very terse.")).toBe(true);
    expect(chat.sent).toEqual(["Very terse."]);
    expect(soul.getState()).toMatchObject({ text: "Very terse.", edited: true, waiting: true });
    chat.told = { text: "Very terse.", default: DEFAULT, edited: true };
    chat.change();
    expect(soul.getState()).toMatchObject({ text: "Very terse.", edited: true, waiting: false });
  });

  it("returns to the default with null, shown at once and settled when the profile says so", () => {
    const soul = new LiveSoul();
    const { chat, link } = fakeChat({ told: { text: "Very terse.", default: DEFAULT, edited: true } });
    soul.link(link);
    expect(soul.save(null)).toBe(true);
    expect(chat.sent).toEqual([null]);
    expect(soul.getState()).toMatchObject({ text: DEFAULT, edited: false, waiting: true });
    chat.told = { text: DEFAULT, default: DEFAULT, edited: false };
    chat.change();
    expect(soul.getState()).toMatchObject({ text: DEFAULT, edited: false, waiting: false });
  });

  it("remembers what this device saved, and not a text another device's save brought", () => {
    const soul = new LiveSoul();
    const { chat, link } = fakeChat();
    soul.link(link);
    expect(soul.savedHere()).toBeUndefined();
    chat.told = { text: "From elsewhere.", default: DEFAULT, edited: true };
    chat.change();
    expect(soul.getState().text).toBe("From elsewhere.");
    expect(soul.savedHere()).toBeUndefined();
    soul.save("Very terse.");
    chat.told = { text: "Very terse.", default: DEFAULT, edited: true };
    chat.change();
    expect(soul.savedHere()).toBe("Very terse.");
    soul.save(null);
    expect(soul.savedHere()).toBeNull();
    soul.unlink(link);
    expect(soul.savedHere()).toBeUndefined();
  });

  it("takes no change where there is nothing to change, or that the session wouldn't send", () => {
    const soul = new LiveSoul();
    expect(soul.save("x")).toBe(false);
    const refusing = fakeChat({ accepts: false });
    soul.link(refusing.link);
    expect(soul.save("x")).toBe(false);
    expect(soul.getState()).toMatchObject({ waiting: false, text: DEFAULT });
    const older = new LiveSoul();
    older.link(fakeChat({ told: null }).link);
    expect(older.save("x")).toBe(false);
  });

  it("tells its listeners once for each change, and not for one that changes nothing", () => {
    const soul = new LiveSoul();
    const { chat, link } = fakeChat();
    let heard = 0;
    soul.subscribe(() => {
      heard += 1;
    });
    soul.link(link);
    const afterLink = heard;
    chat.change();
    expect(heard).toBe(afterLink);
    soul.save("Very terse.");
    expect(heard).toBe(afterLink + 1);
  });
});
