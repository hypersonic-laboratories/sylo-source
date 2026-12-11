import { describe, expect, it } from "vitest";

import { thisScreen } from "@/core/browser/screen";
import type { BrowserTask } from "@/core/browser/tasks";
import type { PayCard } from "@/core/vault/pay-core";
import type { AssistantItem, ChatItem } from "@/features/chat/store";
// relative: the app's tests run these rows without the bundler's `@/` paths
import { browserTaskRows } from "../chat/browser/live/items.ts";
import { payPlacer } from "../chat/browser/live/pays.ts";
import { standingOf } from "../chat/cards/browser/standing.ts";
import type { BrowserRecord } from "./browserRecords.ts";
import { earlierTitle, isOpen, taskRows, titleOf } from "./browserRows.ts";
import { awaitsStill, pausedStill, toneOf, toneWord } from "./computers.ts";

function turn(id: string, at: number, browser: NonNullable<AssistantItem["browser"]>, extra: Partial<AssistantItem> = {}): ChatItem {
  return {
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text: "",
    textAt: at,
    textDone: true,
    phase: "done",
    completedAt: null,
    workedMs: null,
    browser,
    ...extra,
  } as AssistantItem;
}

const session = (site: string, title: string) => ({ id: `s-${site}`, site: { domain: site }, title, url: site });

