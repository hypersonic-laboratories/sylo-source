// The guide's tasks as plain data: what the device keeps of them, how each task's row reads from that and the live sources, what the
// creature says, and the seam the globe being born reads. Every row state and every line, without a screen.
import { describe, expect, it } from "vitest";

import type { NotedImport } from "../../mepedia/noted/source";
import type { ConnectorAccount, ConnectorEnd, ConnectorsState } from "../connect/source";

import {
  allSettled,
  cameIn,
  connectAsk,
  connectedTask,
  connectTask,
  GUIDE_START,
  GUIDE_TASKS,
  type GuideNews,
  type GuideRecord,
  importedTask,
  importTask,
  mailAccount,
  mailProvider,
  markOf,
  nextOpen,
  opening,
  progressOf,
  progressWords,
  reaction,
  skipTask,
} from "./tasks";

const GMAIL = { id: "gmail", name: "Gmail", levels: ["read", "draft", "act"] as const, revokes: true, mail: true };
const OUTLOOK = { id: "outlook", name: "Outlook", levels: ["read", "draft", "act"] as const, revokes: true, mail: true };
const FASTMAIL = { id: "fastmail", name: "Fastmail", levels: ["read"] as const, revokes: true, mail: true };
const DRIVE = { id: "drive", name: "Drive", levels: ["read"] as const, revokes: false, mail: false };
/** A build that offers two mailboxes, in the table's order, with an app that is not one between them. */
const TWO = [GMAIL, DRIVE, OUTLOOK];

function state(more: Partial<ConnectorsState> = {}): ConnectorsState {
  return { status: "ready", providers: [GMAIL], accounts: [], attempt: undefined, ended: undefined, removals: {}, ...more };
}
function account(label: string, more: Partial<ConnectorAccount> = {}): ConnectorAccount {
  return { id: `conn-${label}`, provider: "gmail", providerName: "Gmail", label, level: "draft", lapsed: false, connectedAt: 1, ...more };
}
const ended = (end: ConnectorEnd, provider = "gmail") => state({ ended: { provider, end } });

function run(more: Partial<NotedImport> & Pick<NotedImport, "kind">): NotedImport {
  const base = { batch: "b1", from: "chatgpt" as const, lines: 12, answered: 12, came: 9, same: 3, leftOut: 0, read: { skipped: 0, split: 0, over: 0 } };
  if (more.kind === "done") return { ...base, rest: 0, ...more } as NotedImport;
  if (more.kind === "paused") return { ...base, why: "busy", ...more } as NotedImport;
  return { ...base, ...more } as NotedImport;
}

const SKIPPED: GuideRecord = { connect: "skipped", import: "skipped" };
const DONE: GuideRecord = { connect: "connected", import: { notes: 9, batches: ["b1"] } };

describe("the record's moves", () => {
  it("starts with nothing answered, two tasks, connect first", () => {
    expect(GUIDE_START).toEqual({ connect: null, import: null });
    expect(GUIDE_TASKS).toEqual(["connect", "import"]);
    expect(GUIDE_TASKS.map((t) => markOf(GUIDE_START, t))).toEqual(["open", "open"]);
  });

  it("skips a task not answered, and never a task done", () => {
    expect(skipTask(GUIDE_START, "connect")).toEqual({ connect: "skipped", import: null });
    expect(skipTask(GUIDE_START, "import")).toEqual({ connect: null, import: "skipped" });
    expect(skipTask(DONE, "connect")).toBe(DONE);
    expect(skipTask(DONE, "import")).toBe(DONE);
    // skipping twice changes nothing
    const once = skipTask(GUIDE_START, "connect");
    expect(skipTask(once, "connect")).toBe(once);
  });

  it("marks email connected over a skip, once", () => {
    expect(connectedTask(SKIPPED)).toEqual({ connect: "connected", import: "skipped" });
    expect(connectedTask(DONE)).toBe(DONE);
  });

  it("counts an import once by its batch, only with notes in, adding up imports over a skip", () => {
    const one = importedTask(SKIPPED, "b1", 9);
    expect(one).toEqual({ connect: "skipped", import: { notes: 9, batches: ["b1"] } });
    expect(importedTask(one, "b1", 9)).toBe(one);
    expect(importedTask(one, "b2", 3)).toEqual({ connect: "skipped", import: { notes: 12, batches: ["b1", "b2"] } });
    for (const notes of [0, -1, Number.NaN]) expect(importedTask(GUIDE_START, "b3", notes)).toBe(GUIDE_START);
    expect(importedTask(GUIDE_START, "", 4)).toBe(GUIDE_START);
  });

  it("keeps a bounded list of the imports counted", () => {
    let record: GuideRecord = GUIDE_START;
    for (let i = 0; i < 30; i += 1) record = importedTask(record, `b${i}`, 1);
    const kept = record.import as { notes: number; batches: readonly string[] };
    expect(kept.notes).toBe(30);
    expect(kept.batches).toHaveLength(20);
    expect(kept.batches.at(-1)).toBe("b29");
  });
});

