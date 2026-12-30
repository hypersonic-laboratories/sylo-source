// A tap on a sealed notice's notification: the link the phone opens the app with names the chat and message, which the chat is told in memory,
// and the router is given the chat, or the tasks for a finished task; a link that isn't one is left to the others.
import { describe, expect, it } from "vitest";
import { onChatTap, takeChatTap } from "./chat-tap.ts";
import { CHAT_ROUTE, CHATS_ROUTE, GROUPS_ROUTE, REMOTE_ROUTE, readNoticeLink, routeNoticeLink, TASKS_ROUTE } from "./notice-link.ts";

const link = (query: string, scheme = "sylo") => `${scheme}://notice?${query}`;

describe("a notification's link", () => {
  it("opens the chat at the message it names", () => {
    const opened: unknown[] = [];
    expect(routeNoticeLink(link("k=message&s=41", "sylo-dev"), (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(routeNoticeLink("/notice?k=message&t=side-1&s=7", (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(opened).toEqual([{ seq: 41 }, { seq: 7, thread: "side-1" }]);
  });

  it("opens the side chat a card is in and marks that card; with no chat the main chat; with no card the chat's oldest ask", () => {
    const opened: unknown[] = [];
    expect(routeNoticeLink(link("k=card&t=side1&c=card1"), (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(routeNoticeLink(link("k=card&c=card2"), (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(routeNoticeLink(link(["k=card", "t=side1"].join("&")), (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(routeNoticeLink(link("k=card"), (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(opened).toEqual([
      { seq: 0, thread: "side1", card: { id: "card1" } },
      { seq: 0, card: { id: "card2" } },
      { seq: 0, thread: "side1", card: {} },
      { seq: 0, card: {} },
    ]);
  });

  it("never takes a chat or card id that is not one", () => {
    expect(readNoticeLink(link("k=card&t=../x&c=a b"))).toEqual({ kind: "card", target: { seq: 0, card: {} } });
  });

  it("opens the tasks for a finished task, naming no message", () => {
    const opened: unknown[] = [];
    expect(routeNoticeLink(link("k=task"), (target) => opened.push(target))).toBe(TASKS_ROUTE);
    expect(opened).toEqual([]);
  });

  it("opens Remote for a coding session that waits, and the chat for a card whose id only starts alike", () => {
    const opened: unknown[] = [];
    expect(routeNoticeLink(link("k=card&c=code1a1a1a1a"), (target) => opened.push(target))).toBe(REMOTE_ROUTE);
    expect(opened).toEqual([]);
    expect(routeNoticeLink(link("k=card&c=code"), (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(routeNoticeLink(link("k=card&c=Code_AbCdEf12"), (target) => opened.push(target))).toBe(CHAT_ROUTE);
    expect(opened).toEqual([
      { seq: 0, card: { id: "code" } },
      { seq: 0, card: { id: "Code_AbCdEf12" } },
    ]);
  });

  it("opens the session a coding notice names, and the list when it names none or a key that is not one", () => {
    const opened: unknown[] = [];
    const uuid = "00000000-0000-4000-8000-00000000000d";
    const run = `r${"0".repeat(15)}d`;
    expect(routeNoticeLink(link(`k=card&c=code1a1a1a1a&r=${uuid}`), (target) => opened.push(target))).toBe(`/code/${uuid}`);
    expect(routeNoticeLink(link(`k=card&c=code1a1a1a1a&r=${run}`), (target) => opened.push(target))).toBe(`/code/${run}`);
    expect(readNoticeLink(link(`k=card&t=side1&c=code1a1a1a1a&r=${uuid}`))).toEqual({ kind: "remote", session: uuid });
    // a notice from before the key, or a key that is not a session key (never guessed): the list, as before
    for (const bad of ["", "../chat", "r0123", "a b", `${uuid}/x`, `${uuid}0`, "x".repeat(65)]) {
      expect(
        routeNoticeLink(link(`k=card&c=code1a1a1a1a&r=${encodeURIComponent(bad)}`), (target) => opened.push(target)),
        bad,
      ).toBe(REMOTE_ROUTE);
    }
    expect(readNoticeLink(link("k=card&c=code1a1a1a1a"))).toEqual({ kind: "remote" });
    // a key beside a card that is not a coding session's opens nothing of Remote
    expect(readNoticeLink(link(`k=card&c=card1&r=${uuid}`))).toEqual({ kind: "card", target: { seq: 0, card: { id: "card1" } } });
    expect(opened).toEqual([]);
  });

  it("opens the Chats page for a chat's alert, and hands it the sender, whose chat the page opens", () => {
    const sam = "S".repeat(43);
    const handed: string[] = [];
    expect(
      routeNoticeLink(
        link(`k=chat&p=${sam}`),
        () => undefined,
        (account) => handed.push(account),
      ),
    ).toBe(CHATS_ROUTE);
    // the fixed words name nobody, and what isn't an account is never guessed at
    expect(
      routeNoticeLink(
        link("k=chat"),
        () => undefined,
        (account) => handed.push(account),
      ),
    ).toBe(CHATS_ROUTE);
    expect(
      routeNoticeLink(
        link("k=chat&p=../x"),
        () => undefined,
        (account) => handed.push(account),
      ),
    ).toBe(CHATS_ROUTE);
    expect(handed).toEqual([sam]);
    expect(readNoticeLink(link(`k=chat&p=${sam}&t=x`))).toEqual({ kind: "chat", from: sam });
  });

  it("opens a group's screen for a group's alert, by the group's id, and hands the Chats page nobody", () => {
    const ref = "G".repeat(22);
    const handed: string[] = [];
    const route = (query: string) =>
      routeNoticeLink(
        link(query),
        () => undefined,
        (account) => handed.push(account),
      );
    expect(readNoticeLink(link(`k=chat&g=${ref}`))).toEqual({ kind: "chat", group: ref });
    expect(route(`k=chat&g=${ref}`)).toBe(`${GROUPS_ROUTE}/${ref}`);
    // what isn't a group's id is never guessed at, and a sender's account, where a link names both, is a direct chat's
    expect([route("k=chat&g=../x"), route(`k=chat&g=${ref}x`), route(`k=chat&g=g.${ref}`)]).toEqual([CHATS_ROUTE, CHATS_ROUTE, CHATS_ROUTE]);
    const sam = "S".repeat(43);
    expect(route(`k=chat&p=${sam}&g=${ref}`)).toBe(CHATS_ROUTE);
    expect(handed).toEqual([sam]);
  });

  it("holds the sender of a tapped alert for the Chats page, which takes it once", () => {
    const sam = "S".repeat(43);
    let told = 0;
    const stop = onChatTap(() => {
      told += 1;
    });
    routeNoticeLink(link(`k=chat&p=${sam}`), () => undefined);
    stop();
    expect([told, takeChatTap(), takeChatTap()]).toEqual([1, sam, undefined]);
  });

  it("never guesses a place it can't read", () => {
    expect(readNoticeLink(link("k=message&s=abc"))).toEqual({ kind: "message", target: undefined });
    expect(readNoticeLink(link("k=message&s=0"))).toEqual({ kind: "message", target: undefined });
    expect(readNoticeLink(link("k=message&s=3&t=../x"))).toEqual({ kind: "message", target: { seq: 3 } });
  });

  it("leaves every other link alone", () => {
    expect(routeNoticeLink("/p#code", () => undefined)).toBeUndefined();
    expect(routeNoticeLink("/chat", () => undefined)).toBeUndefined();
    expect(routeNoticeLink("https://example.com/notice", () => undefined)).toBeUndefined();
  });
});
