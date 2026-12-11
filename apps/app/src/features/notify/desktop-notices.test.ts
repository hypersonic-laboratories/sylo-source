import { describe, expect, it } from "vitest";
import type { ApprovalView } from "../../core/chat/store";
import { syloKey, type ThreadItem } from "../../core/chat/thread";
import { type MessageTarget, routeNoticeLink } from "../../core/notifications/notice-link";
import { TapRouting } from "../../core/notifications/tap-routing";
import { readFileSync } from "../../ui/headlessChrome";
import { burstNotice, desktopClickLink, NoticeWatch, SigninWatch, type WatchedSignin, type WatchedSnapshot } from "./desktop-notices";

const sylo = (seq: number, text: string, more: Partial<{ isStreaming: boolean; thread: string }> = {}): ThreadItem => ({
  kind: "sylo",
  key: `s${seq}`,
  text,
  isStreaming: more.isStreaming ?? false,
  seq,
  ...(more.thread === undefined ? {} : { thread: more.thread }),
});
const person = (seq: number, text: string): ThreadItem => ({ kind: "person", key: `p${seq}`, text, status: "sent", seq });
const card = (cardId: string, ask?: string, root?: string): ApprovalView =>
  ({ cardId, expires: 0, words: ask === undefined ? undefined : { ask }, ...(root === undefined ? {} : { root }) }) as unknown as ApprovalView;

function snapshot(items: ThreadItem[], approvals: ApprovalView[] = [], isSynced = true): WatchedSnapshot {
  return { items, approvals, isSynced };
}

describe("what the desktop window tells the system", () => {
  it("is nothing the sync brought, and each new message of your Sylo's once it is whole", () => {
    const watch = new NoticeWatch();
    const kept = [sylo(1, "Morning!"), person(2, "Book Nopi"), sylo(3, "On it")];
    expect(watch.take(snapshot(kept, [], false))).toEqual([]);
    expect(watch.take(snapshot(kept)), "what the sync brought is what the person had").toEqual([]);
    expect(watch.take(snapshot([...kept, person(4, "for 8 please")])), "the person's own words are never news").toEqual([]);
    expect(watch.take(snapshot([...kept, sylo(5, "Booked for **8**", { isStreaming: true })])), "not while it streams").toEqual([]);
    expect(watch.take(snapshot([...kept, sylo(5, "Booked for **8** at [Nopi](https://nopi.example)")]))).toEqual([
      { kind: "message", text: "Booked for 8 at Nopi", chat: "main" },
    ]);
    expect(watch.take(snapshot([...kept, sylo(5, "Booked for 8 at Nopi")])), "once").toEqual([]);
    expect(watch.take(snapshot([sylo(6, "Here's the menu", { thread: "side_7f3a" })]))).toEqual([
      { kind: "message", text: "Here's the menu", chat: "side_7f3a" },
    ]);
    expect(watch.take(snapshot([sylo(7, "x", { thread: "../../etc" })]))[0]?.chat, "an odd chat id is told as the main chat").toBe("main");
  });

  it("is nothing for a task's progress line, which is the step chip in the chat, though the next message of the task is news", () => {
    const watch = new NoticeWatch();
    expect(watch.take(snapshot([sylo(1, "Morning!")]))).toEqual([]);
    const progress = { ...sylo(2, "Checking the prices"), key: syloKey("progress-id4"), runId: "r1" } as ThreadItem;
    expect(watch.take(snapshot([sylo(1, "Morning!"), progress]))).toEqual([]);
    expect(watch.take(snapshot([sylo(1, "Morning!"), progress, sylo(3, "Two direct flights.")]))).toEqual([
      { kind: "message", text: "Two direct flights.", chat: "main" },
    ]);
  });

  it("starts again from each new connection's sync", () => {
    const watch = new NoticeWatch();
    watch.take(snapshot([sylo(1, "Hi")]));
    expect(watch.take(snapshot([sylo(1, "Hi"), sylo(2, "Back")], [], false)), "while it reconnects, nothing").toEqual([]);
    expect(watch.take(snapshot([sylo(1, "Hi"), sylo(2, "Back")])), "what came while away came with the sync").toEqual([]);
    expect(watch.take(snapshot([sylo(1, "Hi"), sylo(2, "Back"), sylo(3, "New")]))).toEqual([{ kind: "message", text: "New", chat: "main" }]);
  });

  it("tells a card your Sylo opens, once, and never a revised one again", () => {
    const watch = new NoticeWatch();
    watch.take(snapshot([], [card("c1", "pay Thames Water")]));
    expect(watch.take(snapshot([], [card("c1", "pay Thames Water"), card("c2", "send a message")]))).toEqual([
      { kind: "card", text: "Asks to send a message", chat: "main" },
    ]);
    expect(watch.take(snapshot([], [card("c1", "pay Thames Water"), card("c2", "send a message")]))).toEqual([]);
    expect(watch.take(snapshot([], [card("c3", "send an email", "c2")])), "the same card, revised").toEqual([]);
    expect(watch.take(snapshot([], [card("c4")]))).toEqual([{ kind: "card", text: "", chat: "main" }]);
  });

  it("makes one notification of a burst: the strongest kind, its newest words", () => {
    const messages = [
      { kind: "message", text: "Found three tables", chat: "main" },
      { kind: "message", text: "Nopi has one at 8", chat: "main" },
    ] as const;
    expect(burstNotice(messages, "Hedgie")).toEqual({ kind: "message", title: "Hedgie", body: "Nopi has one at 8", chat: "main" });
    expect(burstNotice([...messages, { kind: "card", text: "Asks to book a table", chat: "main" }, messages[0]], undefined)).toEqual({
      kind: "card",
      title: "",
      body: "Asks to book a table",
      chat: "main",
    });
    expect(burstNotice([], "Hedgie")).toBeUndefined();
  });
});

