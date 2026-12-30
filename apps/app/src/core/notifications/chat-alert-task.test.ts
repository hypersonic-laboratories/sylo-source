// A chat's alert on Android (./notice-task.ts `openChatAlert`): opened with the alert keys and drawn under the name the person keeps, once for each message
// (./alert-seen.ts), never while its chat is open in front or for a phone nobody is signed in on, and "New message" for anything that fails.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import type { ChatAlertSpec } from "../../../modules/sylo-notify/index.ts";
import { ALERT_KEEP_MS, ALERTS_KEPT, rememberAlert, type SeenStore, seenAlert } from "./alert-seen.ts";
import { CHAT_ALERT_BYTES, type ChatAlertHost, kindOf, type NoticeHost, type OpenedAlert, openChatAlert, openNotice } from "./notice-task.ts";

// biome-ignore lint/style/useNamingConvention: the module's own name.
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({ getString: () => undefined, set: () => undefined }) }));

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);
const ALERT = encodeBase64url(new Uint8Array(CHAT_ALERT_BYTES).fill(7));
const SAM = "S".repeat(43);
const OPENED: OpenedAlert = { name: "Sam Lee", words: "See you at 7", from: SAM, chat: `d.${"C".repeat(43)}`, id: "m1", at: NOW - 3000 };

function host(more: Partial<ChatAlertHost> = {}) {
  const shown: ChatAlertSpec[] = [];
  const generic: (string | undefined)[][] = [];
  const settled: string[] = [];
  const drawn = new Set<string>();
  const opened: Uint8Array[] = [];
  const chatHost: ChatAlertHost = {
    signedIn: async () => true,
    previews: () => true,
    openAlert: async (alert) => {
      opened.push(alert);
      return OPENED;
    },
    showChat: async (spec) => void shown.push(spec),
    showGeneric: async (kind, nid) => void generic.push([kind, nid]),
    alertSeen: (id) => drawn.has(id),
    rememberAlert: (id) => void drawn.add(id),
    inFront: () => false,
    settle: (nid) => void settled.push(nid),
    now: () => NOW,
    ...more,
  };
  return { chatHost, shown, generic, settled, drawn, opened };
}

const data = (more: Record<string, unknown> = {}) => ({ kind: "chat", nid: "chat-1", alert: ALERT, ...more });

