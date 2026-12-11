// A real browser task as the store's rows hold one: its row where the chat stood at its latest ask (its start until it asks), its hand-overs as
// "Your turn" cards, and only in the thread it started in. The chat draws no card for the browser itself (../../list-items.ts).
import { describe, expect, it } from "vitest";

import type { BrowserTask } from "@/core/browser/tasks";
import type { SigninCard } from "@/core/vault/signin-core";
import { taskIn } from "../../../background/task";
import { heard } from "../../../things/runs";
import { requestCards } from "../../cards/browser/standing";
import type { ChatItem } from "../../store";

import {
  browserTaskRows,
  CLOSED_UNUSED,
  ENDED_BY_CLOSE,
  ENDED_BY_STOP,
  rowOf,
  runOfAddress,
  runOfRow,
  signinAnswer,
  standaloneRow,
  withBrowserTasks,
} from "./items";
import { signinPlacer } from "./signins";

const AT = Date.UTC(2026, 9, 17, 12, 0, 0);

const task = (change: Partial<BrowserTask> = {}): BrowserTask => ({
  runId: "run-1",
  title: "Buying a backpack",
  startedAt: AT,
  state: "running",
  visits: [],
  labels: [],
  asks: [],
  ...change,
});

const user = (id: string, at: number): ChatItem => ({ kind: "user", id, text: id, at });