describe("progress, and what is put forward", () => {
  it("counts done and skipped, puts the first open task forward, and is settled when nothing is open", () => {
    expect(progressOf(GUIDE_START)).toEqual({ done: 0, skipped: 0, total: 2 });
    expect(progressWords(progressOf(GUIDE_START))).toBe("0 of 2 done");
    expect(nextOpen(GUIDE_START)).toBe("connect");
    expect(allSettled(GUIDE_START)).toBe(false);
    const half: GuideRecord = { connect: "skipped", import: null };
    expect(progressWords(progressOf(half))).toBe("0 of 2 done, 1 skipped");
    expect(nextOpen(half)).toBe("import");
    expect(allSettled(half)).toBe(false);
    expect(progressWords(progressOf(DONE))).toBe("2 of 2 done");
    expect(nextOpen(DONE)).toBeUndefined();
    expect(allSettled(DONE)).toBe(true);
    expect(allSettled(SKIPPED)).toBe(true);
  });
});

describe("the seam for the globe being born", () => {
  it("knows an import happened, and how many notes, and nothing otherwise", () => {
    expect(cameIn(DONE)).toEqual({ notes: 9, batches: ["b1"] });
    // a record that somehow holds an import of no notes (an older or edited record) is no import: no globe moment
    expect(cameIn({ connect: null, import: { notes: 0, batches: ["b0"] } })).toBeUndefined();
    for (const record of [null, GUIDE_START, SKIPPED, { connect: "connected", import: null } as GuideRecord]) expect(cameIn(record)).toBeUndefined();
  });
});

