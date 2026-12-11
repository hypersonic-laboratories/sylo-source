// What the person asks in so many words is done by code from their own message: `OwnActs` is the one boundary, `Sylo.ownAct` its host side, and the
// cards, the own change and `carded` (D-B) follow from it. The first half is `OwnActs` on a fake host (the checks, once, a few); the second is end to end in workerd with a scripted
// model holding a turn open, as ask-carried.test.ts does: the act is carried out for a live turn, whichever run would have carried it. The object is `ModesSylo` (vitest.main.ts).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { syloCommandLine } from "@sylo/cli/catalog";
import type { ReminderBook, ReminderDraft } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import type { StreamFn } from "@sylo/loop/agent-run";
import { receiptText } from "@sylo/loop/code-reply";
import { isIntakeCall, type Scripted, scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import { taskTodoBook, todoBook } from "./cli/todo-book.ts";
import { Offers } from "./offers.ts";
import {
  DEFAULT_REMINDER_TIME,
  MOST_REMINDERS,
  MOST_TODOS,
  MOST_WATCHES,
  type OwnAct,
  type OwnActReceipt,
  OwnActs,
  type OwnActsHost,
  removalSaid,
  type WatchDraft,
  wordsAreTheirs,
} from "./own-acts.ts";
import actsSource from "./own-acts.ts?raw";
import hostSource from "./own-acts-host.ts?raw";
import type { Sylo } from "./sylo.ts";
import syloSource from "./sylo.ts?raw";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const WAIT_MS = 20_000;
const FLOW_MS = 90_000;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

// ---- OwnActs on a fake host ----

function fakeHost(over: Partial<OwnActsHost> = {}, said: Record<number, string> = { 7: "Remind me to wish Sam happy birthday on Thursday at 9" }) {
  const held = new Map<string, unknown>();
  const commands: string[] = [];
  const runs: string[] = [];
  const logged: { event: string; fields: unknown }[] = [];
  const offers = new Offers({ get: (key) => held.get(key), put: (key, value) => void held.set(key, value) }, () => Date.UTC(2026, 10, 11, 10, 0));
  const host: OwnActsHost = {
    kv: { get: (key) => held.get(key), put: (key, value) => void held.set(key, value) },
    said: async (seq) => (said[seq] === undefined ? undefined : { body: said[seq], thread: undefined }),
    thread: () => undefined,
    turning: () => true,
    command: async (line) => {
      commands.push(line);
      return { text: line.startsWith("sylo todo") ? 'Added "x" to Tasks.' : "Reminder set for Thursday." };
    },
    clock: (at) => ({ date: new Date(at).toISOString().slice(0, 10), time: new Date(at).toISOString().slice(11, 16) }),
    now: () => Date.UTC(2026, 10, 11, 10, 0),
    run: (id) => {
      runs.push(id);
      return "started";
    },
    turnId: () => "t1",
    instant: (date, time) => ({ at: Date.parse(`${date}T${time}:00Z`), zone: "UTC" }),
    offers,
    previousSaid: async () => undefined,
    log: (event, fields) => void logged.push({ event, fields }),
    ...over,
  };
  return { acts: new OwnActs(host), commands, runs, logged, held, offers };
}

const birthday: OwnAct = { kind: "remind", index: 0, text: "Wish Sam happy birthday", date: "2026-11-12", time: "09:00" };

describe("OwnActs: standing instructions are the instruction desk's, never an act", () => {
  it("V6: the acts carry no instruction removal, so 'forget that' takes no note and no line through here", () => {
    expect(actsSource).not.toContain('what === "instruction"');
    expect(actsSource).not.toContain("instructionText");
    expect(hostSource).not.toContain("instructions?:");
  });
});

describe("OwnActs: the checks at the one boundary", () => {
  it("R8 P2-a: a note the person's words ask for is kept by code, once, and the exact repeat answers Already", async () => {
    const kept: string[] = [];
    const { acts, logged } = fakeHost(
      {
        note: async (text) => {
          kept.push(text);
          return { text: `Saved note #${kept.length}.` };
        },
      },
      { 7: "Make a note: call Sam tomorrow at 9" },
    );
    const note: OwnAct = { kind: "note", index: 0, text: "call Sam tomorrow at 9", fact: "call Sam tomorrow at 9" };
    expect(await acts.execute([7], note)).toEqual({ kind: "note", outcome: "ran", note: 1, line: "Saved note #1." });
    expect(kept).toEqual(["call Sam tomorrow at 9"]);
    // the same ask again in the same message is the act already done, not a second note
    expect(await acts.execute([7], note)).toMatchObject({ kind: "note", outcome: "already" });
    expect(kept).toEqual(["call Sam tomorrow at 9"]);
    expect(logged.filter((each) => (each.fields as { kind?: string }).kind === "note")).toHaveLength(2);
  });

  it("R8 P2-f: a note act is handed to the host as it is: the one writer (`keepFact`) holds its words to the person's own, not this boundary", async () => {
    const kept: string[] = [];
    const { acts } = fakeHost(
      {
        note: async (text) => {
          kept.push(text);
          return { text: "Saved note #1." };
        },
      },
      { 7: "Make a note: call Sam tomorrow at 9" },
    );
    expect(await acts.execute([7], { kind: "note", index: 0, text: "call the dentist tomorrow at 9", fact: "call the dentist tomorrow at 9" })).toMatchObject({
      outcome: "ran",
    });
    expect(kept).toEqual(["call the dentist tomorrow at 9"]);
  });

  it("R8 P2-e: the mark comes off the note their words call ordinary, once, and not without those words", async () => {
    const taken: number[] = [];
    const { acts } = fakeHost(
      {
        ordinary: async () => {
          taken.push(1);
          return { text: "Note #19 is an ordinary note now: it is not marked as sensitive." };
        },
      },
      { 7: "That note is not sensitive, keep it as an ordinary note" },
    );
    const ordinary: OwnAct = { kind: "ordinary", index: 0 };
    expect(await acts.execute([7], ordinary)).toEqual({
      kind: "ordinary",
      outcome: "ran",
      note: 19,
      line: "Note #19 is an ordinary note now: it is not marked as sensitive.",
    });
    expect(taken).toHaveLength(1);
    // the same message's ask again is the act already done
    expect(await acts.execute([7], ordinary)).toMatchObject({ kind: "ordinary", outcome: "already" });
    expect(taken).toHaveLength(1);
    // without the words that ask for it, nothing is touched
    const silent = fakeHost({ ordinary: async () => ({ text: "Note #19 is an ordinary note now." }) }, { 7: "Remind me to call Sam tomorrow at 9" });
    expect(await silent.acts.execute([7], ordinary)).toMatchObject({ outcome: "refused", code: "not_asked" });
  });

  it("R8 P2-e: the page their words ask for is written by code, once, and only for their own words", async () => {
    const made: string[] = [];
    const { acts } = fakeHost(
      {
        page: async (title) => {
          made.push(title);
          return { text: `Your week is on one page: ${title}.` };
        },
      },
      { 7: "Plan my week on one page" },
    );
    const doc: OwnAct = { kind: "doc", index: 0, title: "Week plan" };
    expect(await acts.execute([7], doc)).toEqual({ kind: "doc", outcome: "ran", line: "Your week is on one page: Week plan." });
    expect(made).toEqual(["Week plan"]);
    expect(await acts.execute([7], doc)).toMatchObject({ kind: "doc", outcome: "already" });
    expect(made).toEqual(["Week plan"]);
    const silent = fakeHost({ page: async () => ({ text: "Your week is on one page: Week plan." }) }, { 7: "Remind me to call Sam tomorrow at 9" });
    expect(await silent.acts.execute([7], doc)).toMatchObject({ outcome: "refused", code: "not_asked" });
  });

  it("A3: a record that is not theirs (Sylo's, a quote, another thread's) refuses the act and writes nothing", async () => {
    const other = fakeHost({ said: async (seq) => (seq === 9 ? { body: "Remind me to wish Sam happy birthday", thread: "side" } : undefined) });
    expect(await other.acts.execute([9], birthday)).toMatchObject({ outcome: "refused", code: "not_allowed" });
    expect(await other.acts.execute([8], birthday)).toMatchObject({ outcome: "refused", code: "not_allowed" });
    expect(other.commands).toEqual([]);
    // a message whose quote cannot be told from its words has no body (`ownBody`): the host gives none
    const quoted = fakeHost({ said: async () => undefined });
    expect(await quoted.acts.execute([7], birthday)).toMatchObject({ outcome: "refused" });
    expect(quoted.commands).toEqual([]);
    // no turn to answer
    const idle = fakeHost({ turning: () => false });
    expect(await idle.acts.execute([7], birthday)).toMatchObject({ outcome: "refused" });
    expect(idle.commands).toEqual([]);
  });

  it("A4: a word the person's own words do not hold refuses the act: 'and pay rent' is not theirs", async () => {
    const { acts, commands } = fakeHost();
    const receipt = await acts.execute([7], { ...birthday, text: "Wish Sam happy birthday and pay rent" });
    expect(receipt).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(commands).toEqual([]);
    expect(wordsAreTheirs("Wish Sam happy birthday", "remind me to WISH sam, happy birthday!")).toBe(true);
    expect(wordsAreTheirs("Top up Telnyx $4.12", "Add a to-do: Top up Telnyx, balance is down to $4.12")).toBe(true);
    expect(wordsAreTheirs("Top up Telnyx $9.99", "Add a to-do: Top up Telnyx, balance is down to $4.12")).toBe(false);
  });

  it("A5: the same act twice (a replayed plan) is done once", async () => {
    const { acts, commands } = fakeHost();
    expect(await acts.execute([7], birthday)).toMatchObject({ outcome: "ran" });
    expect(await acts.execute([7], birthday)).toMatchObject({ outcome: "already" });
    expect(commands).toHaveLength(1);
    // a restart: a new object over the same storage
    const again = fakeHost();
    expect(await again.acts.execute([7], birthday)).toMatchObject({ outcome: "ran" });
  });

  it("A1 (H's case): the act adds the item once through the act's own book", async () => {
    const written: string[] = [];
    const todos = {
      standing: async () => "open" as const,
      addTitled: async (title: string, _source: unknown, committed?: (item: { readonly id: string; readonly title: string }) => void) => {
        written.push(title);
        committed?.({ id: "t-aaaaaaaaaa", title });
        return "added" as const;
      },
    } as unknown as Parameters<typeof todoBook>[0]["todos"];
    const parts = { todos, source: () => LEGACY_SOURCE };
    // the act's own book: the person's words are already checked at the boundary
    const actsBook = todoBook({ ...parts, ownersTurn: () => true });
    const said = { 7: "Add a to-do: Wish Sam happy birthday" };
    const titleOf = (line: string): string => line.match(/--title '(.*)'$/u)?.[1] ?? "";
    const { acts } = fakeHost({ command: async (line) => ({ text: (await actsBook.add(titleOf(line))) === "added" ? "Added." : "Not added." }) }, said);
    expect(await acts.execute([7], { kind: "todo", index: 0, text: "Wish Sam happy birthday" })).toMatchObject({ outcome: "ran", line: "Added." });
    expect(written).toEqual(["Wish Sam happy birthday"]);
  });

  it("in lab a turn's or a task's to-do book never removes an item, whatever its words; code's own book does", async () => {
    const removed: string[] = [];
    const todos = {
      remove: async (
        id: string,
        gate: {
          readonly checked: (title: string) => Promise<boolean | "unchecked">;
          readonly committed?: (item: { readonly id: string; readonly title: string }) => void;
        },
      ) => {
        if ((await gate.checked("Telnyx")) !== true) {
          return "not_asked" as const;
        }
        removed.push(id);
        gate.committed?.({ id, title: "Telnyx" });
        return "done" as const;
      },
    } as unknown as Parameters<typeof todoBook>[0]["todos"];
    const parts = {
      todos,
      source: () => LEGACY_SOURCE,
      ownersTurn: () => true,
    };
    const whys: string[] = [];
    const modelBook = todoBook({ ...parts, codeRemoves: () => true, refused: (why) => void whys.push(why) });
    expect(await modelBook.remove("t-aaaaaaaaaa")).toBe("not_allowed");
    expect(whys).toEqual(["code"]);
    expect(removed).toEqual([]);
    // a task with no gates now removes as the turn's model does: the model's own removal goes (the flag above is the old wiring's, which lab no longer sets)
    const task = taskTodoBook({
      todos,
      source: () => LEGACY_SOURCE,
    });
    expect(await task.remove("t-aaaaaaaaaa")).toBe("done");
    expect(removed).toEqual(["t-aaaaaaaaaa"]);
    // the act's own book carries no flag
    expect(await todoBook({ ...parts }).remove("t-aaaaaaaaaa")).toBe("done");
    expect(removed).toEqual(["t-aaaaaaaaaa", "t-aaaaaaaaaa"]);
  });

  it("A5: a restart between the write and its record repeats the act, which the book answers 'already' (its own marker)", async () => {
    const { acts } = fakeHost({ command: async () => ({ text: "Already set, so nothing was added: Thursday.", already: true }) });
    expect(await acts.execute([7], birthday)).toMatchObject({ outcome: "already" });
  });

  it("a set whose own text says 'already' is done and counts against the few, not 'already'", async () => {
    const said = { 7: "Remind me that I already paid: alpha bravo charlie delta echo foxtrot" };
    const { acts } = fakeHost({ command: async () => ({ text: 'Reminder set for tomorrow: "Remind me that I already paid".' }) }, said);
    const first = await acts.execute([7], { kind: "remind", index: 0, text: "Remind me that I already paid", in: "5m" });
    expect(first).toMatchObject({ outcome: "ran" });
    const ran = [first];
    for (const [index, word] of ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"].entries()) {
      ran.push(await acts.execute([7], { kind: "remind", index: index + 1, text: word, in: "5m" }));
    }
    expect(ran.filter((each) => each.outcome === "ran")).toHaveLength(MOST_REMINDERS);
    expect(ran.at(-1)).toMatchObject({ outcome: "refused", code: "limit_reached" });
  });

  it("the same act at another place of a regenerated plan is done once; other words at the same place are another act", async () => {
    const said = { 7: "Remind me at 9 to wish Sam happy birthday, and add to-do buy milk" };
    const { acts, commands } = fakeHost({}, said);
    expect(await acts.execute([7], { kind: "remind", index: 0, text: "Wish Sam happy birthday", time: "09:00" })).toMatchObject({ outcome: "ran" });
    expect(await acts.execute([7], { kind: "remind", index: 3, text: "Wish Sam happy birthday", time: "09:00" })).toMatchObject({ outcome: "already" });
    expect(commands).toHaveLength(1);
    expect(await acts.execute([7], { kind: "remind", index: 0, text: "Buy milk", time: "09:00" })).toMatchObject({ outcome: "ran" });
    expect(await acts.execute([7], { kind: "todo", index: 0, text: "Buy milk" })).toMatchObject({ outcome: "ran" });
    expect(commands).toHaveLength(3);
  });

  it("keeps a message's few: five reminders, five to-dos; every routine it names runs, each once", async () => {
    const said = { 7: "Remind me at 9 to alpha bravo charlie delta echo foxtrot, and add to-do alpha bravo charlie delta echo foxtrot, run my Heads-up" };
    const { acts } = fakeHost({}, said);
    const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"];
    const set = await Promise.all(
      Array.from({ length: MOST_REMINDERS + 1 }, async (_, index) => acts.execute([7], { kind: "remind", index, text: words[index] ?? "", time: "09:00" })),
    );
    expect(set.filter((each) => each.outcome === "ran")).toHaveLength(MOST_REMINDERS);
    expect(set.at(-1)).toMatchObject({ outcome: "refused", code: "limit_reached" });
    const todos: OwnActReceipt[] = [];
    for (let index = 10; index < 10 + MOST_TODOS + 1; index += 1) {
      todos.push(await acts.execute([7], { kind: "todo", index, text: words[index - 10] ?? "" }));
    }
    expect(todos.filter((each) => each.outcome === "ran")).toHaveLength(MOST_TODOS);
    const ran: OwnActReceipt[] = [];
    for (let index = 20; index < 26; index += 1) {
      ran.push(await acts.execute([7], { kind: "run", index, routine: `r${index}`, title: "Heads-up" }));
    }
    expect(ran.map((each) => each.outcome)).toEqual(Array.from({ length: 6 }, () => "ran"));
    expect(await acts.execute([7], { kind: "run", index: 30, routine: "r20", title: "Heads-up" })).toMatchObject({ outcome: "already" });
  });

  it("A6: a run is started for a title the message names, through the run hook, once", async () => {
    const { acts, runs } = fakeHost({}, { 7: "Do my Heads-up now" });
    expect(await acts.execute([7], { kind: "run", index: 0, routine: "r-1", title: "Heads-up" })).toMatchObject({ outcome: "ran" });
    expect(runs).toEqual(["r-1"]);
    expect(await acts.execute([7], { kind: "run", index: 1, routine: "r-2", title: "Morning plan" })).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(runs).toEqual(["r-1"]);
    for (const body of ["run my heads up", "run my headsup", "run my HEADS-UP please"]) {
      expect(await fakeHost({}, { 7: body }).acts.execute([7], { kind: "run", index: 0, routine: "r-1", title: "Heads-up" })).toMatchObject({ outcome: "ran" });
    }
    // every long word of the title: "plan" alone does not name "Morning plan", and both do, in any order
    const morning = { kind: "run", index: 0, routine: "r-2", title: "Morning plan" } as const;
    expect(await fakeHost({}, { 7: "remind me to plan the trip" }).acts.execute([7], morning)).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(await fakeHost({}, { 7: "good morning, run the plan" }).acts.execute([7], morning)).toMatchObject({ outcome: "ran" });
    const busy = fakeHost({ run: () => "unknown_routine" }, { 7: "Do my Heads-up now" });
    expect(await busy.acts.execute([7], { kind: "run", index: 0, routine: "gone", title: "Heads-up" })).toMatchObject({
      outcome: "refused",
      code: "unknown_routine",
    });
    const going = fakeHost({ run: () => "running" }, { 7: "Do my Heads-up now" });
    expect(await going.acts.execute([7], { kind: "run", index: 0, routine: "r-1", title: "Heads-up" })).toMatchObject({ outcome: "already" });
  });

  it("a gap and a time of day are put on the person's clock: 'in 3m' and a bare time that has passed", async () => {
    const { acts, commands } = fakeHost({}, { 7: "remind me in 3 minutes to stretch, and at 9:00 to stretch" });
    await acts.execute([7], { kind: "remind", index: 0, text: "stretch", in: "3m" });
    await acts.execute([7], { kind: "remind", index: 1, text: "stretch", time: "09:00" });
    await acts.execute([7], { kind: "remind", index: 2, text: "stretch", time: "11:30" });
    expect(commands).toEqual([
      "sylo remind add --text stretch --at 2026-11-11T10:03",
      "sylo remind add --text stretch --at 2026-11-12T09:00",
      "sylo remind add --text stretch --at 2026-11-11T11:30",
    ]);
    const bad = await acts.execute([7], { kind: "remind", index: 3, text: "stretch", in: "forever" });
    expect(bad).toMatchObject({ outcome: "refused", code: "invalid_flag_value" });
  });

  // C1: "Remind me on Friday to send Lena the photos" was refused `invalid_flag_value` in 7 of 8 accounts, because the line carried a bare date and the command takes none.
  // These run the act's own line through the REAL `sylo remind add` (the catalog's command line over the fake context, as the remind tests do), not a stub.
  const NowLa = Date.UTC(2026, 10, 11, 17, 30); // Wednesday 11 November 2026, 09:30 in Los Angeles
  function realCommand() {
    const drafts: ReminderDraft[] = [];
    const book: ReminderBook = {
      add: async (draft) => {
        drafts.push(draft);
        return { ok: true, id: "m-abcdefg234", at: draft.at };
      },
      list: async () => [],
      cancel: async () => "cancelled",
    };
    const line = syloCommandLine({ testActions: true });
    const real = async (text: string) => {
      const base = fakeContext({ now: NowLa, zone: "America/Los_Angeles" }).ctx;
      const out = await executeTool(
        line,
        { command: text },
        { manuals: new ManualsRead(), ctx: { ...base, reminders: book }, signal: new AbortController().signal },
      );
      return { text: out.text, ...(out.error === undefined ? {} : { error: out.error }) };
    };
    const lines: string[] = [];
    const { acts } = fakeHost(
      {
        command: async (text) => {
          lines.push(text);
          return real(text);
        },
        now: () => NowLa,
      },
      { 7: "Remind me on Friday to send Lena the photos" },
    );
    return { acts, lines, drafts, real };
  }

  it("R2-1: the host sets a reminder act with a date and no time for 9 am of that date, which the real command takes, once, in the person's zone", async () => {
    const { acts, lines, drafts, real } = realCommand();
    const act: OwnAct = { kind: "remind", index: 0, text: "send Lena the photos", date: "2026-11-13" };
    const receipt = await acts.execute([7], act);
    expect(receipt).toMatchObject({ kind: "remind", outcome: "ran" });
    expect(receipt.line).toContain("Reminder set for Friday 13 November 2026 at 9 am (America/Los_Angeles)");
    expect(lines).toEqual(["sylo remind add --text 'send Lena the photos' --at 2026-11-13T09:00"]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ text: "send Lena the photos", at: Date.UTC(2026, 10, 13, 17, 0), zone: "America/Los_Angeles" });
    // the same act again is the once-only record's, not a second reminder
    expect(await acts.execute([7], act)).toMatchObject({ outcome: "already" });
    expect(drafts).toHaveLength(1);
    // the bare date this replaced is refused by the very command, which is the fault the act had
    expect((await real("sylo remind add --text 'send Lena the photos' --at 2026-11-13")).error).toBe("invalid_flag_value");
    expect(DEFAULT_REMINDER_TIME).toBe("09:00");
  });

  it("R2-1: the act as compile keeps it for 'on Friday' (a date, no time; intake.test.ts reads the day) is set for Friday 9 am by the real command", async () => {
    const { acts, lines, drafts } = realCommand();
    expect(await acts.execute([7], { kind: "remind", index: 0, text: "send Lena the photos", date: "2026-11-13" })).toMatchObject({
      kind: "remind",
      outcome: "ran",
    });
    expect(lines).toEqual(["sylo remind add --text 'send Lena the photos' --at 2026-11-13T09:00"]);
    expect(drafts.map((each) => each.at)).toEqual([Date.UTC(2026, 10, 13, 17, 0)]);
  });

  it("R2-2: a note is neither a reminder nor a to-do: the host refuses the act when the person's own words do not ask for one, and writes nothing", async () => {
    const note = fakeHost({}, { 7: "Make a note: Dentist checkup Thursday at 3 pm", 8: "Make a note: Factor menu by Nov 13" });
    expect(await note.acts.execute([7], { kind: "remind", index: 0, text: "Dentist checkup", date: "2026-11-12", time: "15:00" })).toMatchObject({
      outcome: "refused",
      code: "not_asked",
    });
    expect(note.commands).toEqual([]);
    // the same words, asked for in so many words, are done
    const asked = fakeHost({}, { 7: "Remind me about the dentist checkup Thursday at 3 pm", 8: "Add a to-do: Factor menu by Nov 13" });
    expect(await asked.acts.execute([7], { kind: "remind", index: 0, text: "dentist checkup", date: "2026-11-12", time: "15:00" })).toMatchObject({
      outcome: "ran",
    });
    expect(await asked.acts.execute([8], { kind: "todo", index: 0, text: "Factor menu by Nov 13" })).toMatchObject({ outcome: "ran" });
    expect(asked.commands).toHaveLength(2);
  });

  // PR-5: the host reads the person's own record again for each of these, as the plan's checks do.
  it("R5-5: a run needs a run word and no stop or change word in the person's own record: 'Pause my Morning plan' starts nothing", async () => {
    const pause = fakeHost({}, { 7: "Pause my Morning plan", 8: "Change my Morning plan to run at 7", 9: "What did my Heads-up say?" });
    for (const seq of [7, 8, 9]) {
      expect(
        await pause.acts.execute([seq], { kind: "run", index: 0, routine: seq === 9 ? "r1" : "r2", title: seq === 9 ? "Heads-up" : "Morning plan" }),
        String(seq),
      ).toMatchObject({
        outcome: "refused",
        code: "not_asked",
      });
    }
    expect(pause.runs).toEqual([]);
    const asked = fakeHost({}, { 7: "Run my Heads-up now", 8: "Do my Heads-up now", 9: "heads-up now please", 10: "Can you run the Heads-up" });
    for (const seq of [7, 8, 9, 10]) {
      expect(await asked.acts.execute([seq], { kind: "run", index: seq, routine: "r1", title: "Heads-up" }), String(seq)).toMatchObject({
        kind: "run",
        outcome: "ran",
      });
    }
    expect(asked.runs).toHaveLength(4);
  });

  it("R5-5: a reminder's time of day is carried out only when the person's own record names one; the date alone is 9 am", async () => {
    const act: OwnAct = { kind: "remind", index: 0, text: "book the dentist", date: "2026-11-13", time: "09:30" };
    const invented = fakeHost({}, { 7: "remind me on Friday to book the dentist" });
    expect(await invented.acts.execute([7], act)).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(invented.commands).toEqual([]);
    const named = fakeHost({}, { 7: "remind me on Friday at 9:30 to book the dentist", 8: "remind me on Friday morning to book the dentist" });
    expect(await named.acts.execute([7], act)).toMatchObject({ outcome: "ran" });
    expect(await named.acts.execute([8], act)).toMatchObject({ outcome: "ran" });
    expect(named.commands).toEqual([
      "sylo remind add --text 'book the dentist' --at 2026-11-13T09:30",
      "sylo remind add --text 'book the dentist' --at 2026-11-13T09:30",
    ]);
    // no time in the act: the date alone is set, whatever the words
    const date = fakeHost({}, { 7: "remind me on Friday to book the dentist" });
    expect(await date.acts.execute([7], { kind: "remind", index: 0, text: "book the dentist", date: "2026-11-13" })).toMatchObject({ outcome: "ran" });
    expect(date.commands).toEqual(["sylo remind add --text 'book the dentist' --at 2026-11-13T09:00"]);
  });

  it("R9-1: a date alone for today is set at 9 am, else the next of noon and 6 pm still ahead, else refused as time_passed and writes nothing", async () => {
    const act = { kind: "remind", index: 0, text: "book the dentist", date: "2026-11-11" } as const;
    // before 9 am it is 9 am; at 10:00 (now() default) the next is noon; at 12:00 it is 6 pm
    for (const [now, command] of [
      [Date.UTC(2026, 10, 11, 8, 0), "sylo remind add --text 'book the dentist' --at 2026-11-11T09:00"],
      [Date.UTC(2026, 10, 11, 10, 0), "sylo remind add --text 'book the dentist' --at 2026-11-11T12:00"],
      [Date.UTC(2026, 10, 11, 12, 0), "sylo remind add --text 'book the dentist' --at 2026-11-11T18:00"],
    ] as const) {
      const host = fakeHost({ now: () => now }, { 7: "remind me today to book the dentist" });
      expect(await host.acts.execute([7], act), String(now)).toMatchObject({ outcome: "ran" });
      expect(host.commands).toEqual([command]);
    }
    // none ahead: refused by name, nothing written
    const late = fakeHost({ now: () => Date.UTC(2026, 10, 11, 19, 0) }, { 7: "remind me today to book the dentist" });
    expect(await late.acts.execute([7], act)).toMatchObject({ outcome: "refused", code: "time_passed", text: "book the dentist" });
    expect(late.commands).toEqual([]);
    // a named time that is not ahead is refused as time_passed too
    const named = fakeHost({}, { 7: "remind me today at 9 to book the dentist" });
    expect(await named.acts.execute([7], { ...act, time: "09:00" })).toMatchObject({
      outcome: "refused",
      code: "time_passed",
      line: "Not set: that time is not ahead.",
    });
  });

  it("P1-h: the dashes he typed stay in his own item (H3 decision): the act's line carries his title as typed, and its command's context is not lab's", async () => {
    const typed = "Pay rent — due Friday – urgent";
    const { acts, commands } = fakeHost({}, { 7: `Add a to-do: ${typed}`, 8: "Remind me to call Dr. Lee — about the bill tomorrow at 9" });
    expect(await acts.execute([7], { kind: "todo", index: 0, text: typed })).toMatchObject({ outcome: "ran" });
    expect(await acts.execute([8], { kind: "remind", index: 0, text: "call Dr. Lee — about the bill", date: "2026-11-12", time: "09:00" })).toMatchObject({
      outcome: "ran",
    });
    expect(commands[0]).toContain(`--title '${typed}'`);
    expect(commands[1]).toContain("--text 'call Dr. Lee — about the bill'");
    // the command's context carries no `lab`, so `labDashes` leaves what he typed (a model's own text is plained by the same command in lab, #3278)
    const ctxOf = hostSource.slice(hostSource.indexOf("const ctx: SyloContext = {"), hostSource.indexOf("const outcome = await d.line().execute"));
    expect(ctxOf).not.toMatch(/\blab\b/u);
  });

  it("A8: the lines carry no forbidden word and no dash", async () => {
    const { acts } = fakeHost({ run: () => "locked" }, { 7: "Do my Heads-up now" });
    const lines = [
      (await acts.execute([7], { kind: "run", index: 0, routine: "r", title: "Heads-up" })).line,
      (await acts.execute([7], { kind: "todo", index: 1, text: "zzzzz" })).line,
      (await acts.execute([6], birthday)).line,
    ];
    for (const line of lines) {
      expect(line).not.toMatch(/\b(agent|assistant|bot|worker|job)\b/iu);
      expect(line).not.toMatch(/[–—]/u);
    }
  });
});

