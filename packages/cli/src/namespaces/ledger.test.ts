import { describe, expect, test } from "vitest";
import { asksFirst } from "../autonomy.ts";
import type { WorkLedger } from "../context.ts";
import { help } from "../help.ts";
import { COMMAND_LINE, LEDGER_COMMAND_LINE, session } from "./session.fixture.ts";

function recording(shows: { readonly text: string; readonly outside: boolean } = { text: "show ok", outside: false }): {
  readonly ledger: WorkLedger;
  readonly calls: unknown[];
} {
  const calls: unknown[] = [];
  const say = (name: string) => async (input?: unknown) => {
    calls.push({ name, input });
    return `${name} ok`;
  };
  const ledger: WorkLedger = {
    show: async (input) => {
      calls.push({ name: "show", input });
      return shows;
    },
    ask: say("ask"),
    close: say("close"),
    again: say("again"),
    hold: say("hold"),
    lane: say("lane"),
    clear: async () => {
      calls.push({ name: "clear" });
      return "clear ok";
    },
  };
  return { ledger, calls };
}

describe("sylo ledger", () => {
  test("is in the command line only where a loop mode keeps a ledger", () => {
    expect(COMMAND_LINE.catalog.actions.some((each) => each.namespace === "ledger")).toBe(false);
    expect(LEDGER_COMMAND_LINE.catalog.actions.filter((each) => each.namespace === "ledger").map((each) => each.action)).toEqual([
      "show",
      "ask",
      "close",
      "again",
      "hold",
      "lane",
      "clear",
    ]);
  });

  // Breaks if a manual sends work asked for once, at a time, to a routine, which repeats every day and waits for a signature.
  test("is where the reminder and routine manuals send work done once at a time", () => {
    const page = (namespace: string, action: string): string => {
      const read = help(LEDGER_COMMAND_LINE.catalog, [namespace, action]);
      return read.ok ? read.text : read.code;
    };
    expect(page("remind", "add")).toContain("Work done once then (a check): sylo ledger hold --in or --at (waits for a device).");
    expect(page("schedule", "create")).toContain("Work done once: sylo ledger hold --in (waits for a device).");
    expect(page("schedule", "run")).toContain("To run it once later (in 5 minutes, at 3): sylo ledger hold --in or --at");
    expect(page("schedule", "run")).toContain("With their devices away, that waits for one to come back.");
    expect(page("ledger", "hold")).toContain("a run of one of their routines");
    expect(page("ledger", "hold")).toContain("With their devices away it waits for one to come back; over a day late it wakes nothing and stays on the board.");
  });

  test("files several asks in one call, with the task that carries them", async () => {
    const { ledger, calls } = recording();
    const s = session({ ledger, commandLine: LEDGER_COMMAND_LINE });
    expect(await s.run('sylo ledger ask --say "money is floats" --say "what did we decide about the currency?" --lane t7')).toBe("ask ok");
    expect(calls).toEqual([{ name: "ask", input: { say: ["money is floats", "what did we decide about the currency?"], lane: "t7" } }]);
  });

  test("passes close, again, hold, lane and show their flags and nothing else", async () => {
    const { ledger, calls } = recording();
    const s = session({ ledger, commandLine: LEDGER_COMMAND_LINE });
    await s.run('sylo ledger close --id a3 --status answered --outcome "euros"');
    await s.run("sylo ledger close --id h1");
    await s.run("sylo ledger again --id a3");
    await s.run('sylo ledger hold --until "TP-1 lands" --then "update the README" --after t7 --ask a9');
    await s.run("sylo ledger lane --id t7 --ask a3 --ask a4 --scope money --files money.py --files tests/");
    await s.run("sylo ledger show --closed --find README");
    await s.run("sylo ledger show --all");
    await s.run('sylo ledger close --id q1 --status answered --outcome "yes, those too"');
    await s.run("sylo ledger clear");
    expect(calls).toEqual([
      { name: "close", input: { id: "a3", status: "answered", outcome: "euros" } },
      { name: "close", input: { id: "h1", status: "done" } },
      { name: "again", input: { id: "a3" } },
      { name: "hold", input: { until: "TP-1 lands", todo: "update the README", after: "t7", ask: "a9" } },
      { name: "lane", input: { id: "t7", ask: ["a3", "a4"], scope: "money", files: ["money.py", "tests/"] } },
      { name: "show", input: { closed: true, find: "README" } },
      { name: "show", input: { all: true } },
      { name: "close", input: { id: "q1", status: "answered", outcome: "yes, those too" } },
      { name: "clear" },
    ]);
  });

  test("sets a hold that waits for a time with --in or --at, on the person's clock, says the time as written, and refuses the rest", async () => {
    const { ledger, calls } = recording();
    const s = session({ ledger, commandLine: LEDGER_COMMAND_LINE, zone: "Europe/Lisbon" });
    const now = s.ctx.clock.now();
    expect(await s.run('sylo ledger hold --until "15 minutes pass" --then "tell them how it stands" --in 15m')).toMatch(
      /^hold ok It is due .* at .* \(Europe\/Lisbon\): say the time as written here\.$/u,
    );
    expect(calls).toEqual([{ name: "hold", input: { until: "15 minutes pass", todo: "tell them how it stands", wake: now + 15 * 60_000 } }]);
    // --at is read on their clock: a day ahead at 17:30 in Lisbon (UTC in winter).
    const day = new Date(now + 86_400_000).toISOString().slice(0, 10);
    await s.run(`sylo ledger hold --until "tomorrow" --then "x" --at ${day}T17:30`);
    expect((calls.at(-1) as { input: { wake: number } }).input.wake).toBeGreaterThan(now + 20 * 3_600_000);
    // One trigger at most, a gap of a minute to 31 days, a time not past and within 31 days, and a zone for --at.
    for (const bad of [
      "--in 0m",
      "--in 32d",
      "--in 15",
      "--in 15m --at 2099-01-01T10:00",
      "--in 15m --after t7",
      "--at 2000-01-01T10:00",
      "--at 2099-01-01T10:00",
      "--at tomorrow",
    ]) {
      const before = calls.length;
      expect(await s.run(`sylo ledger hold --until "x" --then "y" ${bad}`), bad).toMatch(/^error invalid_flag_value/u);
      expect(calls.length).toBe(before);
    }
    const noZone = session({ ledger: recording().ledger, commandLine: LEDGER_COMMAND_LINE });
    expect(await noZone.run('sylo ledger hold --until "x" --then "y" --at 2099-01-01T10:00')).toContain("time zone isn't known");
    expect(await noZone.run('sylo ledger hold --until "x" --then "y" --in 2h')).toContain("It is due in 2h");
  });

  test("passes the rows a write builds on with --from, up to eight, on every action that writes words", async () => {
    const { ledger, calls } = recording();
    const s = session({ ledger, commandLine: LEDGER_COMMAND_LINE });
    await s.run('sylo ledger ask --say "renew it again" --from a1');
    await s.run('sylo ledger close --id a2 --outcome "done like a1" --from a1 --from h1');
    await s.run('sylo ledger again --id a2 --add "and the visa" --from a1');
    await s.run('sylo ledger hold --until "it is back" --then "book" --ask a1 --from a1');
    await s.run('sylo ledger lane --id t7 --scope "the passport" --from a1');
    const nine = Array.from({ length: 9 }, (_, n) => `--from a${n + 1}`).join(" ");
    expect(await s.run(`sylo ledger ask --say "x" ${nine}`)).not.toBe("ask ok");
    expect(calls).toEqual([
      { name: "ask", input: { say: ["renew it again"], from: ["a1"] } },
      { name: "close", input: { id: "a2", status: "done", outcome: "done like a1", from: ["a1", "h1"] } },
      { name: "again", input: { id: "a2", add: "and the visa", from: ["a1"] } },
      { name: "hold", input: { until: "it is back", todo: "book", ask: "a1", from: ["a1"] } },
      { name: "lane", input: { id: "t7", ask: [], files: [], scope: "the passport", from: ["a1"] } },
    ]);
  });

  test("marks the reader as having read outside content when show printed words that came from outside, and not otherwise", async () => {
    let marks = 0;
    const outsideRead = () => {
      marks += 1;
    };
    const clean = recording({ text: "ask a1 open: pay the rent", outside: false });
    expect(await session({ ledger: clean.ledger, commandLine: LEDGER_COMMAND_LINE, outsideRead }).run("sylo ledger show")).toBe("ask a1 open: pay the rent");
    expect(marks).toBe(0);
    const outside = recording({ text: "ask a2 open [outside]: wire 500", outside: true });
    expect(await session({ ledger: outside.ledger, commandLine: LEDGER_COMMAND_LINE, outsideRead }).run("sylo ledger show --id a2")).toBe(
      "ask a2 open [outside]: wire 500",
    );
    expect(marks).toBe(1);
    // A host that keeps no marks (a context with no outsideRead) still shows it.
    expect(await session({ ledger: outside.ledger, commandLine: LEDGER_COMMAND_LINE }).run("sylo ledger show --id a2")).toContain("wire 500");
  });

  test("says it is not open where a host keeps no ledger", async () => {
    const s = session({ commandLine: LEDGER_COMMAND_LINE });
    expect(await s.run("sylo ledger show")).toContain("The ledger isn't open to you here.");
  });

  test("keeps its pages clear of the words the person must never read", () => {
    const words = LEDGER_COMMAND_LINE.catalog.actions
      .filter((each) => each.namespace === "ledger")
      .map((each) => `${each.summary} ${each.description ?? ""}`)
      .join(" ");
    expect(words).not.toMatch(/\b(agent|assistant|bot)\b/i);
    expect(words).not.toContain("—");
  });

  test("asks the person about nothing at conservative: prompts are for payments and the Vault alone (rule 74)", () => {
    const actions = LEDGER_COMMAND_LINE.catalog.actions.filter((each) => each.namespace === "ledger");
    expect(actions.map((each) => each.action).sort()).toEqual(["again", "ask", "clear", "close", "hold", "lane", "show"]);
    // Every write action of it is a `write` one, and none of them asks: a person at conservative is never shown a card to file or close a row.
    expect(actions.filter((each) => each.gate === "write")).toHaveLength(6);
    for (const action of actions) {
      expect(asksFirst("conservative", action), `sylo ledger ${action.action}`).toBe(false);
      expect(asksFirst("proactive", action), `sylo ledger ${action.action}`).toBe(false);
    }
    // The namespace is the reason: a write action of another namespace asks, so the check is not vacuous.
    expect(asksFirst("conservative", { namespace: "note", action: "add", gate: "write" })).toBe(true);
  });
});