describe("Connect your email", () => {
  it("is open with its provider and a choice still to make, with Connect and Skip", () => {
    const view = connectTask(GUIDE_START, state());
    expect(view).toMatchObject({ state: "open", line: "Gmail. You choose what I may do with it.", tone: "secondary" });
    expect(view.action).toEqual({ label: "Connect", disabled: false, hint: "Opens Google’s sign-in, after you choose what I may do" });
    expect(view.skip?.label).toBe("Skip");
    expect(view.label).toBe("Connect your email. Gmail. You choose what I may do with it.");
  });

  it("says each phase while a connection is under way: only the first moments hold the button, a wait on the provider's page offers Try again", () => {
    for (const [phase, line] of [
      ["preparing", "Getting ready…"],
      ["consent", "Waiting for you on Google’s page…"],
      ["connecting", "Connecting…"],
    ] as const) {
      const view = connectTask(GUIDE_START, state({ attempt: { provider: "gmail", phase } }));
      expect(view).toMatchObject({ state: "busy", line });
      expect(view.action).toMatchObject(phase === "preparing" ? { label: "Connect", disabled: true } : { label: "Try again", disabled: false });
      expect(view.skip).toBeUndefined();
    }
  });

  it("after about a minute on the provider's page names Try again, the card's only command, and never Cancel", () => {
    const view = connectTask(GUIDE_START, state({ attempt: { provider: "gmail", phase: "consent", quiet: true } }));
    expect(view).toMatchObject({ state: "busy", line: "You may have closed the page. Try again." });
    expect(view.action).toMatchObject({ label: "Try again", disabled: false });
    expect(view.line).not.toContain("Cancel");
  });

  it("is done with the address, read from the connect core's list, whatever the record says", () => {
    const view = connectTask(GUIDE_START, state({ accounts: [account("juno@example.com")] }));
    expect(view).toMatchObject({ state: "done", line: "juno@example.com", tone: "success" });
    expect(view.action).toBeUndefined();
    expect(view.skip).toBeUndefined();
    expect(view.label).toBe("Connect your email, done. Connected juno@example.com.");
    // the record alone, the accounts not read yet (or the last read failed): done, with no address to show
    for (const status of ["loading", "unavailable"] as const) {
      expect(connectTask({ connect: "connected", import: null }, state({ status }))).toMatchObject({ state: "done", line: "Connected." });
    }
    // a connection just made, not listed yet
    expect(connectTask(GUIDE_START, ended({ kind: "connected", connection: "c", level: "draft", asked: "draft" }))).toMatchObject({
      state: "done",
      line: "Connected.",
    });
    // done over a skip
    expect(connectTask(SKIPPED, state({ accounts: [account("a@example.com")] })).state).toBe("done");
  });

  it("is open again when the accounts, read, no longer list a working mailbox: disconnected elsewhere, or its access lapsed", () => {
    const record: GuideRecord = { connect: "connected", import: null };
    expect(connectTask(record, state())).toMatchObject({ state: "open", line: "Gmail. You choose what I may do with it.", action: { label: "Connect" } });
    expect(connectTask(record, state({ accounts: [account("old@example.com", { lapsed: true })] })).state).toBe("open");
    // never while one is being made (the record's word stands until it ends), nor beside a connection just made and not listed yet
    expect(connectTask(record, state({ attempt: { provider: "gmail", phase: "connecting" } })).state).toBe("done");
    expect(connectTask(record, ended({ kind: "connected", connection: "c", level: "draft", asked: "draft" })).state).toBe("done");
  });

  it("says when the provider's page allowed less than was chosen", () => {
    const less = state({
      ended: { provider: "gmail", end: { kind: "connected", connection: "c", level: "read", asked: "draft" } },
      accounts: [account("a@example.com")],
    });
    expect(connectTask(GUIDE_START, less).line).toBe("a@example.com Google’s page allowed less than you chose.");
  });

  it("shows the newest working mailbox, never a lapsed one, nor an account that isn't a mailbox", () => {
    const s = state({
      providers: [GMAIL, DRIVE],
      accounts: [
        account("old@example.com", { connectedAt: 1 }),
        account("new@example.com", { connectedAt: 5 }),
        account("lapsed@example.com", { connectedAt: 9, lapsed: true }),
        account("files", { provider: "drive", connectedAt: 10 }),
      ],
    });
    expect(mailAccount(s)?.label).toBe("new@example.com");
    expect(connectTask(GUIDE_START, state({ accounts: [account("lapsed@example.com", { lapsed: true })] })).state).toBe("open");
    expect(connectTask(GUIDE_START, state({ providers: [GMAIL, DRIVE], accounts: [account("files", { provider: "drive" })] })).state).toBe("open");
  });

  it("says how a connection ended without one, keeps the task open, and offers it again", () => {
    const cases: [ConnectorEnd, string, string, string][] = [
      [{ kind: "declined" }, "Nothing was connected.", "Connect", "secondary"],
      [{ kind: "cancelled" }, "Nothing was connected.", "Connect", "secondary"],
      [{ kind: "expired" }, "That took too long, so nothing was connected.", "Try again", "secondary"],
      [{ kind: "failed", code: "scopes_missing" }, "Nothing was connected: reading wasn’t allowed on Google’s page.", "Try again", "danger"],
      [{ kind: "failed", code: "wrong_redirect" }, "The sign-in link didn’t pass this app’s check, so it wasn’t opened.", "Try again", "danger"],
      [{ kind: "failed", code: "unavailable" }, "Couldn’t connect. Try again.", "Try again", "danger"],
    ];
    for (const [end, line, label, tone] of cases) {
      const view = connectTask(GUIDE_START, ended(end));
      expect(view, end.kind).toMatchObject({ state: "open", line, tone, action: { label, disabled: false } });
      expect(view.skip).toBeDefined();
      // skipped before: still skipped, the outcome said, the way to try again kept
      expect(connectTask(SKIPPED, ended(end))).toMatchObject({ state: "skipped", line, action: { label } });
    }
    // another provider's end is not this task's
    expect(connectTask(GUIDE_START, ended({ kind: "failed", code: "x" }, "outlook")).line).toBe("Gmail. You choose what I may do with it.");
  });

  it("can still be connected once skipped, and isn't offered a second skip", () => {
    const view = connectTask(SKIPPED, state());
    expect(view).toMatchObject({ state: "skipped", line: "Skipped. You can connect it later in Settings.", action: { label: "Connect", disabled: false } });
    expect(view.skip).toBeUndefined();
    expect(view.label).toBe("Connect your email, skipped.");
  });

  it("can't be pressed where accounts can't be connected from this device yet, and can be skipped", () => {
    for (const s of [state({ status: "off" }), state({ providers: [] }), state({ providers: [DRIVE] })]) {
      const view = connectTask(GUIDE_START, s);
      expect(view).toMatchObject({ state: "off", line: "Can’t be connected from here yet. You can connect it later in Settings." });
      expect(view.action?.disabled).toBe(true);
      expect(view.skip).toBeDefined();
      expect(connectTask(SKIPPED, s)).toMatchObject({ state: "skipped" });
      expect(connectTask(SKIPPED, s).skip).toBeUndefined();
    }
  });
});