describe("OwnActs: a watch opens its routine card from their own words, once", () => {
  const Ask = "Watch the price of 'Sharp Objects' on books.toscrape.com and tell me if it goes under £40";
  const watch: OwnAct = { kind: "watch", index: 0, text: "price of 'Sharp Objects' on books.toscrape.com", title: "Sharp Objects price" };
  const withRoutine = (over: Partial<OwnActsHost> = {}, said: Record<number, string> = { 7: Ask }) => {
    const drafts: WatchDraft[] = [];
    const made = fakeHost(
      {
        zone: () => "Europe/Lisbon",
        routine: async (draft) => {
          drafts.push(draft);
          return { text: "Asked them to sign it.", data: { title: draft.title } };
        },
        ...over,
      },
      said,
    );
    return { ...made, drafts };
  };

  it("hands the host exactly the title, their words, daily at 09:00 and their zone when the plan gives no days or time, and nothing else", async () => {
    const { acts, drafts, commands } = withRoutine();
    expect(await acts.execute([7], watch)).toMatchObject({ kind: "watch", outcome: "ran", title: "Sharp Objects price" });
    expect(drafts).toEqual([
      { title: "Sharp Objects price", text: "price of 'Sharp Objects' on books.toscrape.com", at: DEFAULT_REMINDER_TIME, days: ["daily"], tz: "Europe/Lisbon" },
    ]);
    expect(Object.keys(drafts[0] ?? {}).sort()).toEqual(["at", "days", "text", "title", "tz"]);
    expect(commands).toEqual([]);
  });

  it("keeps the days and the time of day the plan read: a weekly watch stays weekly, at its hour", async () => {
    const weekly = withRoutine({}, { 7: `${Ask}, check every Monday at 7:30am` });
    await weekly.acts.execute([7], { ...watch, time: "07:30", days: ["mon"] });
    expect(weekly.drafts[0]).toMatchObject({ at: "07:30", days: ["mon"] });
    // How often and when is the plan's reading of their words in any language: no word of a clock in English is looked for.
    const spanish = withRoutine({}, { 7: "Avísame si baja el precio de 'Sharp Objects' en books.toscrape.com, cada lunes a las ocho" });
    await spanish.acts.execute([7], {
      kind: "watch",
      index: 0,
      text: "precio de 'Sharp Objects' en books.toscrape.com",
      title: "Sharp Objects",
      time: "08:00",
      days: ["mon"],
    });
    expect(spanish.drafts[0]).toMatchObject({ at: "08:00", days: ["mon"] });
  });

  it("opens a watch the plan read in Spanish or Korean, with no word list of any language", async () => {
    const spanish = withRoutine({}, { 7: "Avísame si baja el precio de 'Sharp Objects' en books.toscrape.com" });
    expect(
      await spanish.acts.execute([7], { kind: "watch", index: 0, text: "precio de 'Sharp Objects' en books.toscrape.com", title: "Sharp Objects precio" }),
    ).toMatchObject({ kind: "watch", outcome: "ran", title: "Sharp Objects precio" });
    expect(spanish.drafts).toEqual([expect.objectContaining({ text: "precio de 'Sharp Objects' en books.toscrape.com", days: ["daily"], at: "09:00" })]);
    const korean = withRoutine({}, { 7: "books.toscrape.com에서 'Sharp Objects' 가격이 40파운드 아래로 떨어지면 알려줘" });
    expect(
      await korean.acts.execute([7], { kind: "watch", index: 0, text: "'Sharp Objects' 가격이 40파운드 아래로 떨어지면", title: "Sharp Objects 가격이" }),
    ).toMatchObject({ kind: "watch", outcome: "ran" });
    expect(korean.drafts).toHaveLength(1);
  });

  it("is done once: the same ask again answers already and does not call the host", async () => {
    const { acts, drafts } = withRoutine();
    await acts.execute([7], watch);
    expect(await acts.execute([7], watch)).toMatchObject({ kind: "watch", outcome: "already" });
    expect(drafts).toHaveLength(1);
  });

  it("is refused, and the host not called, for words that are not theirs, with no zone, and with no host hook", async () => {
    const page = withRoutine();
    expect(await page.acts.execute([7], { ...watch, text: "price of Sharp Objects now 47.82" })).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(await page.acts.execute([7], { ...watch, title: "Sharp Objects at 47.82" })).toMatchObject({ outcome: "refused", code: "not_asked" });
    const quoted = withRoutine({}, {});
    expect(await quoted.acts.execute([7], watch)).toMatchObject({ outcome: "refused", code: "not_allowed" });
    const zoneless = withRoutine({ zone: () => undefined });
    expect(await zoneless.acts.execute([7], watch)).toMatchObject({ outcome: "refused", code: "unavailable" });
    const bare = fakeHost({ zone: () => "UTC" }, { 7: Ask });
    expect(await bare.acts.execute([7], watch)).toMatchObject({ outcome: "refused", code: "unavailable" });
    for (const made of [page, quoted, zoneless]) {
      expect(made.drafts).toEqual([]);
    }
  });

  it("makes one watch for a message: a second, other watch is refused", async () => {
    expect(MOST_WATCHES).toBe(1);
    const { acts, drafts } = withRoutine({}, { 7: `${Ask}. Also watch the price of 'Sharp Objects' on books.toscrape.com and tell me if it falls` });
    await acts.execute([7], watch);
    expect(await acts.execute([7], { ...watch, text: "price of 'Sharp Objects'", title: "Sharp Objects" })).toMatchObject({
      outcome: "refused",
      code: "limit_reached",
    });
    expect(drafts).toHaveLength(1);
  });

  it("tells a refusal of the desk as it is, with their title", async () => {
    const { acts } = withRoutine({ routine: async () => ({ text: "Routines aren't available here.", error: "not_allowed" }) });
    expect(await acts.execute([7], watch)).toMatchObject({ outcome: "refused", code: "not_allowed", title: "Sharp Objects price" });
  });
});