describe("a browser task's row", () => {
  it("carries the task's card, with the site it's on, the sites it reached and its latest words", () => {
    const [row] = browserTaskRows(
      [
        task({
          label: "On saucedemo.com",
          site: "saucedemo.com",
          visits: [
            { site: "example.com", at: AT + 1 },
            { site: "saucedemo.com", at: AT + 2 },
          ],
        }),
      ],
      null,
    );
    expect(row).toMatchObject({ kind: "assistant", id: "browser-task:run-1", text: "", textDone: true, phase: "done", completedAt: null });
    expect(row?.browser).toEqual({
      session: { id: "run-1", site: { domain: "saucedemo.com" }, title: "Buying a backpack", url: "saucedemo.com" },
      at: AT,
      action: "On saucedemo.com",
      log: [
        { action: "Opened example.com", url: "example.com", at: AT + 1 },
        { action: "Opened saucedemo.com", url: "saucedemo.com", at: AT + 2 },
      ],
      control: null,
      run: "run-1",
      runState: "running",
    });
    expect(row?.requests).toBeUndefined();
  });

  it("names the site it was sent to once it ended, not the one it stood on last, and the one it is on while it works", () => {
    const visits = [
      { site: "news.ycombinator.com", at: AT + 1 },
      { site: "openai.com", at: AT + 2 },
      { site: "github.com", at: AT + 3 },
      { site: "openai.com", at: AT + 4 },
    ];
    const [going] = browserTaskRows([task({ site: "openai.com", visits })], null);
    expect(going?.browser?.session).toMatchObject({ site: { domain: "openai.com" }, url: "openai.com" });
    const [ended] = browserTaskRows([task({ site: "openai.com", visits, ended: { outcome: "done", at: AT + 9 } })], null);
    expect(ended?.browser?.session).toMatchObject({ site: { domain: "news.ycombinator.com" }, url: "news.ycombinator.com" });
    // a sign-in, consent or search page it started on is not where it was sent; a task that reached nothing else keeps its first
    const through = (sites: string[]) =>
      browserTaskRows([task({ visits: sites.map((site, i) => ({ site, at: AT + i + 1 })), ended: { outcome: "done", at: AT + 9 } })], null)[0]?.browser?.session
        .url;
    expect(through(["accounts.google.com", "mail.google.com", "accounts.google.com"])).toBe("mail.google.com");
    expect(through(["google.com", "airline.example", "google.com"])).toBe("airline.example");
    expect(through(["login.microsoftonline.com", "consent.youtube.com"])).toBe("login.microsoftonline.com");
    // a task whose record holds no visit names the site its updates last said
    const [bare] = browserTaskRows([task({ site: "openai.com", ended: { outcome: "done", at: AT + 9 } })], null);
    expect(bare?.browser?.session).toMatchObject({ site: { domain: "openai.com" } });
  });

  it("carries the task's own state while it is open, for the full view's header, and none once it ended", () => {
    const [working] = browserTaskRows([task({ state: "running" })], null);
    expect(working?.browser?.runState).toBe("running");
    const [waiting] = browserTaskRows([task({ state: "waiting" })], null);
    expect(waiting?.browser?.runState).toBe("waiting");
    const [ended] = browserTaskRows([task({ ended: { outcome: "done", at: AT + 9 } })], null);
    expect(ended?.browser?.runState).toBeUndefined();
  });

  it("marks a task that waits in line for a browser, by the one test the Watch pane uses, and no other waiting task", () => {
    const [line] = browserTaskRows([task({ state: "waiting", label: "Waiting for the browser" })], null);
    expect(line?.browser?.queued).toBe(true);
    const [room] = browserTaskRows([task({ state: "waiting", label: "Waiting for other tasks" })], null);
    expect(room?.browser?.queued).toBe(true);
    const [asks] = browserTaskRows([task({ state: "waiting", label: "Asked you a question" })], null);
    expect(asks?.browser?.queued).toBeUndefined();
    const [held] = browserTaskRows([task({ state: "waiting", label: "Waiting for the browser", control: { since: AT } })], null);
    expect(held?.browser?.queued).toBeUndefined();
    const [ended] = browserTaskRows([task({ state: "waiting", label: "Waiting for the browser", ended: { outcome: "done", at: AT + 9 } })], null);
    expect(ended?.browser?.queued).toBeUndefined();
  });

  it("shows each hand-over as a card for the site, answered as the task said, and the person holding the browser", () => {
    const asks = [
      { id: "handover-run-1-1", since: AT + 5, site: "saucedemo.com", answer: { outcome: "declined" as const, at: AT + 6 } },
      { id: "handover-run-1-2", since: AT + 7 },
    ];
    const row = browserTaskRows([task({ asks, control: { since: AT + 8 } })], null).at(-1);
    expect(row?.requests).toEqual([
      {
        request: { kind: "handoff", id: "handover-run-1-1", reason: "Take control for the next step on saucedemo.com.", site: { domain: "saucedemo.com" } },
        at: AT + 5,
        answer: { outcome: "declined", at: AT + 6 },
      },
      { request: { kind: "handoff", id: "handover-run-1-2", reason: "Take control for the next step." }, at: AT + 7 },
    ]);
    expect(row?.browser?.control).toEqual({ since: AT + 8 });
  });

  it("closes a hand-over a stop ended, saying so to its card, and keeps one the person answered as they did", () => {
    const asks = [
      { id: "handover-run-1-1", since: AT + 5, answer: { outcome: "done" as const, at: AT + 6 } },
      { id: "handover-run-1-2", since: AT + 7, answer: { outcome: "stopped" as const, at: AT + 9 } },
    ];
    const row = browserTaskRows([task({ asks, ended: { outcome: "stopped", at: AT + 9 } })], null).at(-1);
    expect(row?.requests?.map((each) => each.answer)).toEqual([
      { outcome: "done", at: AT + 6 },
      { outcome: "done", at: AT + 9, picked: [ENDED_BY_STOP] },
    ]);
  });

  it("names no site while the task has none, and the site of its last page once its update names none", () => {
    const [none] = browserTaskRows([task()], null);
    expect(none?.browser?.session).toMatchObject({ site: { domain: "" }, url: "" });
    const [last] = browserTaskRows([task({ visits: [{ site: "saucedemo.com", at: AT + 1 }] })], null);
    expect(last?.browser?.session).toMatchObject({ site: { domain: "saucedemo.com" }, url: "saucedemo.com" });
  });

  it("becomes the task's record when it ends, stopped or done, and holds no control after", () => {
    const [stopped] = browserTaskRows([task({ ended: { outcome: "stopped", at: AT + 9 }, control: { since: AT + 8 } })], null);
    expect(stopped).toMatchObject({ phase: "stopped", completedAt: AT + 9, browser: { closedAt: AT + 9, control: null } });
    const [done] = browserTaskRows([task({ ended: { outcome: "failed", at: AT + 9 } })], null);
    expect(done?.phase).toBe("done");
  });

  it("reads as the person's own browser, open for them, while it is one, and says so on a blank tab with no site", () => {
    const asks = [{ id: "handover-run-1-1", since: AT + 5, site: "lume.example.com", open: true as const }];
    const open = browserTaskRows([task({ title: "Your browser", open: true, state: "waiting", site: "lume.example.com", asks })], null).at(-1);
    expect(open?.requests).toEqual([
      {
        request: {
          kind: "handoff",
          id: "handover-run-1-1",
          reason: "Your browser is open on lume.example.com.",
          site: { domain: "lume.example.com" },
          opened: true,
        },
        at: AT + 5,
      },
    ]);
    expect(open?.browser?.action).toBeUndefined();
    const blank = browserTaskRows([task({ open: true, state: "waiting", asks: [{ id: "handover-run-1-1", since: AT + 5, open: true }] })], null).at(-1);
    expect(blank?.browser?.action).toBe("Your browser is open");
    expect(blank?.requests?.[0]?.request).toMatchObject({ reason: "Your browser is open.", opened: true });
  });

  it("carries on the hand-over's card that the step waits on the Vault, for a browser's web login to say so (rule 915)", () => {
    const asks = [{ id: "handover-run-1-1", since: AT + 5, site: "notion.so", vault: true as const }];
    const row = browserTaskRows([task({ state: "waiting", site: "notion.so", asks })], null).at(-1);
    expect(row?.requests?.[0]?.request).toMatchObject({ kind: "handoff", vault: true });
    const plain = browserTaskRows(
      [task({ state: "waiting", site: "notion.so", asks: [{ id: "handover-run-1-1", since: AT + 5, site: "notion.so" }] })],
      null,
    ).at(-1);
    expect(plain?.requests?.[0]?.request).not.toHaveProperty("vault");
  });

  it("says in its record that an opened browser closed for going unused", () => {
    const [unused] = browserTaskRows([task({ open: true, ended: { outcome: "done", at: AT + 9, reason: "unused" } })], null);
    expect(unused?.browser).toMatchObject({ closedAt: AT + 9, closedNote: CLOSED_UNUSED() });
    const [handedBack] = browserTaskRows([task({ open: true, ended: { outcome: "done", at: AT + 9 } })], null);
    expect(handedBack?.browser?.closedNote).toBeUndefined();
    const asks = [{ id: "handover-run-1-1", since: AT + 5, open: true as const, answer: { outcome: "closed" as const, at: AT + 9 } }];
    const closed = browserTaskRows([task({ open: true, asks, ended: { outcome: "done", at: AT + 9, reason: "unused" } })], null).at(-1);
    expect(closed?.requests?.[0]?.answer).toEqual({ outcome: "done", at: AT + 9, picked: [ENDED_BY_CLOSE] });
  });

  it("is in the thread its task started in alone", () => {
    const tasks = [task(), task({ runId: "run-2", thread: "side-1" })];
    expect(browserTaskRows(tasks, null).map((row) => row.id)).toEqual(["browser-task:run-1"]);
    expect(browserTaskRows(tasks, "side-1").map((row) => row.id)).toEqual(["browser-task:run-2"]);
  });

  it("is built on its own for a task of another chat, with the browser its detail and full view need", () => {
    const other = task({ runId: "run-2", thread: "side-1", site: "lume.pt", label: "Picking the table", control: { since: AT + 5 } });
    expect(browserTaskRows([other], null)).toEqual([]);
    const row = standaloneRow(other);
    expect(row).toMatchObject({
      id: "browser-task:run-2",
      browser: { run: "run-2", session: { id: "run-2", url: "lume.pt" }, action: "Picking the table", control: { since: AT + 5 } },
    });
    expect(runOfRow(row?.id)).toBe("run-2");
  });
});