describe("Connect your email, with more than one mailbox offered", () => {
  const two = (more: Partial<ConnectorsState> = {}) => state({ providers: TWO, ...more });
  const CHOICE_HINT = "Asks which one, then what I may do, before its sign-in opens";

  it("names every mailbox in the table's order and puts none first: Connect asks which", () => {
    const view = connectTask(GUIDE_START, two());
    expect(view).toMatchObject({ state: "open", line: "Gmail or Outlook. You choose what I may do with it.", tone: "secondary" });
    expect(view.label).toBe("Connect your email. Gmail or Outlook. You choose what I may do with it.");
    // the button's hint names no company: none is opened until the person has picked
    expect(view.action).toEqual({ label: "Connect", disabled: false, hint: CHOICE_HINT });
    expect(view.skip?.label).toBe("Skip");
    expect(connectAsk(two())).toEqual({ email: true });
    // the table's order, whichever it is
    expect(connectTask(GUIDE_START, state({ providers: [OUTLOOK, GMAIL] })).line).toBe("Outlook or Gmail. You choose what I may do with it.");
  });

  it("lists three or more as a list", () => {
    const three = state({ providers: [GMAIL, OUTLOOK, DRIVE, FASTMAIL] });
    expect(connectTask(GUIDE_START, three).line).toBe("Gmail, Outlook or Fastmail. You choose what I may do with it.");
    expect(connectAsk(three)).toEqual({ email: true });
  });

  it("with one mailbox offered is as it was: its name, its company's sign-in, and a press that opens it", () => {
    const one = state({ providers: [DRIVE, OUTLOOK] });
    const view = connectTask(GUIDE_START, one);
    expect(view.line).toBe("Outlook. You choose what I may do with it.");
    expect(view.action?.hint).toBe("Opens Microsoft’s sign-in, after you choose what I may do");
    expect(connectAsk(one)).toEqual({ provider: "outlook" });
    expect(connectAsk(state())).toEqual({ provider: "gmail" });
    // however the last try ended, there is no one else to ask about
    expect(connectAsk(ended({ kind: "cancelled" }))).toEqual({ provider: "gmail" });
    // and with no mailbox there is nothing to ask for
    expect(connectAsk(state({ providers: [DRIVE] }))).toBeUndefined();
    expect(connectAsk(state({ providers: [] }))).toBeUndefined();
  });

  it("says each phase of the mailbox the person picked, never of the first in the table, and Try again goes back to it", () => {
    for (const [phase, line] of [
      ["preparing", "Getting ready…"],
      ["consent", "Waiting for you on Microsoft’s page…"],
      ["connecting", "Connecting…"],
    ] as const) {
      const s = two({ attempt: { provider: "outlook", phase } });
      const view = connectTask(GUIDE_START, s);
      expect(view, phase).toMatchObject({ state: "busy", line });
      expect(view.action).toEqual(
        phase === "preparing"
          ? { label: "Connect", disabled: true, hint: "Opens Microsoft’s sign-in, after you choose what I may do" }
          : { label: "Try again", disabled: false, hint: "Opens Microsoft’s sign-in, after you choose what I may do" },
      );
      expect(view.skip).toBeUndefined();
      expect(view.line).not.toContain("Google");
      expect(mailProvider(s)?.id).toBe("outlook");
      expect(connectAsk(s)).toEqual({ provider: "outlook" });
    }
    // the first in the table, picked, is said the same way
    expect(connectTask(GUIDE_START, two({ attempt: { provider: "gmail", phase: "consent" } })).line).toBe("Waiting for you on Google’s page…");
    // a quiet wait on the second mailbox's page still offers Try again, for that mailbox
    const quiet = two({ attempt: { provider: "outlook", phase: "consent", quiet: true } });
    expect(connectTask(GUIDE_START, quiet)).toMatchObject({ state: "busy", line: "You may have closed the page. Try again.", action: { label: "Try again" } });
    expect(connectAsk(quiet)).toEqual({ provider: "outlook" });
  });

  it("says how the picked mailbox's connection ended: Try again goes back to it, and a fresh Connect asks which again", () => {
    const again = "Opens Microsoft’s sign-in, after you choose what I may do";
    const cases: [ConnectorEnd, string, string, string, "same" | "choice"][] = [
      [{ kind: "declined" }, "Nothing was connected.", "Connect", "secondary", "choice"],
      [{ kind: "cancelled" }, "Nothing was connected.", "Connect", "secondary", "choice"],
      [{ kind: "expired" }, "That took too long, so nothing was connected.", "Try again", "secondary", "same"],
      [{ kind: "failed", code: "scopes_missing" }, "Nothing was connected: reading wasn’t allowed on Microsoft’s page.", "Try again", "danger", "same"],
      [{ kind: "failed", code: "unavailable" }, "Couldn’t connect. Try again.", "Try again", "danger", "same"],
      // a refusal that trying again can't change offers Connect, and so the choice
      [{ kind: "failed", code: "level_not_offered" }, "This can’t be connected from here yet.", "Connect", "danger", "choice"],
    ];
    for (const [end, line, label, tone, next] of cases) {
      const s = two({ ended: { provider: "outlook", end } });
      const view = connectTask(GUIDE_START, s);
      const hint = next === "same" ? again : CHOICE_HINT;
      expect(view, end.kind).toMatchObject({ state: "open", line, tone, action: { label, disabled: false, hint } });
      expect(view.skip).toBeDefined();
      expect(connectAsk(s), end.kind).toEqual(next === "same" ? { provider: "outlook" } : { email: true });
      // skipped before: still skipped, the outcome said, the same way on
      expect(connectTask(SKIPPED, s)).toMatchObject({ state: "skipped", line, action: { label, hint } });
    }
    // an app that is not a mailbox ending is not this task's: the row still names every mailbox, and Connect still asks which
    const other = two({ ended: { provider: "drive", end: { kind: "failed", code: "x" } } });
    expect(connectTask(GUIDE_START, other).line).toBe("Gmail or Outlook. You choose what I may do with it.");
    expect(connectAsk(other)).toEqual({ email: true });
  });

  it("is done with the picked mailbox's address, and says whose page allowed less", () => {
    const outlook = account("juno@outlook.example", { provider: "outlook", providerName: "Outlook" });
    const view = connectTask(GUIDE_START, two({ accounts: [outlook] }));
    expect(view).toMatchObject({ state: "done", line: "juno@outlook.example", tone: "success" });
    expect(view.label).toBe("Connect your email, done. Connected juno@outlook.example.");
    expect(view.action).toBeUndefined();
    // just made, not listed yet
    const made = two({ ended: { provider: "outlook", end: { kind: "connected", connection: "c", level: "draft", asked: "draft" } } });
    expect(connectTask(GUIDE_START, made)).toMatchObject({ state: "done", line: "Connected." });
    const less = two({ ended: { provider: "outlook", end: { kind: "connected", connection: "c", level: "read", asked: "draft" } }, accounts: [outlook] });
    expect(connectTask(GUIDE_START, less).line).toBe("juno@outlook.example Microsoft’s page allowed less than you chose.");
    // another app's connection that allowed less says nothing about this email
    const drive = two({ ended: { provider: "drive", end: { kind: "connected", connection: "d", level: "read", asked: "act" } }, accounts: [outlook] });
    expect(connectTask(GUIDE_START, drive).line).toBe("juno@outlook.example");
  });

  it("once skipped can still be connected, by the choice, and where accounts can't be connected names no mailbox", () => {
    const view = connectTask(SKIPPED, two());
    expect(view).toMatchObject({
      state: "skipped",
      line: "Skipped. You can connect it later in Settings.",
      action: { label: "Connect", disabled: false, hint: CHOICE_HINT },
    });
    expect(view.skip).toBeUndefined();
    const off = connectTask(GUIDE_START, two({ status: "off" }));
    expect(off).toMatchObject({ state: "off", line: "Can’t be connected from here yet. You can connect it later in Settings." });
    expect(off.action?.disabled).toBe(true);
  });

  it("follows the mailbox being connected or last tried, and before any try the first in the table", () => {
    expect(mailProvider(two())?.id).toBe("gmail");
    expect(mailProvider(two({ ended: { provider: "outlook", end: { kind: "cancelled" } } }))?.id).toBe("outlook");
    // an app that is not a mailbox is never the guide's
    expect(mailProvider(two({ attempt: { provider: "drive", phase: "consent" } }))?.id).toBe("gmail");
    expect(mailProvider(state({ providers: [DRIVE] }))).toBeUndefined();
  });
});