// ---- an offer's yes ----

const callSam = {
  kind: "remind",
  text: "Call Sam",
  shown: 'Want me to remind you about "Call Sam" on Thursday at 9 am?',
  done: 'Reminder set for Thursday at 9 am: "Call Sam".',
  at: Date.UTC(2026, 10, 12, 17, 0),
  zone: "America/Los_Angeles",
} as const;

/** A thread with an offer open (made by turn t1 and shown as message 12) and the person's later message `seq` saying `body`. */
function offerHost(body: string, seq = 13) {
  const fake = fakeHost({}, { [seq]: body });
  fake.offers.make("t1", callSam);
  fake.offers.settle("t1", "", 12);
  return { ...fake, seq };
}

describe("OwnActs.answerOffer: any reply of theirs takes the offer for the turn's model", () => {
  it("every reply of theirs, a yes or a no, writes nothing here: the offer is taken for the turn's model to read", async () => {
    for (const reply of [
      "Yes please",
      "no thanks",
      "ok",
      "yes, but at 10",
      "just the reminder",
      "what's the weather?",
      "no thanks, but remind me at 5 to call Mum",
    ]) {
      const { acts, commands, seq, offers } = offerHost(reply);
      expect(await acts.answerOffer([seq]), reply).toBeUndefined();
      expect(commands).toEqual([]);
      expect(offers.open("")).toBeUndefined();
      expect(
        offers.consumedBy(seq)?.alternatives.map((each) => each.text),
        reply,
      ).toEqual(["Call Sam"]);
    }
  });

  it("a reply that is not their own record of this thread lets the offer lapse, taken by no one", async () => {
    const fake = fakeHost({ said: async () => ({ body: "Yes please", thread: "side-1" }) }, {});
    fake.offers.make("t1", callSam);
    fake.offers.settle("t1", "", 12);
    expect(await fake.acts.answerOffer([13])).toBeUndefined();
    expect(fake.offers.open("")).toBeUndefined();
    expect(fake.offers.consumedBy(13)).toBeUndefined();
  });

  it("a reminder act that names no day and no time runs no command and is the turn's model's (model_reads): code says nothing of it and keeps no reminder text waiting", async () => {
    for (const [body, text] of [
      ["Remind me to take out the bins", "take out the bins"],
      ["Remind me to call mom", "call mom"],
    ] as const) {
      const host = fakeHost({}, { 7: body });
      const receipt = await host.acts.execute([7], { kind: "remind", index: 0, text });
      expect(receipt, body).toMatchObject({ kind: "remind", outcome: "refused", code: "model_reads", text });
      expect(receiptText(receipt), body).toBeUndefined();
      expect(host.commands, body).toEqual([]);
      expect(host.offers.shown("t1"), body).toBeUndefined();
      host.offers.landed("t1", "", 8, "What time should it go off?");
      expect(host.offers.pending(""), body).toBeUndefined();
    }
  });

  it("a reminder for 'the thing' with no time is the turn's model's and keeps no pending record: a later time would set one of that name", async () => {
    const vague = fakeHost({}, { 7: "remind me about the thing" });
    const receipt = await vague.acts.execute([7], { kind: "remind", index: 0, text: "the thing" });
    expect(receipt).toMatchObject({ kind: "remind", outcome: "refused", code: "model_reads", text: "the thing" });
    expect(receiptText(receipt)).toBeUndefined();
    expect(vague.offers.shown("t1")).toBeUndefined();
    expect(vague.offers.pending("")).toBeUndefined();
    expect(vague.commands).toEqual([]);
  });

  it("a reply with no open offer touches nothing", async () => {
    const none = fakeHost({}, { 13: "yes" });
    expect(await none.acts.answerOffer([13])).toBeUndefined();
  });
});

