// The command surface a model guesses at: names it uses for the same thing, words it leaves unquoted, and the manual a refusal carries so the
// next call is the one that works (commands spec, rules 31 and 37).
import { describe, expect, test } from "vitest";
import { readFlags } from "../flags.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";

const head = (text: string): string => text.split("\n\n")[0] ?? "";

describe("a refusal carries the manual", () => {
  test("the first refusal of an action hands over its page, the second only the error", async () => {
    const run = session();
    const first = await run.runWhole("sylo calendar list --colour red");
    expect(head(first)).toBe("error unknown_flag: sylo calendar list has no flag --colour.");
    expect(first).toContain("\n\nsylo calendar list: ");
    expect(first).toContain("Usage: sylo calendar list [--from <text>] [--days <n>]");
    const second = await run.runWhole("sylo calendar list --colour red");
    expect(second.startsWith("error unknown_flag: ")).toBe(true);
    expect(second).not.toContain("Flags:");
  });

  test("the usage hint is left out when the page that says it follows", async () => {
    const whole = await session().runWhole("sylo web search --limit 3");
    expect(head(whole)).toBe("error missing_flag: sylo web search needs --query.");
    expect(whole).toContain("Usage: sylo web search --query <text>");
  });

  test("the page counts as read: a consequential action that was refused for a flag then runs without a second manual refusal", async () => {
    const run = session();
    const first = await run.runWhole("sylo mail send --to a@example.com");
    expect(first.startsWith("error help_required: ")).toBe(true);
    const second = await run.runWhole("sylo mail send --to a@example.com");
    expect(head(second)).toMatch(/^error missing_flag: sylo mail send needs --body\./);
    expect(second).not.toContain("Flags:");
  });

  test("an action that does not exist hands over its namespace's actions with their usage, once", async () => {
    const run = session();
    const first = await run.runWhole("sylo calendar frobnicate");
    expect(head(first)).toMatch(/^error unknown_action: sylo calendar has no action named frobnicate\./);
    expect(first).toContain("  list [read]: ");
    expect(first).toContain("    sylo calendar list ");
    const second = await run.runWhole("sylo calendar frobnicate");
    expect(second.startsWith("error unknown_action: ")).toBe(true);
    expect(second).not.toContain("Actions:");
  });

  test("a refusal that carries a page is reported as a manual, so it takes no step from the run", async () => {
    const { executeTool } = await import("../tool.ts");
    const { COMMAND_LINE: commandLine } = await import("./session.fixture.ts");
    const { fakeContext } = await import("../testing.ts");
    const { ManualsRead } = await import("../run.ts");
    const outcome = await executeTool(
      commandLine,
      { command: "sylo web search --nope 1" },
      { manuals: new ManualsRead(), ctx: fakeContext({}).ctx, signal: new AbortController().signal },
    );
    expect(outcome).toMatchObject({ error: "unknown_flag", manual: true });
  });
});

describe("what a model guesses is read as what it means", () => {
  test("names for an action", async () => {
    const run = session();
    for (const line of [
      "sylo calendar events",
      "sylo calendar agenda --days 3",
      "sylo calendar today",
      "sylo mail find --query x",
      "sylo web fetch https://example.com",
      "sylo note find dentist",
    ]) {
      expect(head(await run.run(line)), line).not.toMatch(/^error unknown_action/);
    }
    // Never to something that does more than the word says.
    expect(head(await run.run("sylo mail reply --id 1"))).toMatch(/^error unknown_action/);
    expect(head(await run.run("sylo calendar delete --id 1"))).toMatch(/^error unknown_action/);
  });

  test("names for a flag", async () => {
    const run = session();
    expect(head(await run.run("sylo calendar list --date 2026-10-29 --max 5"))).not.toMatch(/^error unknown_flag/);
    expect(head(await run.run("sylo calendar list --Start_Date 2026-10-29"))).not.toMatch(/^error unknown_flag/);
    expect(head(await run.run("sylo mail search --q invoice --max-results 3"))).not.toMatch(/^error unknown_flag/);
    expect(head(await run.run("sylo mail read --message abc --email me@example.com"))).not.toMatch(/^error unknown_flag/);
    expect(head(await run.run("sylo app run --tool github.search --args q=x"))).not.toMatch(/^error unknown_flag/);
  });

  test("a bare word is the one value an action needs", async () => {
    const run = session();
    expect(await run.run("sylo web search")).toMatch(/^error missing_flag/);
    expect(head(await run.run("sylo weather Lisbon"))).not.toMatch(/^error (unknown_action|missing_flag|unexpected_argument)/);
    expect(head(await run.run("sylo weather forecast Lisbon --days 2"))).not.toMatch(/^error (unknown_action|missing_flag|unexpected_argument)/);
    expect(head(await run.run("sylo time now Asia/Tokyo"))).toMatch(/Asia\/Tokyo/);
    // A word close to the action's name is a slip of the name, and says so.
    expect(head(await run.run("sylo time nwo"))).toMatch(/^error unknown_action: [^\n]*\nhint: Did you mean now\?/);
  });

  test("never for an action that names an approval", async () => {
    const run = session();
    expect(head(await run.run("sylo mail send a@example.com"))).toMatch(/^error help_required/);
    expect(head(await run.run("sylo mail send a@example.com"))).toMatch(/^error unexpected_argument/);
  });
});