const signin = (requestId: string, phase: WatchedSignin["phase"], site = "etsy.com", runId = "run-1", cardId = requestId): WatchedSignin => ({
  cardId,
  runId,
  phase,
  site,
});

describe("what the desktop window tells of a sign-in that waits on the person", () => {
  it("tells a card open at the first look once, with the site and nothing else", () => {
    const watch = new SigninWatch();
    const told = watch.take([{ ...signin("r1", "open"), username: "jack@example.com", title: "My Etsy" } as WatchedSignin]);
    expect(told).toEqual([{ kind: "card", text: "Sign in to etsy.com?", chat: "main", signin: "r1" }]);
    expect(JSON.stringify(told)).not.toContain("jack@example.com");
    expect(JSON.stringify(told)).not.toContain("My Etsy");
    expect(watch.take([signin("r1", "open")]), "the same request twice is told once").toEqual([]);
    expect(watch.take([signin("r1", "open"), signin("r2", "open", "trello.com")]).map((one) => one.text)).toEqual(["Sign in to trello.com?"]);
  });

  it("opens the chat the card's task runs in, as the phone's push does, and the main chat only when the run is not known", () => {
    const watch = new SigninWatch();
    const threads: Record<string, string> = { "run-side": "side-1" };
    const told = watch.take(
      [signin("r1", "open", "etsy.com", "run-side"), signin("r2", "open", "trello.com", "run-main"), signin("r3", "open", "zapier.com", "run-unknown")],
      (runId) => threads[runId],
    );
    expect(told.map((one) => [one.signin, one.chat])).toEqual([
      ["r1", "side-1"],
      ["r2", "main"],
      ["r3", "main"],
    ]);
    // the body is the site alone: no username, no title, whatever chat it opens
    expect(told.map((one) => one.text)).toEqual(["Sign in to etsy.com?", "Sign in to trello.com?", "Sign in to zapier.com?"]);
    // a thread that is not a chat's id is the main chat's
    expect(new SigninWatch().take([signin("r4", "open")], () => "not a thread id!")[0]?.chat).toBe("main");
  });

  it("tells a card once for the attempt: a newer request of the same card is not another notice", () => {
    const watch = new SigninWatch();
    expect(watch.take([signin("r1", "open", "etsy.com", "run-1", "card-1")]).map((one) => one.signin)).toEqual(["card-1"]);
    // the code step replaces the card's request in place: a new requestId, the same card
    expect(watch.take([signin("r2", "open", "etsy.com", "run-1", "card-1")]), "same card, new request").toEqual([]);
    expect(
      watch.take([signin("r3", "open", "trello.com", "run-2", "card-2")]).map((one) => one.signin),
      "another attempt is another card",
    ).toEqual(["card-2"]);
  });

  it("never tells one this device answered by itself, or one that is over", () => {
    const watch = new SigninWatch();
    const rest = ["checking", "sent", "filling", "filled", "failed", "declined", "taken", "ended", "expired", "elsewhere", "gone"] as const;
    expect(watch.take(rest.map((phase, at) => signin(`r${at}`, phase)))).toEqual([]);
  });

  it("is told with the card strength, titled with your Sylo's name", () => {
    const watch = new SigninWatch();
    expect(burstNotice([{ kind: "message", text: "Hi", chat: "main" }, ...watch.take([signin("r1", "open")])], "Hedgie")).toEqual({
      kind: "card",
      title: "Hedgie",
      body: "Sign in to etsy.com?",
      chat: "main",
    });
  });
});

describe("a click on a desktop notice", () => {
  // the wiring of SessionBridge: the native click returns the kind alone, and the tap goes through the phone's own route (held-link's routeNotice adds only the Android record, which a desktop has none of)
  function click(kind: string): { route: string | undefined; opened: MessageTarget[] } {
    const opened: MessageTarget[] = [];
    let route: string | undefined;
    const taps = new TapRouting((_kind, link) => {
      route = link === undefined ? undefined : routeNoticeLink(link, (target) => opened.push(target));
    });
    taps.setReadiness("open");
    taps.heard({ kind, id: undefined, link: desktopClickLink(kind) });
    return { route, opened };
  }

  it("on a card lands on the card as a phone's nameless tap does, never on whichever chat the window last showed", () => {
    expect(click("card")).toEqual({ route: "/chat", opened: [{ seq: 0, card: {} }] });
    // a second click opens it again (no click is swallowed as already opened)
    expect(click("card").opened).toHaveLength(1);
  });

  it("on a message or a task opens no card", () => {
    expect(click("message").opened).toEqual([]);
    expect(click("task").opened).toEqual([]);
  });

  it("is wired into the window's click listener", () => {
    const bridge = readFileSync(new URL("../../session/owner.ts", import.meta.url), "utf8");
    expect(bridge).toMatch(/onNotificationClick\(\(kind\) => taps\.heard\(\{[^}]*link: desktopClickLink\(kind\)/);
  });
});