describe("the Computer tab's browser rows", () => {
  it("has none for a chat with no browser", () => {
    expect(taskRows([{ kind: "user", id: "u", text: "hi", at: 1 }])).toEqual([]);
  });

  it("says what an open task is doing, and where", () => {
    const rows = taskRows([
      turn("t1", 100, {
        session: session("tap.pt", "Compare flights"),
        at: 100,
        action: "Searching fares",
        log: [{ action: "Opened tap.pt", url: "tap.pt", at: 100 }],
      }),
    ]);
    expect(rows).toEqual([
      {
        id: "t1",
        runId: "t1",
        title: "Compare flights",
        named: true,
        site: "tap.pt",
        sites: ["tap.pt"],
        state: "live",
        line: "Searching fares · tap.pt",
        at: 100,
        inChat: true,
      },
    ]);
  });

  it("says you hold the wheel, and a closed task's sites, once each", () => {
    const rows = taskRows([
      turn("a", 100, { session: session("a.com", "Held"), at: 100, control: { since: 150 } }),
      turn("b", 200, {
        session: session("b.com", "Done one"),
        at: 200,
        closedAt: 300,
        log: [
          { action: "Opened a.com", url: "a.com", at: 200 },
          { action: "Opened b.com", url: "b.com", at: 210 },
          { action: "Opened a.com", url: "a.com", at: 220 },
          { action: "Opened c.com", url: "c.com", at: 230 },
        ],
      }),
    ]);
    expect(rows.map((r) => [r.id, r.state, r.line])).toEqual([
      ["a", "yours", "You have control on a.com"],
      ["b", "done", "Done · a.com, b.com and 1 more"],
    ]);
  });

  it("puts open tasks first, then closed ones newest first; a stop and an unused close read as such", () => {
    const rows = taskRows([
      turn("old", 100, { session: session("o.com", "Old"), at: 100, closedAt: 120 }),
      turn("stopped", 300, { session: session("s.com", "Stopped"), at: 300, closedAt: 320 }, { phase: "stopped" }),
      turn("unused", 200, { session: session("", "Your browser"), at: 200, closedAt: 250, closedNote: "Your browser closed after going unused" }),
      turn("now", 50, { session: session("n.com", "Now"), at: 50 }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["now", "stopped", "unused", "old"]);
    expect(rows.find((r) => r.id === "stopped")?.line).toBe("Stopped · s.com");
    expect(rows.find((r) => r.id === "unused")?.line).toBe("Your browser closed after going unused");
    expect(rows.filter(isOpen).map((r) => r.id)).toEqual(["now"]);
  });

  it("names a browser open on a blank tab without a site", () => {
    const [row] = taskRows([turn("blank", 10, { session: session("", ""), at: 10 })]);
    expect(row).toMatchObject({ title: "Browsing the web", site: "", state: "live", line: "Starting" });
  });

  it("never titles a row with the placeholder: a task opened without a title is named for where it went", () => {
    expect(titleOf("Your browser", "news.ycombinator.com")).toBe("Browsing news.ycombinator.com");
    expect(titleOf(" your browser ", "")).toBe("Browsing the web");
    expect(titleOf(undefined, "")).toBe("Browsing the web");
    expect(titleOf("Toronto weather", "weather.gc.ca")).toBe("Toronto weather");
  });
});

const record = (runId: string, over: Partial<BrowserRecord> = {}): BrowserRecord => ({
  runId,
  title: "Top Hacker News story",
  startedAt: 1_000,
  endedAt: 2_000,
  outcome: "done",
  sites: ["news.ycombinator.com", "github.com"],
  ...over,
});

describe("the rows after a reload: the Sylo's record of tasks that ended", () => {
  it("lists a finished task from the record when the chat holds nothing, with what it reached and how it ended", () => {
    const rows = taskRows([], [record("run-1"), record("run-2", { outcome: "stopped", sites: ["weather.gc.ca"], startedAt: 3_000, endedAt: 4_000 })]);
    expect(rows.map((r) => [r.id, r.runId, r.state, r.line, r.inChat, r.endedAt])).toEqual([
      ["run-2", "run-2", "stopped", "Stopped · weather.gc.ca", false, 4_000],
      ["run-1", "run-1", "done", "Done · news.ycombinator.com and github.com", false, 2_000],
    ]);
  });

  it("lists a task once when the chat and the record both hold it, from the chat row", () => {
    const rows = taskRows(
      [turn("browser-task:run-1", 1_000, { session: session("news.ycombinator.com", "Top Hacker News story"), at: 1_000, closedAt: 2_000, run: "run-1" })],
      [record("run-1")],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "browser-task:run-1", runId: "run-1", inChat: true });
  });

  it("reads a task the Sylo's record says ended as ended, even when this device never heard its end", () => {
    const rows = taskRows(
      [turn("browser-task:run-1", 1_000, { session: session("news.ycombinator.com", "Top Hacker News story"), at: 1_000, run: "run-1", runState: "running" })],
      [record("run-1")],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "browser-task:run-1", runId: "run-1", state: "done", inChat: true, endedAt: 2_000 });
    expect(isOpen(rows[0]!)).toBe(false);
  });

  it("takes the words that started a task from before the task began", () => {
    const rows = taskRows([
      { kind: "user", id: "u1", text: "Book me a table", at: 900 },
      { kind: "user", id: "u2", text: "Also, what is the weather", at: 2_000 },
      turn("browser-task:run-1", 3_000, { session: session("a.com", "Book"), at: 1_000, run: "run-1", runState: "waiting" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "browser-task:run-1", runId: "run-1", asked: "Book me a table" });
  });

  it("keeps a task going when the record is of an earlier run's end", () => {
    const rows = taskRows(
      [turn("browser-task:run-1", 5_000, { session: session("a.com", "More searching"), at: 5_000, run: "run-1", runState: "running" })],
      [record("run-1")],
    );
    expect(rows[0]).toMatchObject({ runId: "run-1", state: "live" });
  });

  it("keeps an open task above the finished ones the record brings back, and reads a failed one as such", () => {
    const rows = taskRows(
      [turn("live", 5_000, { session: session("a.com", "Now"), at: 5_000, run: "run-live" })],
      [record("run-1", { outcome: "failed", sites: [] })],
    );
    expect(rows.map((r) => [r.runId, r.state])).toEqual([
      ["run-live", "live"],
      ["run-1", "failed"],
    ]);
    expect(rows[1]?.line).toBe("Couldn’t finish");
  });

  it("titles a record opened without a title by the site it reached", () => {
    const [row] = taskRows([], [record("run-9", { title: "Your browser", sites: ["iana.org"] })]);
    expect(row?.title).toBe("Browsing iana.org");
  });
});

describe("the row of a browser that has just been started", () => {
  it("says Starting until the task has a site or an action to name, then what it is doing", () => {
    const [fresh] = taskRows([turn("t", 10, { session: session("", "Find the menu"), at: 10 })]);
    expect(fresh).toMatchObject({ title: "Find the menu", state: "live", line: "Starting" });
    const [there] = taskRows([turn("t", 10, { session: session("lume.example", "Find the menu"), at: 10 })]);
    expect(there?.line).toBe("Working on lume.example");
  });
});

describe("the person's own words on a row", () => {
  const user = (id: string, text: string): ChatItem => ({ kind: "user", id, text, at: 1 }) as ChatItem;
  const open = (id: string) => turn(id, 10, { session: session("a.com", "Find the menu"), at: 10 });

  it("is the last message of theirs before the task's turn", () => {
    const [row] = taskRows([user("u1", "Earlier thing"), user("u2", "  Find me\n the menu  "), open("t")]);
    expect(row?.asked).toBe("Find me the menu");
  });

  it("is none when the chat holds no message before it, and none for a task only the Sylo's record holds", () => {
    expect(taskRows([open("t")])[0]?.asked).toBeUndefined();
    expect(taskRows([], [record("run-1")])[0]?.asked).toBeUndefined();
  });

  it("is cut to a short line", () => {
    const [row] = taskRows([user("u", "word ".repeat(200)), open("t")]);
    expect((row?.asked ?? "").length).toBeLessThanOrEqual(280);
    expect(row?.asked?.endsWith("…")).toBe(true);
  });
});

describe("what an earlier task's row is called", () => {
  it("is its own title when that says what it did", () => {
    expect(earlierTitle({ title: "Find the menu", asked: "Find me the menu at Lume", named: true })).toBe("Find the menu");
  });

  it("is the first words of what the person asked when the task came with no title of its own, whatever words the stand-in title has, so earlier rows tell apart", () => {
    expect(earlierTitle({ named: false, title: "In your Chrome", asked: "Sign in to shop.example.com and check my order" })).toBe(
      "Sign in to shop.example.com and check my order",
    );
    expect(earlierTitle({ named: false, title: "In your Chrome on Work Mac", asked: "Open my cart" })).toBe("Open my cart");
    expect(earlierTitle({ named: false, title: "Browsing shop.example.com", asked: "Open my cart" })).toBe("Open my cart");
    const long = earlierTitle({ named: false, title: "In your Chrome", asked: `Check ${"the very long order history ".repeat(10)}` });
    expect(long.length).toBeLessThanOrEqual(61);
    expect(long.endsWith("…")).toBe(true);
  });

  it("keeps a title the task came with, whatever it says: no word of it is read as only a place", () => {
    expect(earlierTitle({ named: true, title: "In your Chrome", asked: "Open my cart" })).toBe("In your Chrome");
    expect(earlierTitle({ named: true, title: "Browsing shop.example.com", asked: "Open my cart" })).toBe("Browsing shop.example.com");
  });

  it("keeps the title for a task whose words the chat no longer holds", () => {
    expect(earlierTitle({ named: false, title: "In your Chrome" })).toBe("In your Chrome");
    expect(earlierTitle({ named: false, title: "In your Chrome", asked: "  " })).toBe("In your Chrome");
  });

  it("marks a task that handed the person its browser: no still of its page will come while it waits", () => {
    const handoff = { request: { kind: "handoff", id: "h1", reason: "Take control." }, at: 101 };
    const question = { request: { kind: "question", id: "q1", text: "Which one?" }, at: 101 };
    const open = (requests: unknown[], extra: object = {}) =>
      taskRows([
        turn(
          "t1",
          100,
          { session: session("bbc.com", "Open BBC"), at: 100, log: [], ...extra } as NonNullable<AssistantItem["browser"]>,
          { requests, phase: "working" } as Partial<AssistantItem>,
        ),
      ]);
    expect(open([handoff])[0]).toMatchObject({ state: "waiting", handedOver: true });
    // a question, or a handed-back request, leaves the page pictured as usual
    expect(open([question])[0]).toMatchObject({ state: "waiting" });
    expect(open([question])[0]?.handedOver).toBeUndefined();
    expect(open([{ ...handoff, answer: { at: 102 } }])[0]?.handedOver).toBeUndefined();
  });

  describe("a task waiting on the person reads Needs you, as the chat's card says it", () => {
    const open = (extra: Partial<AssistantItem> = {}, browser: Partial<NonNullable<AssistantItem["browser"]>> = {}) =>
      turn(
        "t1",
        100,
        { session: session("google.com", "Check my notifications"), at: 100, log: [], run: "r1", runState: "running", ...browser },
        { phase: "working", ...extra },
      );
    const ask = (kind: string) => ({ request: { kind, id: `${kind}-1` }, at: 101 });
    const needsYou = (item: ChatItem) => {
      const row = taskRows([item])[0];
      expect(row).toBeDefined();
      return row!;
    };

    // each kind of ask the card lists (store.ts `openAsks`): a sign-in, a code, a question, a card, its security code, a file, a hand-over
    for (const kind of ["signin", "otp", "choice", "card", "cvc", "file", "handoff"]) {
      it(`for an open ${kind} request`, () => {
        const item = open({ requests: [ask(kind)] } as Partial<AssistantItem>);
        const row = needsYou(item);
        expect(row.state).toBe("waiting");
        expect(row.line).toBe("Waiting for you on google.com");
        expect([toneOf(row), toneWord(toneOf(row))]).toEqual(["needs", "Needs you"]);
        // the same word as the card's corner
        expect(standingOf(item as never)).toBe("needs");
        // its page does not change while it waits: the last still is drawn as it was, never faded
        expect(pausedStill(row)).toBe(true);
      });
    }

    it("for an approval nobody has decided, and not once it is decided", () => {
      const approval = { id: "a1", kind: "send", ask: "send the email" };
      expect(needsYou(open({ approval } as unknown as Partial<AssistantItem>)).state).toBe("waiting");
      expect(needsYou(open({ approval, decision: "approved" } as unknown as Partial<AssistantItem>)).state).toBe("live");
    });

    it("for a task that says it waits though the chat holds no card for it (a sign-in or a question asked in words, the case that read Working)", () => {
      const item = open({}, { runState: "waiting" });
      const row = needsYou(item);
      expect(row).toMatchObject({ state: "waiting", line: "Waiting for you on google.com" });
      expect(row.handedOver).toBeUndefined();
      expect(toneWord(toneOf(row))).toBe("Needs you");
      expect(standingOf(item as never)).toBe("needs");
      // the box pictures it once, and the tile never fades what it holds
      expect(awaitsStill(row)).toBe(true);
      expect(pausedStill(row)).toBe(true);
    });

    it("not for a task that only waits in line for a browser, nor one working, nor once the answer is in", () => {
      expect(needsYou(open({}, { runState: "waiting", queued: true })).state).toBe("live");
      expect(needsYou(open({}, { runState: "running" })).state).toBe("live");
      expect(needsYou(open({ requests: [{ ...ask("signin"), answer: { at: 102 } }] } as Partial<AssistantItem>)).state).toBe("live");
    });

    it("the person holding the browser is You have control, even while the task still says it waits", () => {
      const item = open({}, { runState: "waiting", control: { since: 150 } });
      expect(needsYou(item)).toMatchObject({ state: "yours", line: "You have control on google.com" });
      expect(standingOf(item as never)).toBe("yours");
    });

    it("a hold the run says another screen has is Held on another screen, in the row and for the tile; this screen's own keeps You have control", () => {
      const other = needsYou(open({}, { runState: "waiting", control: { since: 150, by: "BBBBBBBBBBBBBBBBBBBBBB" } }));
      expect(other).toMatchObject({ state: "yours", line: "Held on another screen on google.com", elsewhere: true });
      expect(toneWord(toneOf(other), other.elsewhere === true)).toBe("Held on another screen");
      const mine = needsYou(open({}, { runState: "waiting", control: { since: 150, by: thisScreen() } }));
      expect(mine).toMatchObject({ state: "yours", line: "You have control on google.com" });
      expect(mine.elsewhere).toBeUndefined();
    });

    it("marks a sign-in or a hand-over as handed over, and a plain wait as not", () => {
      expect(needsYou(open({ requests: [ask("signin")] } as Partial<AssistantItem>)).handedOver).toBe(true);
      expect(needsYou(open({ requests: [ask("handoff")] } as Partial<AssistantItem>)).handedOver).toBe(true);
      expect(needsYou(open({ requests: [ask("choice")] } as Partial<AssistantItem>)).handedOver).toBeUndefined();
    });
  });

  describe("a purchase waiting on the person's sheet", () => {
    const at = Date.UTC(2026, 10, 1, 12, 0, 0);
    const task: BrowserTask = { runId: "run-1", title: "Buying a backpack", startedAt: at, state: "running", visits: [], labels: [], asks: [] };
    const pay = (change: Partial<PayCard> = {}): PayCard => ({
      requestId: "pay-1",
      runId: "run-1",
      phase: "open",
      site: "shop.example.com",
      merchant: "example.com",
      amount: 4599,
      amountFrom: "processor",
      asked: 1,
      link: "up",
      currency: "USD",
      expires: at + 600_000,
      cards: [
        { id: "card-1", brand: "visa", last4: "4242", month: 8, year: 2031, name: "Ana Lopez", title: "Travel", at },
        { id: "card-2", brand: "mastercard", last4: "5100", month: 3, year: 2030, name: "Ana Lopez", title: "Work", at },
      ],
      ...change,
    });
    const rowOf = (card: PayCard) => browserTaskRows([task], null, undefined, payPlacer(() => at + 1).place([card], [task], {})).at(-1) as ChatItem;

    it("reads Needs you with two cards to choose from, on the one payment row the sheet leaves in the chat", () => {
      const item = rowOf(pay());
      expect((item as AssistantItem).requests?.map((each) => each.request.kind)).toEqual(["card"]);
      expect(taskRows([item])[0]).toMatchObject({ state: "waiting" });
      expect(standingOf(item as never)).toBe("needs");
    });

    it("stops reading Needs you once the payment is paid", () => {
      const item = rowOf(pay({ phase: "paid", cards: [], picked: "card-2" }));
      expect(taskRows([item])[0]?.state).not.toBe("waiting");
    });
  });
});