describe("Import your memory", () => {
  const live = (importing?: NotedImport) => ({ available: true, importing });

  it("is open, with Import and Skip", () => {
    const view = importTask(GUIDE_START, live());
    expect(view).toMatchObject({
      state: "open",
      line: "What ChatGPT or Claude knows about you becomes your Mepedia.",
      action: { label: "Import", disabled: false },
    });
    expect(view.skip).toBeDefined();
  });

  it("is done with how many notes came in, from the record", () => {
    const view = importTask(DONE, live());
    expect(view).toMatchObject({ state: "done", line: "9 facts brought in", tone: "success" });
    expect(view.action).toBeUndefined();
    expect(view.skip).toBeUndefined();
    expect(importTask({ connect: null, import: { notes: 1, batches: ["x"] } }, live()).line).toBe("1 fact brought in");
    expect(importTask({ connect: null, import: { notes: 1200, batches: ["x"] } }, live()).line).toBe("1,200 facts brought in");
    // a running import doesn't hide what is done
    expect(importTask(DONE, live(run({ kind: "sending" }))).state).toBe("done");
  });

  it("follows an import under way or stopped part-way, with the way to its page", () => {
    expect(importTask(GUIDE_START, live(run({ kind: "sending", lines: 180 })))).toMatchObject({
      state: "busy",
      line: "Bringing in 180 lines…",
      action: { label: "Open" },
    });
    expect(importTask(GUIDE_START, live(run({ kind: "paused" })))).toMatchObject({ state: "busy", line: "The import stopped part-way.", tone: "danger" });
    expect(importTask(GUIDE_START, live(run({ kind: "sending" }))).skip).toBeUndefined();
  });

  it("says an import that brought nothing new, and stays open", () => {
    const view = importTask(GUIDE_START, live(run({ kind: "done", came: 0 })));
    expect(view).toMatchObject({ state: "open", line: "Nothing new came in from that.", action: { label: "Import" } });
    expect(view.skip).toBeDefined();
  });

  it("can still be done once skipped", () => {
    const view = importTask(SKIPPED, live());
    expect(view).toMatchObject({ state: "skipped", line: "Skipped. Mepedia can import anytime.", action: { label: "Import", disabled: false } });
    expect(view.skip).toBeUndefined();
  });

  it("can't be pressed where this build can't import, and can be skipped", () => {
    const view = importTask(GUIDE_START, { available: false, importing: undefined });
    expect(view).toMatchObject({ state: "off", action: { label: "Import", disabled: true } });
    expect(view.skip).toBeDefined();
  });
});