describe("the end of a range is the days to it, the end day included", () => {
  const list = COMMAND_LINE.catalog.actions.find((each) => each.namespace === "calendar" && each.action === "list");
  const days = (...words: string[]): unknown => {
    const read = list === undefined ? undefined : readFlags(list, words);
    return read?.ok === true ? read.values.days : read;
  };

  test("--to, --end, --until, --through are the days from --from to it, both listed", () => {
    expect(days("--from", "2026-10-23", "--to", "2026-10-30")).toBe(8);
    expect(days("--from", "2026-10-29", "--end=2026-10-30")).toBe(2);
    expect(days("--from", "2026-10-23", "--until", "2026-11-06")).toBe(15);
    expect(days("--from", "2026-10-23", "--through", "2026-10-24")).toBe(2);
  });

  test("a single day, and --days given wins", () => {
    expect(days("--from", "2026-10-29", "--to", "2026-10-29")).toBe(1);
    expect(days("--from", "2026-10-23", "--to", "2026-10-30", "--days", "3")).toBe(3);
  });

  test("a range the flag doesn't allow, an end before the start, or an end with no start is refused, not cut to fit", () => {
    for (const words of [
      ["--from", "2026-01-01", "--to", "2026-12-31"],
      ["--from", "2026-10-30", "--to", "2026-10-23"],
      ["--to", "2026-10-30"],
      ["--from", "tomorrow", "--to", "2026-10-30"],
    ]) {
      expect(days(...words)).toMatchObject({ ok: false, error: { code: "invalid_flag_value" } });
    }
  });

  test("a second end is a repeated flag", () => {
    expect(days("--from", "2026-10-23", "--to", "2026-10-24", "--until", "2026-10-30")).toMatchObject({ ok: false, error: { code: "repeated_flag" } });
  });

  test("an end that is no date is refused with the flags to use", () => {
    expect(days("--from", "2026-10-23", "--to", "next week")).toMatchObject({ ok: false, error: { code: "invalid_flag_value" } });
  });

  test("an action without --from and --days has no end", () => {
    const search = COMMAND_LINE.catalog.actions.find((each) => each.namespace === "web" && each.action === "search");
    expect(search === undefined ? undefined : readFlags(search, ["--query", "x", "--to", "2026-10-30"])).toMatchObject({
      ok: false,
      error: { code: "unknown_flag" },
    });
  });
});

describe("a consequential action takes no guessed spelling of a flag but the time zone's and the kind's", () => {
  const find = (namespace: string, action: string) => COMMAND_LINE.catalog.actions.find((each) => each.namespace === namespace && each.action === action);

  test("--email is not the account of a send, nor --after the start of a new event", () => {
    const send = find("mail", "send");
    const add = find("calendar", "add");
    expect(
      send === undefined ? undefined : readFlags(send, ["--to", "a@example.com", "--email", "b@example.com", "--subject", "s", "--body", "b"]),
    ).toMatchObject({
      ok: false,
      error: { code: "unknown_flag" },
    });
    expect(add === undefined ? undefined : readFlags(add, ["--title", "t", "--after", "2026-10-30T10:00"])).toMatchObject({
      ok: false,
      error: { code: "unknown_flag" },
    });
  });

  test("a read action still takes them", () => {
    const search = find("mail", "search");
    expect(search === undefined ? undefined : readFlags(search, ["--q", "dentist", "--email", "b@example.com", "--max", "3"])).toMatchObject({
      ok: true,
      values: { query: "dentist", account: "b@example.com", limit: 3 },
    });
  });
});

describe("a namespace's page lists each action's usage", () => {
  test("so one lookup is enough to call any of them", async () => {
    const page = await session().run("sylo help mail");
    expect(page).toMatch(/^sylo mail: /);
    expect(page).toContain("  search [read]: ");
    expect(page).toContain("    sylo mail search [--query <text>] [--day <text>] [--limit <n>] [--account <text>]");
  });
});
