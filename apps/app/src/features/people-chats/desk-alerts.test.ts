// The desktop app's own alerts for the chats with people (./desk-alerts.ts; the chats spec, rule 54): a new message in a chat that isn't open in front shows
// the system's notification, with the words only while previews are on, as each chat's and group's alert settings say, folded as a phone's are, and a click
// opens the chat it told of.
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatsView, Groups, GroupsView, ListedChat, ListedGroup, PeekedGroupLine, PeekedLine } from "@/core/chats/face";
import type { DesktopNotice } from "@/core/desktop/hands-commands";
import { routeNoticeLink } from "@/core/notifications/notice-link";
import { filePathOf } from "../../../test-support/file-path";
import { chatPeople } from "./chat-people";
import { CHATS_LINK, FOLD_MS, linkDeskAlerts } from "./desk-alerts";

const SAM = "S".repeat(43);
const KIM = "K".repeat(43);
const ANA = "A".repeat(43);
const STRANGER = "X".repeat(43);
const ME = "M".repeat(43);
const GROUP = "g.GGGGGGGGGGGGGGGGGGGGGG";
const people = chatPeople(
  [
    { id: "c-sam", account: SAM, name: "Sam Lee" },
    { id: "c-kim", account: KIM, name: "Kim Ortega" },
    { id: "c-ana", account: ANA, name: "Ana Pérez" },
  ],
  true,
);

const chat = (account: string, unread: number, more: Partial<ListedChat> = {}): ListedChat => ({
  account,
  unread,
  muted: false,
  at: 1,
  last: { as: "unread_here", mine: false },
  ...more,
});
const group = (unread: number, more: Partial<ListedGroup> = {}): ListedGroup => ({
  chat: GROUP,
  name: "Climbing",
  state: "member",
  at: 1,
  unread,
  alerts: "all",
  hidden: false,
  ...more,
});
const line = (seq: number, more: Partial<PeekedGroupLine> = {}): PeekedGroupLine => ({
  seq,
  from: KIM,
  words: "Who's in for Saturday?",
  mentioned: false,
  blocked: false,
  ...more,
});