describe("what the creature says", () => {
  it("opens fresh, back after a quit, or with everything answered", () => {
    expect(opening(GUIDE_START).words).toBe("Let’s get me set up.");
    expect(opening({ connect: "skipped", import: null }).words).toBe("Welcome back. Let’s pick up where we were.");
    expect(opening(DONE)).toEqual({ words: "That’s everything. Ready when you are.", mood: "pleased", hop: false });
  });

  it("reacts to each outcome in one line, pleased and with a hop only for what went well", () => {
    const half: GuideRecord = { connect: "connected", import: null };
    const cases: [GuideNews, GuideRecord, string, boolean][] = [
      [{ kind: "connected", address: "juno@example.com" }, half, "Thanks. I can read juno@example.com now.", true],
      [{ kind: "connected" }, half, "Thanks. Your email is connected.", true],
      [{ kind: "connect-ended", end: "declined" }, GUIDE_START, "No problem. Nothing was connected.", false],
      [{ kind: "connect-ended", end: "cancelled" }, GUIDE_START, "No problem. Nothing was connected.", false],
      [{ kind: "connect-ended", end: "expired" }, GUIDE_START, "That took too long. We can try again.", false],
      [{ kind: "connect-ended", end: "failed" }, GUIDE_START, "That didn’t work. We can try again.", false],
      [{ kind: "sheet-closed" }, GUIDE_START, "No rush. It’s here when you want it.", false],
      [{ kind: "imported", notes: 9 }, { connect: null, import: { notes: 9, batches: ["b"] } }, "9 facts in. I know you a little better now.", true],
      [{ kind: "imported", notes: 1 }, { connect: null, import: { notes: 1, batches: ["b"] } }, "1 fact in. I know you a little better now.", true],
      [{ kind: "import-nothing" }, GUIDE_START, "Nothing new came in that time.", false],
      [{ kind: "skipped", task: "connect" }, { connect: "skipped", import: null }, "Okay. You can connect it later in Settings.", false],
      [{ kind: "skipped", task: "import" }, { connect: null, import: "skipped" }, "Sure. Mepedia can import anytime.", false],
    ];
    for (const [news, record, words, good] of cases) {
      expect(reaction(news, record), JSON.stringify(news)).toEqual({ words, mood: good ? "pleased" : "idle", hop: good });
    }
  });

  it("says that's everything when the outcome answered the last task", () => {
    expect(reaction({ kind: "connected", address: "a@example.com" }, DONE).words).toBe("Thanks. I can read a@example.com now. That’s everything for now.");
    expect(reaction({ kind: "imported", notes: 9 }, DONE).words).toBe("9 facts in. I know you a little better now. That’s everything for now.");
    expect(reaction({ kind: "skipped", task: "import" }, SKIPPED).words).toBe("Sure. Mepedia can import anytime. That’s everything for now.");
  });
});