// ---- end to end in workerd ----

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
}

async function setUp() {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", zone: "UTC" });
  const welcome = (await device.drain()).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, device };
}

type World = Awaited<ReturnType<typeof setUp>>;

const presence = (device: Device): string | undefined => device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : [])).at(-1);
const idle = (device: Device): Promise<void> => vi.waitFor(() => expect(["idle", "needs-you"]).toContain(presence(device)), { timeout: WAIT_MS });

const eventsOf = (spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }, name: string): Record<string, unknown>[] =>
  spy.mock.calls.flatMap((args) => {
    const line = args.map(String).join(" ");
    return line.startsWith(`{"event":"${name}"`) ? [JSON.parse(line) as Record<string, unknown>] : [];
  });

const answering = () => scriptedModel([], { text: [JSON.stringify({ ack: "", items: [{ words: "x", route: "answer" }] })] }, { answersIntake: true });

const tomorrow = (): string => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

/** A turn for `ask`, held open on its first model call; `act` is carried out for it, then the turn is let go with `after`. Returns what the turn did. */
async function turnWith(world: World, ask: string, act: (seq: number) => OwnAct | undefined, after: Scripted[] = [{ text: ["Done."] }]) {
  const { person, device } = world;
  const held = Promise.withResolvers<void>();
  const conversation = scriptedModel([{ commands: ["sylo time now"], hold: held.promise }, ...after]);
  const intake = answering();
  model.streamFn = (modelArg, context, options) => (isIntakeCall(context.messages) ? intake : conversation).streamFn(modelArg, context, options);
  const logged = vi.spyOn(console, "log");
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: ask });
  await vi.waitFor(() => expect(conversation.calls.length).toBe(1), { timeout: WAIT_MS });
  const sent = device.arrivals.map(({ frame }) => frame).find((frame) => frame.type === "message" && frame.from === "person" && frame.text === ask);
  const seq = sent?.type === "message" ? sent.seq : 0;
  const stub = stubOf(person.name);
  const wanted = act(seq);
  const receipt = wanted === undefined ? undefined : await runInDurableObject(stub, (instance) => instance.ownAct([seq], wanted));
  held.resolve();
  await vi.waitFor(() => expect(conversation.calls.length).toBeGreaterThan(1), { timeout: WAIT_MS }).catch(() => undefined);
  await idle(device);
  const cards = await runInDurableObject(stub, (instance) => instance.receiptFramesAt(CAPS_MINOR));
  const stored = await runInDurableObject(stub, (_instance, state) => ({
    carded: state.storage.kv.get("own.carded"),
    changes: state.storage.kv.get("own.changes"),
  }));
  return { receipt, logged, cards, stored, conversation };
}