describe("a chat's alert on Android", () => {
  it("opens and is drawn under the name the person keeps, in its chat's notification, dated when it was written", async () => {
    const { chatHost, shown, opened } = host();
    expect(await openChatAlert(chatHost, data())).toBe("shown");
    expect(shown).toEqual([{ chat: OPENED.chat, from: SAM, name: "Sam Lee", words: "See you at 7", id: "m1", at: NOW - 3000, nid: "chat-1" }]);
    expect(opened[0]?.length).toBe(CHAT_ALERT_BYTES);
  });

  it("draws a message once: the same alert again, sent twice or replayed, draws nothing new", async () => {
    const { chatHost, shown, settled } = host();
    await openChatAlert(chatHost, data());
    expect(await openChatAlert(chatHost, data({ nid: "chat-2" }))).toBe("seen");
    expect([shown.length, settled]).toEqual([1, ["chat-2"]]);
  });

  it("draws nothing while that chat is open in front, and keeps the message as drawn", async () => {
    const { chatHost, shown, settled, drawn } = host({ inFront: (from) => from === SAM });
    expect(await openChatAlert(chatHost, data())).toBe("dropped");
    expect([shown, settled, [...drawn]]).toEqual([[], ["chat-1"], ["m1"]]);
  });

  it("never draws the words of a group's alert whose sender has no name: under a group named Mom it would pass for a direct chat", async () => {
    const group = `g.${"G".repeat(22)}`;
    for (const own of [true, false]) {
      const { chatHost, shown, generic } = host({ openAlert: async () => ({ ...OPENED, chat: group, name: "", group: { name: "Mom", own } }) });
      expect(await openChatAlert(chatHost, data())).toBe("generic");
      expect([shown, generic]).toEqual([[], [["chat", "chat-1"]]]);
    }
  });

  it("draws a group's alert under the group's name, and a member who is no contact by their own name marked ~", async () => {
    const group = `g.${"G".repeat(22)}`;
    for (const [said, name] of [
      [{ name: "Sam Lee", group: { name: "Book club", own: false } }, "Sam Lee"],
      [{ name: "Sam", group: { name: "Book club", own: true } }, "~Sam"],
    ] as const) {
      const { chatHost, shown } = host({ openAlert: async () => ({ ...OPENED, chat: group, ...said }) });
      expect(await openChatAlert(chatHost, data())).toBe("shown");
      expect(shown).toEqual([{ chat: group, from: SAM, name, words: "See you at 7", id: "m1", at: NOW - 3000, nid: "chat-1", group: "Book club" }]);
    }
  });

  it("draws nothing for a group's alert while that group is open in front, and the sender's chat being open stops none of the group's", async () => {
    const group = `g.${"G".repeat(22)}`;
    const opened = { ...OPENED, chat: group, group: { name: "Book club", own: false } };
    const inGroup = host({ openAlert: async () => opened, inFront: (chat) => chat === group });
    expect(await openChatAlert(inGroup.chatHost, data())).toBe("dropped");
    const inTheirs = host({ openAlert: async () => opened, inFront: (from) => from === SAM });
    expect(await openChatAlert(inTheirs.chatHost, data())).toBe("shown");
  });

  it("shows New message for an alert that doesn't open, isn't one, or with previews off, which never opens it", async () => {
    for (const [given, more] of [
      [data(), { openAlert: async () => undefined }],
      [data({ alert: encodeBase64url(new Uint8Array(100)) }), {}],
      [data({ alert: 7 }), {}],
      [data({ nid: "not an id!" }), {}],
      [data(), { previews: () => false }],
      [data(), { showChat: async () => Promise.reject(new Error("old binary")) }],
    ] as const) {
      const { chatHost, shown, generic, opened } = host(more);
      expect(await openChatAlert(chatHost, given)).toBe("generic");
      expect(shown).toEqual([]);
      expect(generic[0]?.[0]).toBe("chat");
      // with previews off, or an alert that isn't one, nothing is opened at all
      if ("previews" in more || given.alert !== ALERT || given.nid !== "chat-1") {
        expect(opened).toEqual([]);
      }
    }
  });

  it("draws nothing at all on a phone nobody is signed in on, or once the person signed out while it opened", async () => {
    const first = host({ signedIn: async () => false });
    expect(await openChatAlert(first.chatHost, data())).toBe("dropped");
    expect([first.generic, first.opened, first.settled]).toEqual([[], [], ["chat-1"]]);
    let answers = [true, false];
    const second = host({ signedIn: async () => answers.shift() ?? false });
    expect(await openChatAlert(second.chatHost, data())).toBe("dropped");
    expect([second.shown, second.generic]).toEqual([[], []]);
    answers = [];
  });

  it("is a kind the task knows, and a notice's opener shows its fixed words, never its words", async () => {
    expect([kindOf("chat"), kindOf("card"), kindOf("other")]).toEqual(["chat", "card", "message"]);
    const generic: string[] = [];
    const noticeHost: NoticeHost = {
      signedIn: async () => true,
      previews: () => true,
      open: async () => new Uint8Array(),
      show: async () => undefined,
      showGeneric: async (kind) => void generic.push(kind),
      seen: () => false,
      remember: () => undefined,
      settle: () => undefined,
      now: () => NOW,
    };
    expect(await openNotice(noticeHost, data())).toBe("generic");
    expect(generic).toEqual(["chat"]);
  });
});

describe("the messages drawn lately", () => {
  const memory = (): SeenStore & { text?: string } => {
    const store: SeenStore & { text?: string } = {
      get: () => store.text,
      set: (text) => {
        store.text = text;
      },
    };
    return store;
  };

  it("are kept for 150 minutes either way of the phone's clock", () => {
    const store = memory();
    rememberAlert("m1", NOW, store);
    expect(seenAlert("m1", NOW + ALERT_KEEP_MS, store)).toBe(true);
    expect(seenAlert("m1", NOW - ALERT_KEEP_MS, store)).toBe(true);
    expect(seenAlert("m1", NOW + ALERT_KEEP_MS + 1, store)).toBe(false);
    expect(seenAlert("m2", NOW, store)).toBe(false);
  });

  it("are the newest 1,000", () => {
    const store = memory();
    for (let at = 0; at <= ALERTS_KEPT; at += 1) {
      rememberAlert(`m${at}`, NOW + at, store);
    }
    expect(seenAlert("m0", NOW + ALERTS_KEPT, store)).toBe(false);
    expect(seenAlert("m1", NOW + ALERTS_KEPT, store)).toBe(true);
    expect(JSON.parse(store.text ?? "[]")).toHaveLength(ALERTS_KEPT);
  });

  it("read as none where the storage doesn't read or throws", () => {
    const broken: SeenStore = { get: () => "{not json", set: () => undefined };
    expect(seenAlert("m1", NOW, broken)).toBe(false);
    const throwing: SeenStore = {
      get: () => {
        throw new Error("no storage");
      },
      set: () => {
        throw new Error("no storage");
      },
    };
    rememberAlert("m1", NOW, throwing);
    expect(seenAlert("m1", NOW, throwing)).toBe(false);
  });
});