describe("every line", () => {
  const records: GuideRecord[] = [GUIDE_START, SKIPPED, DONE, { connect: "skipped", import: null }];
  const states: ConnectorsState[] = [
    state(),
    state({ status: "off" }),
    state({ attempt: { provider: "gmail", phase: "consent" } }),
    ended({ kind: "failed", code: "scopes_missing" }),
    state({ accounts: [account("a@example.com")] }),
    state({ providers: TWO }),
    state({ providers: TWO, attempt: { provider: "outlook", phase: "consent" } }),
    state({ providers: TWO, ended: { provider: "outlook", end: { kind: "expired" } } }),
  ];
  const imports = [undefined, run({ kind: "sending" }), run({ kind: "paused" }), run({ kind: "done", came: 0 })];
  const lines = [
    ...records.flatMap((r) => states.flatMap((s) => Object.values(connectTask(r, s)).filter((v) => typeof v === "string"))),
    ...records.flatMap((r) => imports.flatMap((i) => Object.values(importTask(r, { available: true, importing: i })).filter((v) => typeof v === "string"))),
    ...records.map((r) => opening(r).words),
  ] as string[];

  it("uses no word the app doesn't use, and no long dash", () => {
    for (const line of lines) {
      expect(line, line).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?)\b/i);
      expect(line, line).not.toContain("—");
    }
  });
});