describe("an act is carried out for a live turn by code", { timeout: FLOW_MS }, () => {
  it("A1: 'Remind me ...' is set once, with one card under the reply, recorded as their own change and carded", async () => {
    const world = await setUp();
    const act = (): OwnAct => ({ kind: "remind", index: 0, text: "Wish Sam happy birthday", date: tomorrow(), time: "09:00" });
    const ask = "Remind me to wish Sam happy birthday tomorrow at 9";
    const { receipt, logged, cards, stored } = await turnWith(world, ask, act);
    expect(receipt).toMatchObject({ outcome: "ran" });
    expect(receipt?.line).toMatch(/^Reminder set for/u);
    expect(eventsOf(logged, "reminder.set")).toHaveLength(1);
    expect(cards.filter((card) => card.kind === "reminder")).toHaveLength(1);
    expect(eventsOf(logged, "own.act")).toEqual([expect.objectContaining({ kind: "remind", outcome: "ran" })]);
    expect(eventsOf(logged, "own.change")).toEqual([expect.objectContaining({ kind: "reminder", recorded: true, reason: "owner" })]);
    // carded by `#cardsTold`, with no pending change needed for it
    expect(stored.carded).toEqual([expect.objectContaining({ kind: "reminder" })]);
    expect(JSON.stringify(stored)).not.toMatch(/Sam|birthday/u);
  });

  it("A5: the model's own 'remind add' after the act answers 'already', and sets nothing more", async () => {
    const world = await setUp();
    const date = tomorrow();
    const after: Scripted[] = [{ commands: [`sylo remind add --text 'Wish Sam happy birthday' --at ${date}T09:00 --zone UTC`] }, { text: ["Done."] }];
    const ask = "Remind me to wish Sam happy birthday tomorrow at 9";
    const { receipt, logged, cards, conversation } = await turnWith(
      world,
      ask,
      () => ({ kind: "remind", index: 0, text: "Wish Sam happy birthday", date, time: "09:00" }),
      after,
    );
    expect(receipt).toMatchObject({ outcome: "ran" });
    expect(JSON.stringify(conversation.calls.at(-1)?.messages)).toMatch(/already set/iu);
    expect(eventsOf(logged, "reminder.set")).toHaveLength(1);
    expect(cards.filter((card) => card.kind === "reminder")).toHaveLength(1);
  });

  it("A2: a turn that moves to a task at its first round keeps the one reminder and its one card", async () => {
    const world = await setUp();
    const date = tomorrow();
    const ask = "Remind me to wish Sam happy birthday tomorrow at 9";
    const { receipt, logged, cards } = await turnWith(world, ask, () => ({ kind: "remind", index: 0, text: "Wish Sam happy birthday", date, time: "09:00" }), [
      { text: ["Done."] },
    ]);
    expect(receipt).toMatchObject({ outcome: "ran" });
    expect(eventsOf(logged, "reminder.set")).toHaveLength(1);
    expect(cards.filter((card) => card.kind === "reminder")).toHaveLength(1);
  });

  it("P10-a: a note act saves the person's words `by: you`, so no background pass reads it as your Sylo's own fact", async () => {
    const world = await setUp();
    const words = "the dentist appointment is on 12 January 2027 at 2 pm";
    const { receipt } = await turnWith(world, `Make a note: ${words}`, () => ({ kind: "note", index: 0, text: words, fact: words }));
    expect(receipt).toMatchObject({ kind: "note", outcome: "ran" });
    const requestId = crypto.randomUUID();
    world.device.send({ type: "notes_list", requestId });
    const { frame: page } = await world.device.until((frame) => frame.type === "notes_page" && frame.requestId === requestId, WAIT_MS);
    const stored = page.type === "notes_page" ? page.notes : [];
    expect(stored.map((each) => [each.text, each.by])).toEqual([[expect.stringMatching(/dentist appointment is on 12 January 2027 at 2 pm/iu), "you"]]);
  });

  it("a note act keeps the model's third-person fact line, read by their name: never their own first person", async () => {
    const world = await setUp();
    world.device.send({ type: "profile", name: "Pip", character: "hedgehog", personName: "Hamed" });
    await world.device.drain();
    const said = "I met Medlyn on Hinge and my sister is Ana";
    const { receipt } = await turnWith(world, said, () => ({
      kind: "note",
      index: 0,
      text: said,
      fact: "{user} met Medlyn on Hinge and {user}'s sister is Ana",
      unasked: true,
    }));
    expect(receipt).toMatchObject({ kind: "note", outcome: "ran" });
    const live = (await liveNotes(world)).join("\n");
    expect(live).toContain("Hamed met Medlyn on Hinge and Hamed's sister is Ana");
    expect(live).not.toMatch(/\bI met\b|\bmy sister\b/iu);
  });

  it("a note's words are changed through the notes desk alone: an edit act's fix puts the note right in place (lab keeps with no gates)", async () => {
    const world = await setUp();
    const first = await turnWith(world, "my dentist is Dr Lee", () => ({
      kind: "note",
      index: 0,
      text: "my dentist is Dr Lee",
      fact: "{user}'s dentist is Dr Lee",
      unasked: true,
    }));
    expect(first.receipt).toMatchObject({ kind: "note", outcome: "ran" });
    const fixed = await turnWith(world, "sorry, it's Dr Leigh, I spelled it wrong", () => ({
      kind: "edit",
      index: 0,
      what: "note",
      words: "",
      to: { text: "Dr Leigh", fix: true },
    }));
    expect(fixed.receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    const requestId = crypto.randomUUID();
    world.device.send({ type: "notes_list", requestId });
    const { frame: page } = await world.device.until((frame) => frame.type === "notes_page" && frame.requestId === requestId, WAIT_MS);
    const live = (page.type === "notes_page" ? page.notes : []).map((each) => each.text);
    expect(live.filter((text) => /dentist/iu.test(text))).toEqual(["The person's dentist is Dr Leigh"]);
  });

  async function liveNotes(world: World): Promise<string[]> {
    const requestId = crypto.randomUUID();
    world.device.send({ type: "notes_list", requestId });
    const { frame: page } = await world.device.until((frame) => frame.type === "notes_page" && frame.requestId === requestId, WAIT_MS);
    return (page.type === "notes_page" ? page.notes : []).map((each) => each.text);
  }

  it("one writer: a statement is kept as a third-person fact whose source is their own message, and a name the model wrote is kept as written (lab keeps with no gates)", async () => {
    const world = await setUp();
    world.device.send({ type: "profile", name: "Pip", character: "hedgehog", personName: "Mira" });
    await world.device.drain();
    const said = "PLC means Parallel City btw";
    const { receipt } = await turnWith(world, said, () => ({ kind: "note", index: 0, text: said, fact: "PLC means Parallel City to Mira.", unasked: true }));
    expect(receipt).toMatchObject({ kind: "note", outcome: "ran" });
    expect((await liveNotes(world)).filter((text) => /PLC/u.test(text))).toEqual(["PLC means Parallel City to Mira."]);
    const requestId = crypto.randomUUID();
    world.device.send({ type: "notes_list", requestId });
    const { frame: page } = await world.device.until((frame) => frame.type === "notes_page" && frame.requestId === requestId, WAIT_MS);
    const row = (page.type === "notes_page" ? page.notes : []).find((each) => /PLC/u.test(each.text));
    expect(JSON.stringify(row?.sources)).toContain("PLC means Parallel City btw");
    // With no gates the keeper keeps the fact as the model wrote it (a name their words never held included); nothing of their own sentence is saved in its place.
    const asked = "Remember that my sister lives in Porto";
    const second = await turnWith(world, asked, () => ({
      kind: "note",
      index: 0,
      text: "my sister lives in Porto",
      fact: "Ana lives in Porto.",
    }));
    expect(second.receipt).toMatchObject({ kind: "note", outcome: "ran" });
    expect((await liveNotes(world)).join("\n")).not.toMatch(/sister lives in Porto/u);
  });

  it("one writer: a note act with no fact line saves nothing, and a first-person fact line is kept as the model wrote it (lab keeps with no gates), never turned into their words", async () => {
    const world = await setUp();
    world.device.send({ type: "profile", name: "Pip", character: "hedgehog", personName: "Mira" });
    await world.device.drain();
    const none = await turnWith(world, "Remember that I'm allergic to peanuts", () => ({ kind: "note", index: 0, text: "I'm allergic to peanuts" }));
    expect(none.receipt).toMatchObject({ kind: "note", outcome: "refused" });
    const voiced = await turnWith(world, "Remember that I'm allergic to cats", () => ({
      kind: "note",
      index: 0,
      text: "I'm allergic to cats",
      fact: "I'm allergic to cats.",
    }));
    expect(voiced.receipt).toMatchObject({ kind: "note", outcome: "ran" });
    expect(await liveNotes(world)).not.toContain("I'm allergic to peanuts");
    const third = await turnWith(world, "Remember that I'm allergic to moths", () => ({
      kind: "note",
      index: 0,
      text: "I'm allergic to moths",
      fact: "{user} is allergic to moths.",
    }));
    expect(third.receipt).toMatchObject({ kind: "note", outcome: "ran" });
    expect(await liveNotes(world)).toEqual(expect.arrayContaining(["Mira is allergic to moths."]));
  });

  it("an edit act whose words are their own first person changes the note to those words as written", async () => {
    const world = await setUp();
    world.device.send({ type: "profile", name: "Pip", character: "hedgehog", personName: "Mira" });
    await world.device.drain();
    await turnWith(world, "My gym locker is A4", () => ({
      kind: "note",
      index: 0,
      text: "My gym locker is A4",
      fact: "{user}'s gym locker is A4",
      unasked: true,
    }));
    await turnWith(world, "My sister Ana lives in Porto", () => ({
      kind: "note",
      index: 0,
      text: "My sister Ana lives in Porto",
      fact: "{user}'s sister Ana lives in Porto",
      unasked: true,
    }));
    const ours = async (): Promise<string[]> => (await liveNotes(world)).filter((text) => /locker|\bAna\b/iu.test(text));
    const before = await ours();
    expect(before).toHaveLength(2);
    const fixed = await turnWith(world, "Change my gym locker note to My gym locker is B12", () => ({
      kind: "edit",
      index: 0,
      what: "note",
      words: "gym locker",
      to: { text: "My gym locker is B12" },
    }));
    expect(fixed.receipt).toMatchObject({ kind: "edit", outcome: "ran" });
    expect(before.filter((text) => /locker/iu.test(text))).toEqual(["Mira's gym locker is A4"]);
    const after = await ours();
    expect(after).toHaveLength(2);
    expect(after.filter((text) => /locker/iu.test(text))).toEqual(["My gym locker is B12"]);
    expect(after.filter((text) => /\bAna\b/iu.test(text))).toEqual(before.filter((text) => /\bAna\b/iu.test(text)));
  });

  it("a correction whose old value is longer than the new one is never spliced into a longer old value", async () => {
    const world = await setUp();
    world.device.send({ type: "profile", name: "Pip", character: "hedgehog", personName: "Mira" });
    await world.device.drain();
    await turnWith(world, "My flight is on Tuesday at noon", () => ({
      kind: "note",
      index: 0,
      text: "My flight is on Tuesday at noon",
      fact: "{user}'s flight is on Tuesday at noon",
      unasked: true,
    }));
    await turnWith(world, "My flight is now Wednesday", () => ({
      kind: "edit",
      index: 0,
      what: "note",
      words: "flight",
      to: { text: "Wednesday", about: "flight", fix: true },
    }));
    const flights = (await liveNotes(world)).filter((text) => /flight/iu.test(text));
    expect(flights.join("\n")).not.toMatch(/Wednesday Tuesday|Tuesday at noon Wednesday/u);
    expect(flights).toContain("Mira's flight is on Tuesday at noon");
    expect(flights).toEqual(["Mira's flight is on Tuesday at noon"]);
  });

  it("R5 S2: a note act keeps the day their message stated beside 'yesterday', as the intake's own keep does", async () => {
    const world = await setUp();
    const said = "it's 8 May. my friend LUCKMPCaroline told me she went to her support group yesterday";
    const { receipt } = await turnWith(world, said, () => ({
      kind: "note",
      index: 0,
      text: said,
      fact: "{user}'s friend LUCKMPCaroline went to her support group yesterday",
      unasked: true,
    }));
    expect(receipt).toMatchObject({ kind: "note", outcome: "ran" });
    expect((await liveNotes(world)).filter((text) => /Caroline/u.test(text))).toEqual([expect.stringMatching(/yesterday \(7 May\)$/u)]);
    const party = "it's 14 August. LUCKMPMelanie told me last night was her daughter's birthday concert";
    // the intake's note act carries a cut of the message, which loses the day the message gave
    const second = await turnWith(world, party, () => ({
      kind: "note",
      index: 0,
      text: "last night was her daughter's birthday concert",
      fact: "last night was her daughter's birthday concert",
      unasked: true,
    }));
    expect(second.receipt).toMatchObject({ kind: "note", outcome: "ran" });
    expect((await liveNotes(world)).filter((text) => /daughter/u.test(text))).toEqual([expect.stringMatching(/concert \(13 Aug\)$/u)]);
  });

  it("R5 S2: a second entry on the same tag is a new note beside the first, never a refusal", async () => {
    const world = await setUp();
    const lines: [string, string][] = [
      [
        "tracking my LUCKMP splurges: I bought a luxury evening gown for a wedding, $800",
        "{user} bought a luxury evening gown for a wedding, $800 (LUCKMP splurges)",
      ],
      [
        "LUCKMP splurges: leather boots from a high-end Italian designer, $500. I also got a pack of graphic tees from H&M for $20 but that was nothing",
        "LUCKMP splurges: leather boots from a high-end Italian designer, $500",
      ],
      ["LUCKMP splurges: that designer handbag I got from Gucci, $1,200", "LUCKMP splurges: a designer handbag from Gucci, $1,200"],
    ];
    for (const [line, fact] of lines) {
      const { receipt } = await turnWith(world, line, () => ({ kind: "note", index: 0, text: line, fact, unasked: true }));
      expect(receipt, line).toMatchObject({ kind: "note", outcome: "ran" });
    }
    expect((await liveNotes(world)).filter((text) => /LUCKMP/u.test(text))).toHaveLength(3);
  });

  it("R5 S2: a food message from a person with a sensitive note is handed it by code before the first call, in the turn's block alone", async () => {
    const world = await setUp();
    const allergy = "I'm allergic to peanuts, it's serious";
    const first = await turnWith(world, allergy, () => ({
      kind: "note",
      index: 0,
      text: allergy,
      fact: "{user} is allergic to peanuts, it's serious",
      unasked: true,
      private: true,
    }));
    expect(first.receipt).toMatchObject({ kind: "note", outcome: "ran", private: true });
    const meal =
      "I'm booking my LUCKMP flight to Denver on Delta. they ask me to pick a meal: snack box with peanut butter crackers, chicken wrap, or vegetable pasta. which should I pick?";
    const { conversation, logged } = await turnWith(world, meal, () => undefined);
    const call = conversation.calls[0];
    // the marker and the note's own words follow the message in this turn's input; the earlier chat turn that said the allergy is not where it comes from
    const input = (call?.messages ?? []).filter((each) => each.role === "user").at(-1);
    expect(JSON.stringify(input)).toMatch(/Their sensitive notes this message may touch[\s\S]*allergic to peanuts/u);
    // never the prompt prefix, never a log line
    expect(JSON.stringify(call?.messages?.find((each) => each.role === "system"))).not.toMatch(/Their sensitive notes|allergic to peanuts/u);
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/allergic|peanut/iu);
    // a message about something else gets no search
    const other = await turnWith(world, "what's a good ten minute stretch for tight hips?", () => undefined);
    const otherInput = (other.conversation.calls[0]?.messages ?? []).filter((each) => each.role === "user").at(-1);
    expect(JSON.stringify(otherInput)).not.toMatch(/Their sensitive notes/u);
    // the lines are this request's alone: no later turn replays them from the thread's kept state, and nothing stored holds them
    expect(JSON.stringify(other.conversation.calls[0]?.messages)).not.toMatch(/Their sensitive notes/u);
    const kept = await runInDurableObject(stubOf(world.person.name), (_instance, state) => JSON.stringify([...state.storage.kv.list()]));
    expect(kept).not.toMatch(/Their sensitive notes/u);
  });

  it("A7: 'Add a to-do' is added with its card, recorded as their own change and carded; a refused word adds nothing", async () => {
    const world = await setUp();
    const ask = "Add a to-do: Top up Telnyx, balance is down to $4.12";
    const { receipt, cards, stored, logged } = await turnWith(world, ask, () => ({ kind: "todo", index: 0, text: "Top up Telnyx, balance is down to $4.12" }));
    expect(receipt).toMatchObject({ outcome: "ran" });
    expect(receipt?.line).toMatch(/^Added/u);
    expect(cards.filter((card) => card.kind === "todo").length).toBeGreaterThanOrEqual(1);
    expect(stored.carded).toEqual([expect.objectContaining({ kind: "todo" })]);
    expect(eventsOf(logged, "own.change")).toEqual([expect.objectContaining({ kind: "todo", recorded: true, reason: "owner" })]);
    const refused = await turnWith(await setUp(), "Add a to-do: Top up Telnyx", () => ({ kind: "todo", index: 0, text: "Top up Telnyx and pay rent" }));
    expect(refused.receipt).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(refused.cards.filter((card) => card.kind === "todo")).toHaveLength(0);
  });

  it("A9: a watch opens one routine card under the turn from their words", async () => {
    const ask = "Watch the price of 'Sharp Objects' on books.toscrape.com and tell me if it goes under £40";
    const watch = (): OwnAct => ({ kind: "watch", index: 0, text: "price of 'Sharp Objects' on books.toscrape.com", title: "Sharp Objects price" });
    const { receipt, logged } = await turnWith(await setUp(), ask, watch);
    expect(receipt).toMatchObject({ kind: "watch", outcome: "ran", title: "Sharp Objects price" });
    expect(eventsOf(logged, "routine.card_opened")).toEqual([expect.objectContaining({ origin: "turn" })]);
    expect(eventsOf(logged, "own.act")).toEqual([expect.objectContaining({ kind: "watch", outcome: "ran" })]);
    expect(JSON.stringify(eventsOf(logged, "own.act"))).not.toMatch(/Sharp|books/u);
  });

  it("A9: a watch act whose words are not theirs opens no card", async () => {
    const ask = "Watch the price of 'Sharp Objects' on books.toscrape.com and tell me if it goes under £40";
    const { receipt, logged } = await turnWith(await setUp(), ask, () => ({
      kind: "watch",
      index: 0,
      text: "price of Sharp Objects now 47.82",
      title: "Sharp Objects price",
    }));
    expect(receipt).toMatchObject({ outcome: "refused", code: "not_asked" });
    expect(eventsOf(logged, "routine.card_opened")).toHaveLength(0);
  });
});