describe("placing a task's row", () => {
  it("goes after the last row from before the task started, ahead of a reply still in waiting", () => {
    const rows = browserTaskRows([task({ startedAt: AT + 10 })], null);
    const waiting: ChatItem = {
      kind: "assistant",
      id: "waiting",
      trigger: "message",
      startedAt: AT + 30,
      firstEventAt: null,
      steps: [],
      text: "",
      textAt: AT + 30,
      textDone: false,
      phase: "waiting",
      completedAt: null,
    };
    const items = [user("a", AT), user("b", AT + 20), waiting];
    expect(withBrowserTasks(items, rows).map((item) => item.id)).toEqual(["a", "browser-task:run-1", "b", "waiting"]);
    expect(withBrowserTasks([user("a", AT), waiting], rows).map((item) => item.id)).toEqual(["a", "browser-task:run-1", "waiting"]);
    expect(withBrowserTasks(items, [])).toBe(items);
  });
});

describe("a sign-in request on a task's row", () => {
  const card = (change: Partial<SigninCard> = {}): SigninCard => ({
    requestId: "req-1",
    cardId: "req-1",
    runId: "run-1",
    phase: "open",
    field: "password",
    site: "login.example.com",
    top: "www.example.com",
    username: true,
    expires: AT + 540_000,
    offers: { saved: [], seeds: [], mail: false, form: true },
    where: { kind: "cloud" },
    ...change,
  });

  it("stands in for the hand-over it came with, as the sign-in card, its words from the request alone", () => {
    const asks = [
      { id: "handover-run-1-1", since: AT + 1, answer: { outcome: "done" as const, at: AT + 2 } },
      { id: "handover-run-1-2", since: AT + 5 },
    ];
    const tasks = [task({ state: "waiting", asks })];
    const placed = signinPlacer(() => AT + 6).place([card()], tasks);
    const row = browserTaskRows(tasks, null, placed).at(-1);
    expect(row?.requests?.map((r) => r.request.id)).toEqual(["handover-run-1-1", "req-1"]);
    expect(row?.requests?.[1]).toEqual({
      request: { kind: "signin", id: "req-1", site: { domain: "login.example.com" }, purpose: "sign you in on www.example.com", field: "password", live: true },
      at: AT + 6,
    });
    // placed again later, it keeps when it was first heard and the hand-over it stands in for
    const again = signinPlacer(() => AT + 9);
    again.place([card()], tasks);
    const later = browserTaskRows(tasks, null, again.place([card({ phase: "checking" })], tasks)).at(-1);
    expect(later?.requests?.map((r) => r.request.id)).toEqual(["handover-run-1-1", "req-1"]);
  });

  it("hides a card the last sync did not name, shows the hand-over it came with meanwhile, and shows the card again when the request is heard", () => {
    const asks = [{ id: "handover-run-1-1", since: AT + 1 }];
    const tasks = [task({ state: "waiting", asks })];
    const placer = signinPlacer(() => AT + 2);
    const hidden = browserTaskRows(tasks, null, placer.place([card({ phase: "gone" })], tasks)).at(-1);
    expect(hidden?.requests?.map((r) => r.request.id)).toEqual(["handover-run-1-1"]);
    expect(signinAnswer(card({ phase: "gone" }), AT)).toBeUndefined();
    const back = browserTaskRows(tasks, null, placer.place([card()], tasks)).at(-1);
    expect(back?.requests?.map((r) => r.request.id)).toEqual(["req-1"]);
  });

  it("reads as answered only once it is over and nothing more is asked", () => {
    expect(signinAnswer(card(), AT)).toBeUndefined();
    expect(signinAnswer(card({ phase: "filling" }), AT)).toBeUndefined();
    expect(signinAnswer(card({ phase: "filled", answered: "saved" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["saved"] });
    expect(signinAnswer(card({ phase: "filled", answered: "typed", keep: "ask" }), AT)).toBeUndefined();
    expect(signinAnswer(card({ phase: "filled", answered: "typed", keep: "kept" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["new"] });
    expect(signinAnswer(card({ phase: "filled", answered: "typed", keep: "not_kept" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["typed"] });
    expect(signinAnswer(card({ phase: "taken" }), AT)?.outcome).toBe("yourself");
    expect(signinAnswer(card({ phase: "declined" }), AT)?.outcome).toBe("declined");
    // an answer given and not yet settled waits; a Not now given and not yet settled is already the person's word
    expect(signinAnswer(card({ phase: "sent", answered: "saved" }), AT)).toBeUndefined();
    expect(signinAnswer(card({ phase: "sent", answered: "declined" }), AT)).toEqual({ outcome: "declined", at: AT });
    expect(signinAnswer(card({ phase: "failed", code: "bad_seal" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["failed"] });
    expect(signinAnswer(card({ phase: "elsewhere" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["elsewhere"] });
  });

  it("reads a link's request as opened once the box opened it, and as the others otherwise", () => {
    expect(signinAnswer(card({ link: true, field: "code" }), AT)).toBeUndefined();
    expect(signinAnswer(card({ link: true, field: "code", phase: "filled" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["opened"] });
    expect(signinAnswer(card({ link: true, field: "code", phase: "failed" }), AT)).toEqual({ outcome: "done", at: AT, picked: ["failed"] });
    expect(signinAnswer(card({ link: true, field: "code", phase: "taken" }), AT)?.outcome).toBe("yourself");
  });
});

describe("a task that asks for the person after the chat has moved on", () => {
  const visits = [
    { site: "opentable.com", at: AT + 1 },
    { site: "opentable.com/booking", at: AT + 2 },
  ];
  const ask = (n: number, since: number, change: Partial<BrowserTask["asks"][number]> = {}) => ({ id: `handover-run-1-${n}`, since, ...change });
  const card: SigninCard = {
    requestId: "req-1",
    cardId: "req-1",
    runId: "run-1",
    phase: "open",
    field: "password",
    site: "login.example.com",
    top: "www.example.com",
    username: true,
    expires: AT + 540_000,
    offers: { saved: [], seeds: [], mail: false, form: true },
    where: { kind: "cloud" },
  };
  const live = (rows: readonly { browser?: { run?: string } }[]) => rows.filter((row) => row.browser?.run !== undefined);

  it("puts its row at its latest ask, so the card comes up at the bottom when it asks", () => {
    const rows = browserTaskRows([task({ site: "opentable.com", visits, state: "waiting", asks: [ask(1, AT + 5_000, { site: "opentable.com" })] })], null);
    expect(rows).toHaveLength(1);
    expect(rows.at(-1)).toMatchObject({ id: rowOf("run-1"), startedAt: AT + 5_000, textAt: AT + 5_000 });
    // the task itself still began at its start
    expect(rows.at(-1)?.browser?.at).toBe(AT);
    const items = [user("a", AT - 10), user("b", AT + 100), user("c", AT + 4_000)];
    expect(withBrowserTasks(items, rows).map((item) => item.id)).toEqual(["a", "b", "c", "browser-task:run-1"]);
  });

  it("is one row, whatever it has asked, with every ask on it and no record line left for an earlier place", () => {
    const asks = [ask(1, AT + 5_000, { answer: { outcome: "done", at: AT + 6_000 } }), ask(2, AT + 9_000)];
    const rows = browserTaskRows([task({ site: "opentable.com", state: "waiting", asks })], null);
    expect(rows.map((row) => row.id)).toEqual(["browser-task:run-1"]);
    expect(rows.map((row) => row.startedAt)).toEqual([AT + 9_000]);
    expect(live(rows)).toHaveLength(1);
    expect(rows.at(-1)?.requests?.map((each) => each.request.id)).toEqual(["handover-run-1-1", "handover-run-1-2"]);
    expect(runOfRow(rows[0]?.id)).toBe("run-1");
  });

  it("stands where a sign-in was heard", () => {
    const tasks = [task({ state: "waiting", asks: [ask(1, AT + 1)] })];
    const rows = browserTaskRows(tasks, null, signinPlacer(() => AT + 8_000).place([card], tasks));
    expect(rows.map((row) => row.id)).toEqual(["browser-task:run-1"]);
    expect(rows.at(-1)?.startedAt).toBe(AT + 8_000);
    expect(rows.at(-1)?.requests?.map((each) => each.request.id)).toEqual(["req-1"]);
  });

  it("says nothing more of a task that asked for nothing: one row, at its start", () => {
    const rows = browserTaskRows([task({ visits })], null);
    expect(rows.map((row) => [row.id, row.startedAt])).toEqual([["browser-task:run-1", AT]]);
  });

  it("settles into its record when it ends, at the place of its last ask", () => {
    const asks = [ask(1, AT + 5_000, { answer: { outcome: "done", at: AT + 6_000 } }), ask(2, AT + 9_000, { answer: { outcome: "stopped", at: AT + 12_000 } })];
    const rows = browserTaskRows([task({ site: "opentable.com", asks, ended: { outcome: "stopped", at: AT + 12_000 } })], null);
    expect(rows.map((row) => row.id)).toEqual(["browser-task:run-1"]);
    expect(rows.at(-1)).toMatchObject({ phase: "stopped", completedAt: AT + 12_000, startedAt: AT + 9_000, browser: { closedAt: AT + 12_000 } });
    expect(rows.at(-1)?.browser?.runState).toBeUndefined();
  });
});

describe("a browser task's title", () => {
  it("is written once for the card, the task's row and the task's sheet, however the run spelled it", () => {
    const run = {
      runId: "run-1",
      title: "  booking a table at Lume… ",
      state: "running" as const,
      startedAt: AT,
      kind: "browser" as const,
      site: "opentable.com",
    };
    const book = heard({ going: [], ended: [] }, { kind: "run_start", run }, AT);
    const sheet = taskIn(book, new Map(), "run-1", new Map());
    const [row] = browserTaskRows([task({ title: run.title, site: "opentable.com" })], null);
    expect(sheet?.title).toBe("Booking a table at Lume");
    expect(row?.browser?.session.title).toBe(sheet?.title);
  });

  it("is the place it went when the run came with no title of its own, on the card and on the sheet alike", () => {
    const run = { runId: "run-1", title: "Your browser", state: "running" as const, startedAt: AT, kind: "browser" as const, site: "shop.example.com" };
    const sheet = taskIn(heard({ going: [], ended: [] }, { kind: "run_start", run }, AT), new Map(), "run-1", new Map());
    const [row] = browserTaskRows([task({ title: "Your browser", site: "shop.example.com" })], null);
    expect(sheet?.title).toBe("Browsing shop.example.com");
    expect(row?.browser?.session.title).toBe("Browsing shop.example.com");
  });
});

describe("the task a full view's address names", () => {
  const row = { browser: { run: "run-7" } };

  it("is its row's run, else the run in the address", () => {
    expect(runOfAddress(row, { turn: rowOf("run-7"), run: "run-9" })).toBe("run-7");
    expect(runOfAddress(undefined, { turn: "turn-3", run: "run-9" })).toBe("run-9");
  });

  it("is the run its row id says after a reload, which brings back the address and no row for a task that ended meanwhile", () => {
    expect(runOfAddress(undefined, { turn: rowOf("run-7") })).toBe("run-7");
  });

  it("is none for a chat turn's browser (a sample), or an address that names nothing", () => {
    expect(runOfAddress(undefined, { turn: "turn-3" })).toBeUndefined();
    expect(runOfAddress({ browser: {} }, {})).toBeUndefined();
    expect(runOfAddress(undefined, {})).toBeUndefined();
  });
});

describe("every browser session that is going keeps its row, and the chat draws a card only for what needs the person", () => {
  // [state, the task, the cards the chat draws for it]: only a "Your turn" card for a hand-over that is not the person's own opened browser
  const states: [string, Partial<BrowserTask>, number][] = [
    ["working", {}, 0],
    ["queued behind another task", { state: "waiting" }, 0],
    ["waiting on a hand-over", { state: "waiting", asks: [{ id: "handover-run-1-1", since: AT + 5 }] }, 1],
    ["an opened browser starting", { open: true, state: "running" }, 0],
    ["an opened browser handed over", { open: true, state: "waiting", asks: [{ id: "handover-run-1-1", since: AT + 5, open: true as const }] }, 0],
    ["held by the person", { state: "waiting", control: { since: AT + 6 } }, 0],
    ["on a blank tab with no site", { open: true, state: "waiting", site: undefined }, 0],
  ];

  it.each(states)("one row, with its browser, while it is %s, in the thread it began in and in no other", (_, change, cards) => {
    const rows = browserTaskRows([task(change)], null);
    const live = rows.filter((row) => row.browser?.closedAt === undefined && row.browser?.run === "run-1");
    expect(live).toHaveLength(1);
    expect(live[0]?.browser?.run).toBe("run-1");
    // the cards the transcript draws for the row: the request cards that are cards of their own
    const row = live[0];
    expect(row === undefined ? 0 : requestCards(row.requests).length).toBe(cards);
    // no other chat shows it: a session begun in a thread is that thread's, as its dev state says
    expect(browserTaskRows([task({ ...change, thread: "t-side" })], null)).toEqual([]);
    expect(browserTaskRows([task({ ...change, thread: "t-side" })], "t-side").filter((row) => row.browser?.run === "run-1")).toHaveLength(1);
  });

  it("is placed after the message that asked for it, even where an item with no time of its own stands between", () => {
    const ask = user("ask", AT - 1000);
    const note = { kind: "system", id: "note" } as unknown as ChatItem;
    const [row] = browserTaskRows([task()], null);
    const placed = withBrowserTasks([user("before", AT - 9000), ask, note], row ? [row] : []);
    expect(placed.map((item) => item.id)).toEqual(["before", "ask", "browser-task:run-1", "note"]);
  });
});

describe("a browser opened for the person", () => {
  it("is one row, with no record line left above it for the moment it opened", () => {
    const asks = [{ id: "handover-run-1-1", since: AT + 5, site: "wikipedia.org", open: true as const }];
    const rows = browserTaskRows([task({ open: true, state: "waiting", site: "wikipedia.org", asks })], null);
    expect(rows.map((row) => row.id)).toEqual(["browser-task:run-1"]);
  });
});

describe("which chat a browser task's card is in", () => {
  const book = { going: [{ runId: "run-1", thread: "s1" }], ended: [] };

  it("is the chat the run book names when the task carries none, and nowhere else", () => {
    expect(browserTaskRows([task()], "s1", undefined, undefined, book).map((row) => row.id)).toEqual([rowOf("run-1")]);
    expect(browserTaskRows([task()], null, undefined, undefined, book)).toEqual([]);
    expect(browserTaskRows([task()], "s2", undefined, undefined, book)).toEqual([]);
  });

  it("is not closed while the run book lists the run as going, though the task holds an end", () => {
    const stale = task({ ended: { outcome: "done", at: AT + 5 } });
    expect(browserTaskRows([stale], null)[0]?.browser?.closedAt).toBe(AT + 5);
    expect(browserTaskRows([stale], "s1", undefined, undefined, book)[0]?.browser?.closedAt).toBeUndefined();
  });

  it("is closed by the run book's own record of the end when the task heard none", () => {
    const over = { going: [], ended: [{ runId: "run-1", thread: null, ending: "stopped" as const, endedAt: AT + 9 }] };
    const row = browserTaskRows([task()], null, undefined, undefined, over)[0];
    expect(row?.browser?.closedAt).toBe(AT + 9);
    expect(row?.phase).toBe("stopped");
  });
});