/** The chats as the window holds them, which a test changes as messages come. */
function world({ isRead = true }: { readonly isRead?: boolean } = {}) {
  const listeners = new Set<() => void>();
  let view: ChatsView = { stand: "open", shown: [], hidden: [], isRead, unread: 0, unsent: 0 };
  let groupsView: GroupsView = { groups: [], invites: [], isRead: true };
  const peeks = new Map<string, PeekedLine>();
  let groupLines: readonly PeekedGroupLine[] | undefined = [];
  const unlisten = vi.fn();
  const groups = {
    get view() {
      return groupsView;
    },
    listen: vi.fn(() => unlisten),
    watch: vi.fn(() => () => undefined),
    peek: vi.fn(async (_chat: string) => groupLines),
  } as unknown as Groups & { listen: ReturnType<typeof vi.fn>; peek: ReturnType<typeof vi.fn>; watch: ReturnType<typeof vi.fn> };
  const unwatch = vi.fn();
  const chats = {
    get view() {
      return view;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: vi.fn(() => unwatch),
    peek: vi.fn(async (account: string) => peeks.get(account)),
    groups,
  };
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const shown: DesktopNotice[] = [];
  const pane = { shown: null as { page: string; id: string } | null, looking: true, previews: true as boolean | undefined };
  const alerts = linkDeskAlerts({
    chats,
    people: async () => people,
    shown: () => pane.shown,
    looking: () => pane.looking,
    previews: async () => pane.previews,
    show: (notice) => shown.push(notice),
  });
  return {
    chats,
    groups,
    alerts,
    shown,
    pane,
    unwatch,
    unlisten,
    setChats(list: readonly ListedChat[], read = view.isRead) {
      view = { ...view, shown: list, isRead: read };
      tell();
    },
    setGroups(list: readonly ListedGroup[]) {
      groupsView = { ...groupsView, groups: list };
      tell();
    },
    peek(account: string, peeked: PeekedLine) {
      peeks.set(account, peeked);
    },
    groupLines(lines: readonly PeekedGroupLine[] | undefined) {
      groupLines = lines;
    },
  };
}

/** Lets the alert's reads (contacts, the previews value, the quiet read) settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a message in a chat with a person", () => {
  it("shows the person's own name and the words with previews on, in a chat that isn't on the screen", async () => {
    const w = world();
    w.setChats([chat(SAM, 0)]);
    w.peek(SAM, { seq: 7, words: "Running ten minutes late" });
    w.setChats([chat(SAM, 1)]);
    await settle();
    expect(w.shown).toEqual([{ kind: "chat", title: "Sam Lee", body: "Running ten minutes late", chat: "people-1" }]);
    expect(w.chats.peek).toHaveBeenCalledWith(SAM);
    // the system gets a number this run made up, never the chat's name or the account
    expect(JSON.stringify(w.shown)).not.toContain(SAM);
  });

  it("names nobody and says no words with previews off, and the words are never even read for it", async () => {
    const w = world();
    w.pane.previews = false;
    w.setChats([chat(SAM, 0)]);
    w.peek(SAM, { seq: 7, words: "Running ten minutes late" });
    w.setChats([chat(SAM, 1)]);
    await settle();
    expect(w.shown).toEqual([{ kind: "chat", title: "", body: "", chat: "people-1" }]);
    expect(w.chats.peek).not.toHaveBeenCalled();
  });

  it("names the person with no words where the words can't be read, and nobody for a chat with no contact", async () => {
    const w = world();
    w.setChats([chat(SAM, 0), chat(STRANGER, 0)]);
    w.peek(SAM, { seq: 3 });
    w.peek(STRANGER, { seq: 4, words: "hello" });
    w.setChats([chat(SAM, 1), chat(STRANGER, 1)]);
    await settle();
    expect(w.shown.map(({ title, body }) => [title, body])).toEqual([
      ["Sam Lee", ""],
      ["", ""],
    ]);
  });

  it("rings nobody for a muted chat, a hidden one, or for what was unread when the list was first read", async () => {
    const w = world({ isRead: false });
    // as this device kept the list, then as it was read when the app started: what came while the app was closed is no new message here
    w.setChats([chat(SAM, 1), chat(KIM, 0, { muted: true })]);
    w.setChats([chat(SAM, 4), chat(KIM, 0, { muted: true })], true);
    w.setChats([chat(SAM, 4), chat(KIM, 2, { muted: true })]);
    await settle();
    expect(w.shown).toEqual([]);
    // a hidden chat isn't among those shown at all (core/chats `ChatsView.hidden`)
    w.setChats([]);
    await settle();
    expect(w.shown).toEqual([]);
  });

  it("rings nobody while that chat is open in front, and does while another is, or the window isn't looked at", async () => {
    const w = world();
    w.pane.shown = { page: "person", id: "c-sam" };
    w.setChats([chat(SAM, 0), chat(KIM, 0)]);
    w.peek(SAM, { seq: 2, words: "hi" });
    w.peek(KIM, { seq: 9, words: "on my way" });
    w.setChats([chat(SAM, 1), chat(KIM, 1)]);
    await settle();
    expect(w.shown.map(({ title }) => title)).toEqual(["Kim Ortega"]);
    w.pane.looking = false;
    w.peek(SAM, { seq: 3, words: "still there?" });
    await vi.advanceTimersByTimeAsync(FOLD_MS);
    w.setChats([chat(SAM, 2), chat(KIM, 1)]);
    await settle();
    expect(w.shown.map(({ title, body }) => [title, body])).toEqual([
      ["Kim Ortega", "on my way"],
      ["Sam Lee", "still there?"],
    ]);
  });

  it("is folded as a phone's: one at once, then one for the newest after 5 seconds", async () => {
    const w = world();
    w.setChats([chat(SAM, 0)]);
    w.peek(SAM, { seq: 1, words: "one" });
    w.setChats([chat(SAM, 1)]);
    await settle();
    w.peek(SAM, { seq: 3, words: "three" });
    w.setChats([chat(SAM, 2)]);
    w.setChats([chat(SAM, 3)]);
    await settle();
    expect(w.shown.map(({ body }) => body)).toEqual(["one"]);
    await vi.advanceTimersByTimeAsync(FOLD_MS);
    expect(w.shown.map(({ body }) => body)).toEqual(["one", "three"]);
    expect(new Set(w.shown.map((each) => each.chat)).size).toBe(1);
  });
});

describe("a message in a group", () => {
  it("shows the group's name, and the sender in front of the words, on all", async () => {
    const w = world();
    w.setGroups([group(0)]);
    w.groupLines([line(5)]);
    w.setGroups([group(1)]);
    await settle();
    expect(w.shown).toEqual([{ kind: "chat", title: "Climbing", body: "Kim Ortega: Who's in for Saturday?", chat: "people-1" }]);
    expect(w.groups.listen).toHaveBeenCalledOnce();
    expect(w.groups.watch).not.toHaveBeenCalled();
  });

  it("marks a sender who isn't a contact as their own word, and with previews off names nobody", async () => {
    const w = world();
    w.setGroups([group(0)]);
    w.groupLines([line(5, { from: STRANGER, ownName: "Priya" })]);
    w.setGroups([group(1)]);
    await settle();
    expect(w.shown.at(-1)?.body).toBe("~Priya: Who's in for Saturday?");
    w.pane.previews = false;
    w.groupLines([line(6)]);
    await vi.advanceTimersByTimeAsync(FOLD_MS);
    w.setGroups([group(2)]);
    await settle();
    expect(w.shown.at(-1)).toEqual({ kind: "chat", title: "", body: "", chat: "people-1" });
  });

  it("never shows the group's name without a sender and words: it would pass for a direct chat's", async () => {
    const w = world();
    w.setGroups([group(0)]);
    w.groupLines([line(5, { from: STRANGER })]);
    w.setGroups([group(1)]);
    await settle();
    expect(w.shown.map(({ title, body }) => [title, body])).toEqual([["", ""]]);
  });

  it("rings nobody on Off, on Mentions for a message that doesn't mention the person, for a blocked sender, or a group not joined", async () => {
    const w = world();
    w.setGroups([group(0, { alerts: "off" })]);
    w.setGroups([group(1, { alerts: "off" })]);
    w.groupLines([line(3)]);
    w.setGroups([group(1, { alerts: "mentions" })]);
    w.setGroups([group(2, { alerts: "mentions" })]);
    await settle();
    expect(w.shown).toEqual([]);
    w.groupLines([line(4, { blocked: true, mentioned: true })]);
    await vi.advanceTimersByTimeAsync(FOLD_MS);
    w.setGroups([group(3, { alerts: "all" })]);
    await settle();
    expect(w.shown).toEqual([]);
    w.setGroups([group(4, { state: "invited" })]);
    await settle();
    expect(w.shown).toEqual([]);
  });

  it("rings on Mentions for a message that mentions the person, even with previews off, which then names nobody", async () => {
    const w = world();
    w.pane.previews = false;
    w.setGroups([group(0, { alerts: "mentions" })]);
    w.groupLines([line(8, { mentioned: true, words: `@${ME} lead the climb?` }), line(7)]);
    w.setGroups([group(2, { alerts: "mentions" })]);
    await settle();
    expect(w.shown).toEqual([{ kind: "chat", title: "", body: "", chat: "people-1" }]);
  });

  it("rings nobody on Mentions where the message couldn't be read to tell", async () => {
    const w = world();
    w.setGroups([group(0, { alerts: "mentions" })]);
    w.groupLines(undefined);
    w.setGroups([group(1, { alerts: "mentions" })]);
    await settle();
    expect(w.shown).toEqual([]);
  });

  // rules 51 and 54.4: only the message tells a blocked sender's from anyone else's, so it is read with previews off too
  it("rings nobody on All with previews off for a message from someone the person blocked, and does for anyone else's", async () => {
    const w = world();
    w.pane.previews = false;
    w.setGroups([group(0)]);
    w.groupLines([line(5, { from: STRANGER, blocked: true })]);
    w.setGroups([group(1)]);
    await settle();
    expect(w.groups.peek).toHaveBeenCalledWith(GROUP);
    expect(w.shown).toEqual([]);
    w.groupLines([line(6), line(5, { from: STRANGER, blocked: true })]);
    await vi.advanceTimersByTimeAsync(FOLD_MS);
    w.setGroups([group(2)]);
    await settle();
    expect(w.shown).toEqual([{ kind: "chat", title: "", body: "", chat: "people-1" }]);
  });

  it("rings nobody on All where the message couldn't be read, as it can't be told from a blocked sender's", async () => {
    const w = world();
    w.setGroups([group(0)]);
    w.groupLines(undefined);
    w.setGroups([group(1)]);
    await settle();
    expect(w.shown).toEqual([]);
  });

  it("rings nobody while the group is open in front", async () => {
    const w = world();
    w.pane.shown = { page: "group", id: "GGGGGGGGGGGGGGGGGGGGGG" };
    w.setGroups([group(0)]);
    w.groupLines([line(5)]);
    w.setGroups([group(1)]);
    await settle();
    expect(w.shown).toEqual([]);
  });
});

describe("a click on a chat's alert", () => {
  it("opens the chat it told of, through the phone's own route for a chat's alert", async () => {
    const w = world();
    w.setChats([chat(SAM, 0)]);
    w.peek(SAM, { seq: 2, words: "hi" });
    w.setChats([chat(SAM, 1)]);
    await settle();
    const link = w.alerts.clickLink();
    expect(link).toBe(`notice?k=chat&p=${SAM}`);
    const opened: string[] = [];
    expect(
      routeNoticeLink(
        link,
        () => undefined,
        (account) => opened.push(account),
      ),
    ).toBe("/chats");
    expect(opened).toEqual([SAM]);
  });

  it("opens the group it told of by its id, which names nobody", async () => {
    const w = world();
    w.setGroups([group(0)]);
    w.groupLines([line(5)]);
    w.setGroups([group(1)]);
    await settle();
    const link = w.alerts.clickLink();
    expect(link).toBe("notice?k=chat&g=GGGGGGGGGGGGGGGGGGGGGG");
    expect(routeNoticeLink(link, () => undefined)).toBe("/chats/groups/GGGGGGGGGGGGGGGGGGGGGG");
  });

  it("opens the chats where several chats it told of wait, or none does any more", async () => {
    const w = world();
    w.setChats([chat(SAM, 0), chat(KIM, 0)]);
    w.peek(SAM, { seq: 2, words: "hi" });
    w.peek(KIM, { seq: 3, words: "yo" });
    w.setChats([chat(SAM, 1), chat(KIM, 1)]);
    await settle();
    expect(w.alerts.clickLink()).toBe(CHATS_LINK);
    expect(w.alerts.clickLink()).toBe(CHATS_LINK);
    await vi.advanceTimersByTimeAsync(FOLD_MS);
    w.peek(SAM, { seq: 4, words: "hello?" });
    w.setChats([chat(SAM, 2), chat(KIM, 1)]);
    await settle();
    w.setChats([chat(SAM, 0), chat(KIM, 1)]);
    expect(w.alerts.clickLink()).toBe(CHATS_LINK);
  });
});

describe("while the app runs", () => {
  it("keeps the list's sockets open, the groups' with no invite held, and lets go of them all at the end", () => {
    const w = world();
    expect(w.chats.watch).toHaveBeenCalledOnce();
    expect(w.groups.listen).toHaveBeenCalledOnce();
    w.alerts.stop();
    expect(w.unwatch).toHaveBeenCalledOnce();
    expect(w.unlisten).toHaveBeenCalledOnce();
  });

  it("drops a ring that waits for its fold once stopped", async () => {
    const w = world();
    w.setChats([chat(SAM, 0)]);
    w.peek(SAM, { seq: 1, words: "one" });
    w.setChats([chat(SAM, 1)]);
    await settle();
    w.setChats([chat(SAM, 2)]);
    w.alerts.stop();
    await vi.advanceTimersByTimeAsync(FOLD_MS);
    expect(w.shown).toHaveLength(1);
  });
});

describe("in the session", () => {
  it("is linked only in the desktop app's window where it has chats, which RELEASE.chatsDesktop and the Mac's version decide, and tells a click where to go", () => {
    const owner = ts.sys.readFile(filePathOf(new URL("../../session/owner.ts", import.meta.url))) ?? "";
    expect(owner).toMatch(/if \(!DESKTOP \|\| chats === undefined\) return;\s*const alerts = deskAlertsHere\(chats, links\);/);
    expect(owner).toMatch(/desktop: RELEASE\.chatsDesktop && WINDOW_HOLDS_CHATS,/);
    expect(owner).toMatch(/kind === "chat" \? \(deskAlertsRef\.current\?\.clickLink\(\) \?\? CHATS_LINK\)/);
    expect(owner).toMatch(/link: desktopClickLink\(kind\) \?\? chatClickLink\(kind\)/);
  });
});