describe("D-B: one writer of the told card", () => {
  it("A7: `OwnChanges.carded` has exactly one writer in the edge's sources, and #cardsFor writes none of its own", () => {
    const writers = syloSource.match(/\.carded\(/gu) ?? [];
    expect(writers).toHaveLength(1);
    const cardsFor = syloSource.slice(syloSource.indexOf("#cardsFor(turnId: string)"), syloSource.indexOf("#taskCardsFor(runId: string)"));
    expect(cardsFor).not.toMatch(/arded/u);
  });

  it("P1-o: a turn that read outside content shows and settles no offer, and the model has no desk to make one on", () => {
    expect(syloSource).not.toContain("#offerDesk");
    expect(syloSource).not.toContain("#outcomeHost");
    expect(syloSource).toMatch(/offerLine: \(turnId\) => \(!this\.#workOutside\(turnId\)/u);
  });
});

describe("removalSaid: ownership words select the person's own rows", () => {
  const rows = [
    { id: "1", text: "Tom's locker is B12.", note: 1 },
    { id: "2", text: "{user}'s locker is A4.", note: 2 },
  ];
  const clock = () => ({ date: "2026-11-20", time: "09:00" });
  const heard = (body: string, person?: string) => removalSaid(rows, body, clock, Date.UTC(2026, 10, 20), person);

  it("reads mine, my one and 'the one that's mine' as the person's own row, never Tom's", () => {
    for (const body of ["mine, A4", "the one that's mine", "mine", "A4", "my one"]) {
      const said = heard(body);
      expect(said.state, body).toBe("one");
      expect(
        said.rows.map((row) => row.id),
        body,
      ).toEqual(["2"]);
    }
  });

  it("reads Tom's as Tom's row alone", () => {
    const said = heard("Tom's");
    expect(said.state).toBe("one");
    expect(said.rows.map((row) => row.id)).toEqual(["1"]);
  });

  it("takes the person's own name as the owner too, and says nothing of a message that names no row", () => {
    const named = removalSaid(
      [
        { id: "1", text: "Tom's locker is B12.", note: 1 },
        { id: "2", text: "Mira's locker is A4.", note: 2 },
      ],
      "mine",
      clock,
      Date.UTC(2026, 10, 20),
      "Mira",
    );
    expect(named.rows.map((row) => row.id)).toEqual(["2"]);
    expect(heard("the blue one").state).toBe("unrelated");
  });
});
