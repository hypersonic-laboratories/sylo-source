// The pictures of the pages: held with your Sylo, shown at once when put, taken back when refused, replaced by each sync, and gone with the chat.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatStore as CoreChat, PictureEvent, PicturesEvent } from "@/core/chat/store";

import {
  chosenPicture,
  dropPicture,
  fromWire,
  givePicture,
  hearPicture,
  linkPictures,
  pictureKey,
  reconcile,
  resetPictures,
  savePicture,
  sendPending,
  toWire,
  usePictures,
} from "./pictures";

const URI = "data:image/jpeg;base64,/9j/4AAQSkZJRgAB+/==";

type Link = { isOpen: boolean; status: { kind: "connecting" | "retrying" | "stopped" } };

function fakeChat(link: Link = { isOpen: true, status: { kind: "connecting" } }) {
  const listeners = new Set<(event: PictureEvent) => void>();
  const lists = new Set<(event: PicturesEvent) => void>();
  const changes = new Set<() => void>();
  const chat = {
    getSnapshot: () => link,
    subscribe: (listener: () => void) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    putPicture: vi.fn(),
    removePicture: vi.fn(),
    getPictures: vi.fn(),
    onPicture: (listener: (event: PictureEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onPictures: (listener: (event: PicturesEvent) => void) => {
      lists.add(listener);
      return () => lists.delete(listener);
    },
  };
  return {
    chat: chat as unknown as CoreChat,
    raw: chat,
    open: () => {
      link.isOpen = true;
      changes.forEach((each) => each());
    },
    tell: (event: PictureEvent) => listeners.forEach((each) => each(event)),
    list: (held: PicturesEvent["held"]) => lists.forEach((each) => each({ kind: "pictures", held })),
  };
}

const shown = (key: string) => {
  const s = usePictures.getState();
  const mine = s.local[key];
  return mine === undefined ? s.held[key] : (mine ?? undefined);
};

beforeEach(() => resetPictures());

describe("a picture on the wire", () => {
  it("is the JPEG's base64url, and comes back as the same address", () => {
    const wire = toWire(URI);
    expect(wire).toBe("_9j_4AAQSkZJRgAB-_");
    expect(fromWire(wire ?? "")).toBe("data:image/jpeg;base64,/9j/4AAQSkZJRgAB+/==");
    expect(toWire("data:image/png;base64,AAAA")).toBeUndefined();
  });
});

describe("the pictures of the pages", () => {
  it("shows a picture at once, sends it, and keeps what your Sylo answers", () => {
    const { chat, raw } = fakeChat();
    savePicture(chat, "you", URI);
    expect(shown("you")).toBe(URI);
    expect(raw.putPicture).toHaveBeenCalledWith("you", "_9j_4AAQSkZJRgAB-_");
    hearPicture({ kind: "picture", key: "you", outcome: "held", data: "_9j_4AAQSkZJRgAB-_", version: 3 });
    expect(usePictures.getState().local).toEqual({});
    expect(shown("you")).toBe("data:image/jpeg;base64,/9j/4AAQSkZJRgAB+/==");
  });

  it("takes a refused picture back and says so, leaving what was held", () => {
    const { chat } = fakeChat();
    hearPicture({ kind: "picture", key: "sylo", outcome: "held", data: "AAAA", version: 1 });
    savePicture(chat, "sylo", URI);
    hearPicture({ kind: "picture", key: "sylo", outcome: "refused", code: "invalid" });
    expect(shown("sylo")).toBe(fromWire("AAAA"));
    expect(usePictures.getState().problem.sylo).toBe("invalid");
  });

  it("removes a picture at once, and another device's removal reaches this one", () => {
    const { chat, raw } = fakeChat();
    hearPicture({ kind: "picture", key: "you", outcome: "held", data: "AAAA", version: 1 });
    dropPicture(chat, "you");
    expect(shown("you")).toBeUndefined();
    expect(raw.removePicture).toHaveBeenCalledWith("you");
    hearPicture({ kind: "picture", key: "you", outcome: "removed" });
    expect(usePictures.getState().local).toEqual({});
    expect(usePictures.getState().held).toEqual({});
  });

  it("leaves the page's own mark for a picture that is not a JPEG address, and sends nothing", () => {
    const { chat, raw } = fakeChat();
    savePicture(chat, "you", "data:image/png;base64,AAAA");
    expect(shown("you")).toBeUndefined();
    expect(raw.putPicture).not.toHaveBeenCalled();
    expect(usePictures.getState().problem.you).toBe("invalid");
  });

  it("asks only for the pictures it lacks or holds another version of, lets go of those your Sylo no longer holds, and holds none once the chat is let go", () => {
    const { raw, chat, tell, list } = fakeChat();
    const unlink = linkPictures(chat);
    // a first sync: all that are listed are asked for
    list([
      { key: "you", version: 1 },
      { key: "sylo", version: 2 },
    ]);
    expect(raw.getPictures).toHaveBeenCalledWith(["you", "sylo"]);
    tell({ kind: "picture", key: "you", outcome: "held", data: "AAAA", version: 1 });
    tell({ kind: "picture", key: "sylo", outcome: "held", data: "BBBB", version: 2 });
    expect(Object.keys(usePictures.getState().held).sort()).toEqual(["sylo", "you"]);
    // a connection again: the same versions ask for nothing, a newer one is asked for, and one removed meanwhile is let go
    raw.getPictures.mockClear();
    list([
      { key: "you", version: 1 },
      { key: "sylo", version: 5 },
      { key: "AAAAAAAAAAAAAAAAAAAAAA", version: 9 },
    ]);
    expect(raw.getPictures).toHaveBeenCalledWith(["sylo", "AAAAAAAAAAAAAAAAAAAAAA"]);
    raw.getPictures.mockClear();
    list([{ key: "you", version: 1 }]);
    expect(raw.getPictures).not.toHaveBeenCalled();
    expect(Object.keys(usePictures.getState().held)).toEqual(["you"]);
    expect(usePictures.getState().versions).toEqual({ you: 1 });
    unlink();
    expect(usePictures.getState().held).toEqual({});
  });

  it("reconciles a list with what is held: ask, drop", () => {
    expect(reconcile([{ key: "a", version: 2 }], { a: 1, b: 1 }, { a: "x", b: "y" })).toEqual({ ask: ["a"], drop: ["b"] });
    expect(reconcile([], {}, {})).toEqual({ ask: [], drop: [] });
    // held with no version recorded is asked for again
    expect(reconcile([{ key: "a", version: 2 }], {}, { a: "x" })).toEqual({ ask: ["a"], drop: [] });
  });

  it("is signed out with the session: a picture chosen then is not for the next account (resetPictures)", () => {
    const { chat } = fakeChat();
    savePicture(chat, "you", URI);
    hearPicture({ kind: "picture", key: "sylo", outcome: "held", data: "BBBB", version: 2 });
    resetPictures();
    expect(usePictures.getState()).toMatchObject({ held: {}, versions: {}, local: {}, problem: {} });
  });

  it("keeps a page's picture under the id your Sylo gave it, not the route id the app draws it under", () => {
    expect(pictureKey({ id: "you" })).toBe("you");
    expect(pictureKey({ id: "s1", own: "sylo", serverId: "AAAAAAAAAAAAAAAAAAAAAA" })).toBe("sylo");
    expect(pictureKey({ id: "ana", serverId: "AAAAAAAAAAAAAAAAAAAAAA" })).toBe("AAAAAAAAAAAAAAAAAAAAAA");
    expect(pictureKey({ id: "ana" })).toBe("ana");
  });

  it("sends a picture for a page by its id with your Sylo, and keeps one for a page it has not written yet until it has", () => {
    const { chat, raw } = fakeChat();
    const PAGE = "BBBBBBBBBBBBBBBBBBBBBB";
    // a page made of a note or two so far: shown at once, nothing sent
    savePicture(chat, "ana", URI);
    expect(shown("ana")).toBe(URI);
    expect(raw.putPicture).not.toHaveBeenCalled();
    sendPending(chat, [{ id: "ana" }]);
    expect(raw.putPicture).not.toHaveBeenCalled();
    // your Sylo wrote the page: the picture goes under its id, shows under it, and is no longer waiting
    sendPending(chat, [{ id: "ana", serverId: PAGE }]);
    expect(raw.putPicture).toHaveBeenCalledWith(PAGE, toWire(URI));
    expect(shown(PAGE)).toBe(URI);
    expect(shown("ana")).toBeUndefined();
    expect(usePictures.getState().waiting).toEqual({});
    sendPending(chat, [{ id: "ana", serverId: PAGE }]);
    expect(raw.putPicture).toHaveBeenCalledTimes(1);
    // taken back before the page had an id: nothing is sent
    savePicture(chat, "ben", URI);
    dropPicture(chat, "ben");
    sendPending(chat, [{ id: "ben", serverId: "CCCCCCCCCCCCCCCCCCCCCC" }]);
    expect(raw.putPicture).toHaveBeenCalledTimes(1);
    expect(raw.removePicture).not.toHaveBeenCalled();
    // a session that ended meanwhile sends nothing and keeps nothing
    savePicture(chat, "di", URI);
    resetPictures();
    sendPending(chat, [{ id: "di", serverId: PAGE }]);
    expect(raw.putPicture).toHaveBeenCalledTimes(1);
  });

  it("asks your Sylo to make a page it has not written yet from the subject, shows the picture at once, and keeps it under the page's id once it has one", () => {
    const { chat, raw, tell } = fakeChat();
    linkPictures(chat);
    const maya = { name: "Maya", kind: "person" } as const;
    const ID = "DDDDDDDDDDDDDDDDDDDDDD";
    savePicture(chat, "maya", URI, maya);
    expect(raw.putPicture).toHaveBeenCalledWith("maya", toWire(URI), maya);
    expect(shown("maya")).toBe(URI);
    // the page comes to the list with its id before your Sylo's answer: the picture shows under it without a gap, and nothing is sent again
    sendPending(chat, [{ id: "maya", serverId: ID }]);
    expect(raw.putPicture).toHaveBeenCalledTimes(1);
    expect(shown(ID)).toBe(URI);
    expect(usePictures.getState().waiting).toEqual({});
    tell({ kind: "picture", key: ID, outcome: "held", data: "_9j_4AAQSkZJRgAB-_", version: 1 });
    expect(usePictures.getState().local).toEqual({});
    expect(shown(ID)).toBe(fromWire("_9j_4AAQSkZJRgAB-_"));
  });

  it("takes back a picture your Sylo would not keep for a page named by its subject, saying why", () => {
    const { chat, tell } = fakeChat();
    linkPictures(chat);
    const maya = { name: "Maya", kind: "person" } as const;
    savePicture(chat, "maya", URI, maya);
    savePicture(chat, "ben", URI, { name: "Ben", kind: "person" });
    tell({ kind: "picture", subject: maya, outcome: "refused", code: "no_page" });
    expect(shown("maya")).toBeUndefined();
    expect(usePictures.getState().problem).toEqual({ maya: "no_page" });
    expect(Object.keys(usePictures.getState().waiting)).toEqual(["ben"]);
  });

  it("sends nothing of its own when a page is forgotten: your Sylo takes the picture with the page (rule 626), so a forget that fails leaves the picture", () => {
    const { chat, raw } = fakeChat();
    savePicture(chat, "you", URI);
    hearPicture({ kind: "picture", key: "you", outcome: "held", data: "_9j_4AAQSkZJRgAB-_", version: 1 });
    expect(raw.removePicture).not.toHaveBeenCalled();
    // it goes when your Sylo says so, the page being gone
    hearPicture({ kind: "picture", key: "you", outcome: "removed" });
    expect(usePictures.getState().held).toEqual({});
  });

  it("gives a chosen picture to the chat it was chosen in, and drops it when the session ended or changed while the chooser was open", () => {
    const first = fakeChat();
    const second = fakeChat();
    // the chooser closed in the same session: sent and shown
    expect(givePicture(first.chat, first.chat, "you", URI, false)).toBe(true);
    expect(first.raw.putPicture).toHaveBeenCalledTimes(1);
    resetPictures();
    // signed out meanwhile, or another account's chat is live: nothing is sent to any chat, nothing shown
    expect(givePicture(first.chat, null, "you", URI, false)).toBe(false);
    expect(givePicture(first.chat, second.chat, "you", URI, false)).toBe(false);
    expect(first.raw.putPicture).toHaveBeenCalledTimes(1);
    expect(second.raw.putPicture).not.toHaveBeenCalled();
    expect(shown("you")).toBeUndefined();
  });

  describe("when the connection is down as the picture is chosen", () => {
    // the system's photo chooser sends the app to the background and its connection drops; the picture is chosen as the app returns
    const down = (kind: "connecting" | "retrying" | "stopped") => ({ isOpen: false, status: { kind } });

    afterEach(() => vi.useRealTimers());

    it("shows it at once and sends it once, when the connection is open again", () => {
      const { chat, raw, open } = fakeChat(down("retrying"));
      savePicture(chat, "you", URI);
      expect(shown("you")).toBe(URI);
      expect(raw.putPicture).not.toHaveBeenCalled();
      open();
      expect(raw.putPicture).toHaveBeenCalledWith("you", "_9j_4AAQSkZJRgAB-_");
      open();
      expect(raw.putPicture).toHaveBeenCalledTimes(1);
      expect(usePictures.getState().problem).toEqual({});
    });

    it("sends a page with no id yet by its subject once open", () => {
      const { chat, raw, open } = fakeChat(down("connecting"));
      const maya = { name: "Maya", kind: "person" } as const;
      savePicture(chat, "r1", URI, maya);
      expect(raw.putPicture).not.toHaveBeenCalled();
      open();
      expect(raw.putPicture).toHaveBeenCalledWith("r1", "_9j_4AAQSkZJRgAB-_", maya);
    });

    it("takes it back as offline when the connection has not come back in time", () => {
      vi.useFakeTimers();
      const { chat, raw, open } = fakeChat(down("retrying"));
      savePicture(chat, "you", URI);
      vi.advanceTimersByTime(20_000);
      expect(shown("you")).toBeUndefined();
      expect(usePictures.getState().problem.you).toBe("offline");
      open();
      expect(raw.putPicture).not.toHaveBeenCalled();
    });

    it("refuses at once when the connection is not on its way back", () => {
      const { chat, raw } = fakeChat(down("stopped"));
      savePicture(chat, "you", URI);
      expect(raw.putPicture).toHaveBeenCalledTimes(1);
    });

    it("sends nothing to a chat that was let go while it waited", () => {
      const { chat, raw, open } = fakeChat(down("retrying"));
      savePicture(chat, "you", URI);
      resetPictures();
      open();
      expect(raw.putPicture).not.toHaveBeenCalled();
      expect(usePictures.getState().problem).toEqual({});
    });
  });

  it("refuses a picture as offline when no chat is live yet, and keeps it in memory only in the sample build", () => {
    expect(givePicture(null, null, "you", URI, false)).toBe(true);
    expect(shown("you")).toBeUndefined();
    expect(usePictures.getState().problem.you).toBe("offline");
    resetPictures();
    expect(givePicture(null, null, "you", URI, true)).toBe(true);
    expect(shown("you")).toBe(URI);
  });
});

describe("the picture a disc wears by choosing", () => {
  const maya = { id: "r1", serverId: "page-maya" };
  const sylo = { id: "sylo", own: "sylo" as const, serverId: "sylo" };

  it("is what this device just put over what is held, and none once it is taken away", () => {
    expect(chosenPicture({ id: "you" }, {}, { you: URI })).toBe(URI);
    expect(chosenPicture(maya, {}, {})).toBeUndefined();
    expect(chosenPicture(maya, { "page-maya": "data:image/jpeg;base64,AAAA" }, { "page-maya": URI })).toBe("data:image/jpeg;base64,AAAA");
    expect(chosenPicture(maya, { "page-maya": null }, { "page-maya": URI })).toBeUndefined();
  });

  it("is never one for your Sylo's page, which wears its creature as it is now", () => {
    expect(chosenPicture(sylo, {}, { sylo: URI })).toBeUndefined();
    expect(chosenPicture(sylo, { sylo: URI }, {})).toBeUndefined();
  });
});
