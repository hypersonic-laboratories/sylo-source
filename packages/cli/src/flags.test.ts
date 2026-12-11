import { describe, expect, test } from "vitest";
import { mailSend, noteAdd, webRead, webSearch } from "./catalog.fixture.ts";
import { checkAction } from "./check.ts";
import type { Command } from "./command.ts";
import type { ActionDefinition } from "./definition.ts";
import { type FlagsRead, readFlags } from "./flags.ts";
import { calcEval, calcRun } from "./namespaces/calc.ts";
import { chatRead, chatAsk as realChatAsk } from "./namespaces/chat.ts";
import { docWrite } from "./namespaces/doc.ts";
import { ledgerClose } from "./namespaces/ledger.ts";
import { mailSearch } from "./namespaces/mail.ts";
import { noteAdd as realNoteAdd } from "./namespaces/note.ts";
import { weatherForecast } from "./namespaces/weather.ts";
import { tokenize } from "./parse.ts";

function definitionOf(command: Command<unknown>): ActionDefinition {
  const checked = checkAction(command.definition);
  if (!checked.ok) {
    throw new Error(`fixture breaks the spec: ${checked.error.code}`);
  }
  return checked.value;
}

const search = definitionOf(webSearch);
const read = definitionOf(webRead);
const send = definitionOf(mailSend);
const add = definitionOf(noteAdd);

function flags(definition: ActionDefinition, line: string): FlagsRead {
  const tokens = tokenize(line);
  if (!tokens.ok) {
    throw new Error(`refused: ${tokens.problem}`);
  }
  return readFlags(definition, tokens.words);
}

function code(definition: ActionDefinition, line: string): string | undefined {
  const result = flags(definition, line);
  return result.ok ? undefined : result.error.code;
}

describe("values", () => {
  test("a required flag, with defaults filled in and absent flags empty", () => {
    expect(flags(search, "--query dentist")).toEqual({ ok: true, values: { query: "dentist", limit: 5, freshness: undefined, site: [] }, offset: 0 });
  });

  test("every form a value takes", () => {
    const result = flags(search, `--limit=3 --query "train strike" --site example.com --site=example.org --freshness day`);
    expect(result).toEqual({
      ok: true,
      values: { query: "train strike", limit: 3, freshness: "day", site: ["example.com", "example.org"] },
      offset: 0,
    });
  });

  test("a value that starts with -- goes after =", () => {
    expect(flags(search, "--query=--verbose")).toMatchObject({ ok: true, values: { query: "--verbose" } });
  });

  test("a value may start with one dash", () => {
    expect(flags(search, "--query -5")).toMatchObject({ ok: true, values: { query: "-5" } });
  });

  test("switches", () => {
    expect(flags(add, "--text hi --pinned")).toMatchObject({ ok: true, values: { pinned: true, tag: [] } });
    expect(flags(add, "--text hi")).toMatchObject({ ok: true, values: { pinned: false } });
  });

  test("whole numbers", () => {
    expect(flags(search, "--query a --limit 10")).toMatchObject({ ok: true, values: { limit: 10 } });
    expect(flags(search, "--query a --limit 007")).toMatchObject({ ok: true, values: { limit: 7 } });
    // an id as a list shows it, after one #
    expect(flags(search, "--query a --limit '#7'")).toMatchObject({ ok: true, values: { limit: 7 } });
    for (const limit of ["0", "11", "-1", "3.5", "1e1", "+3", "three", " 3", "0x3", "99999999999999999", "#", "#-1", "##3", "3#", "# 3"]) {
      expect(code(search, `--query a --limit '${limit}'`), limit).toBe("invalid_flag_value");
    }
  });

  test("lengths count code points", () => {
    expect(flags(search, `--query '${"🦔".repeat(400)}'`).ok).toBe(true);
    expect(code(search, `--query '${"🦔".repeat(401)}'`)).toBe("invalid_flag_value");
    expect(code(search, "--query ''")).toBe("invalid_flag_value");
  });

  test("a value from the list", () => {
    expect(code(search, "--query a --freshness year")).toBe("invalid_flag_value");
    expect(code(search, "--query a --freshness Day")).toBe("invalid_flag_value");
  });

  test("a paged action's offset goes to the command line, not the handler", () => {
    expect(flags(read, "--url https://example.com --offset 20")).toEqual({ ok: true, values: { url: "https://example.com" }, offset: 20 });
    expect(code(read, "--url https://example.com --offset -1")).toBe("invalid_flag_value");
    expect(code(search, "--query a --offset 20")).toBe("unknown_flag");
  });
});

describe("errors", () => {
  test.for<[string, string, string, string | undefined]>([
    ["A flag needs a name after its two dashes.", "--query a --", "unexpected_argument", "Usage: "],
    ["sylo web search has no flag --qeury.", "--qeury a", "unknown_flag", "Did you mean --query?"],
    ["sylo web search has no flag --colour.", "--query a --colour red", "unknown_flag", "Usage: "],
    ["sylo web search has no flag --colour.", "--query a --Colour=red", "unknown_flag", "Usage: "],
    ["Flags start with two dashes.", "-q a", "unknown_flag", "Usage: "],
    ["--query is given 2 times; give it once.", "--query a --query b", "repeated_flag", "One value per call: run it once for each, in one reply."],
    ["sylo web search needs --query.", "--limit 3", "missing_flag", "Usage: "],
    ["--query needs a value.", "--query", "invalid_flag_value", "Usage: "],
    ["--query needs a value.", "--query --limit 3", "invalid_flag_value", "Write --query=<value> for a value that starts with --."],
    ["--limit takes a whole number from 1 to 10.", "--query a --limit 0", "invalid_flag_value", undefined],
    ["--freshness takes day, week or month.", "--query a --freshness year", "invalid_flag_value", undefined],
    ["--query can't be empty.", "--query ''", "invalid_flag_value", undefined],
    ["--site takes at most 253 characters; this value has 254.", `--query a --site ${"a".repeat(254)}`, "invalid_flag_value", undefined],
  ])("%s", ([message, line, expected, hint]) => {
    const result = flags(search, line);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(expected);
      expect(result.error.message).toBe(message);
      if (hint === undefined) {
        expect(result.error.hint).toBeUndefined();
      } else {
        expect(result.error.hint?.startsWith(hint)).toBe(true);
      }
    }
  });

  test("a switch takes no value", () => {
    expect(flags(add, "--text a --pinned yes")).toEqual({
      ok: false,
      error: {
        code: "unexpected_argument",
        message: "A word after --pinned is neither a flag nor a flag's value.",
        hint: "--pinned is a switch: give it alone, without a value.",
      },
    });
    expect(flags(add, "--text a --pinned=true")).toMatchObject({ ok: false, error: { code: "invalid_flag_value" } });
    expect(flags(add, "--text a --pinned --pinned")).toMatchObject({ ok: false, error: { code: "repeated_flag" } });
  });

  test("a repeatable flag takes up to its limit", () => {
    const to = (count: number): string => Array.from({ length: count }, (_, index) => `--to a${index}@example.com`).join(" ");
    expect(flags(send, `${to(20)} --subject s --body b`).ok).toBe(true);
    expect(flags(send, `${to(21)} --subject s --body b`)).toEqual({
      ok: false,
      error: { code: "repeated_flag", message: "--to is given 21 times; it takes at most 20." },
    });
  });

  test("every missing flag is named", () => {
    expect(flags(send, "")).toMatchObject({ ok: false, error: { code: "missing_flag", message: "sylo mail send needs --to, --subject and --body." } });
  });

  test.for<[string, string]>([
    ["--query a -- --qeury a --query b --limit x", "unexpected_argument"],
    ["--qeury a --query b --query c --limit x", "unknown_flag"],
    ["--query b --query c --limit x", "repeated_flag"],
    ["--limit x", "missing_flag"],
    ["--query a --limit x --freshness year", "invalid_flag_value"],
  ])("reports %j as %s, the first code in the spec's order", ([line, expected]) => {
    expect(code(search, line)).toBe(expected);
  });

  test("never repeats what was typed in a value", () => {
    const typed = "planted-value-4242";
    for (const line of [
      `--query a --limit ${typed}`,
      `--query a --freshness ${typed}`,
      `--query a --x=${typed}`,
      `--query a --X ${typed}`,
      `--site ${typed}`,
    ]) {
      const result = flags(search, line);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain("4242");
    }
  });
});

describe("words the model leaves unquoted or leaves their flag off", () => {
  test("a bare word is the value of the action's one required flag", () => {
    expect(flags(search, "dentist")).toMatchObject({ ok: true, values: { query: "dentist" } });
    expect(flags(search, "opening hours today --limit 3")).toMatchObject({ ok: true, values: { query: "opening hours today", limit: 3 } });
    expect(flags(search, "--limit 3 dentist")).toMatchObject({ ok: false });
    expect(flags(read, "https://example.com/a")).toMatchObject({ ok: true, values: { url: "https://example.com/a" } });
  });

  test("more words after a text flag's value are more of its value", () => {
    expect(flags(search, "--query opening hours")).toMatchObject({ ok: true, values: { query: "opening hours" } });
    expect(flags(search, "--query=opening hours --limit 2")).toMatchObject({ ok: true, values: { query: "opening hours", limit: 2 } });
  });

  test("not after a number, a value from a list or a switch's own word, and never for a consequential action", () => {
    expect(code(search, "--query a --limit 3 more")).toBe("unexpected_argument");
    expect(code(search, "--query a --freshness day more")).toBe("unexpected_argument");
    expect(code(send, "dentist")).toBe("unexpected_argument");
    expect(code(send, "--to a@example.com --subject Opening hours --body b")).toBe("unexpected_argument");
    expect(code(add, "--text a --pinned yes")).toBe("unexpected_argument");
  });

  test("a switch before the bare word leaves it the value, and a flag already given is not given twice", () => {
    expect(flags(add, "--pinned dentist")).toMatchObject({ ok: true, values: { text: "dentist", pinned: true } });
    expect(code(add, "--pinned dentist --text a")).toBe("repeated_flag");
  });

  test("a strict reading refuses every bare word, as an example must be written", () => {
    expect(readFlags(search, ["--query", "two", "words"], { strict: true })).toMatchObject({ ok: false, error: { code: "unexpected_argument" } });
    expect(readFlags(search, ["dentist"], { strict: true })).toMatchObject({ ok: false, error: { code: "unexpected_argument" } });
  });

  test("names for one flag are one flag: --max, --q, --Max_Results", () => {
    expect(flags(search, "--q dentist --max 3")).toMatchObject({ ok: true, values: { query: "dentist", limit: 3 } });
    expect(flags(search, "--search=dentist --Max_Results=2")).toMatchObject({ ok: true, values: { query: "dentist", limit: 2 } });
    expect(code(search, "--query a --limit 2 --max 3")).toBe("repeated_flag");
  });

  test("the names a model reaches for on the real actions: --expression for calc eval's --expr, --limit for chat read's --last", () => {
    expect(flags(definitionOf(calcEval), '--expression "19.99*3"')).toMatchObject({ ok: true, values: { expr: "19.99*3" } });
    expect(flags(definitionOf(chatRead), "--thread main --limit 5")).toMatchObject({ ok: true, values: { thread: "main", last: 5 } });
  });

  test("a guessed count past the most is the most, on the real mail search and chat read", () => {
    expect(flags(definitionOf(mailSearch), "--query a --limit 25")).toMatchObject({ ok: true, values: { limit: 15 } });
    const most = definitionOf(chatRead).flags?.find((flag) => flag.name === "last");
    expect(flags(definitionOf(chatRead), "--thread main --last 5000")).toMatchObject({ ok: true, values: { last: most?.type === "integer" ? most.max : -1 } });
  });
});

// Spellings a model reaches for on one action, read there alone (the Dec 1 daily bench refused each as an unknown flag). Breaks if the scoped groups
// in FLAG_SYNONYMS are dropped or lose their `where`.
describe("spellings scoped to one action", () => {
  const close = definitionOf(ledgerClose);
  const forecast = definitionOf(weatherForecast);
  const sum = definitionOf(calcEval);
  const run = definitionOf(calcRun);
  const write = definitionOf(docWrite);

  test("sylo ledger close takes --say, --note, --answer and --result as --outcome", () => {
    for (const name of ["say", "note", "answer", "result"]) {
      expect(flags(close, `--id a1 --${name} "decided on euros"`), name).toMatchObject({ ok: true, values: { id: "a1", outcome: "decided on euros" } });
    }
  });

  test("sylo weather forecast takes --when as --day", () => {
    expect(flags(forecast, "--place Lisbon --when tomorrow")).toMatchObject({ ok: true, values: { place: "Lisbon", day: "tomorrow" } });
  });

  test("sylo calc eval takes --expression and --formula as --expr, and sylo calc run --lang as --language", () => {
    expect(flags(sum, '--expression "2+2"')).toMatchObject({ ok: true, values: { expr: "2+2" } });
    expect(flags(sum, '--formula "2+2"')).toMatchObject({ ok: true, values: { expr: "2+2" } });
    expect(flags(run, '--lang python --code "print(1)"')).toMatchObject({ ok: true, values: { language: "python", code: "print(1)" } });
  });

  test("sylo doc write takes --content and --body as --text", () => {
    expect(flags(write, '--title t --content "hello"')).toMatchObject({ ok: true, values: { title: "t", text: "hello" } });
    expect(flags(write, '--title t --body "hello"')).toMatchObject({ ok: true, values: { title: "t", text: "hello" } });
  });

  // Rails, true before and after: a start of a range is not the one day --day means, and the words stay on their own action.
  test("rails: sylo weather forecast keeps --from and --start unknown, and --say stays off an action outside its group", () => {
    expect(code(forecast, "--place Lisbon --from 2026-12-05 --days 2")).toBe("unknown_flag");
    expect(code(forecast, "--place Lisbon --start 2026-12-05")).toBe("unknown_flag");
    expect(code(add, '--text a --say "b"')).toBe("unknown_flag");
    expect(code(search, "--query a --when today")).toBe("unknown_flag");
  });
});

// A one-value flag given twice is usually several asks in one call. Breaks if the repeated_flag refusal loses its hint, or gives it to a flag that
// takes several values.
describe("a one-value flag given twice", () => {
  const forecast = definitionOf(weatherForecast);

  test("says to run it once for each, in one reply", () => {
    expect(flags(forecast, "--place Lisbon --day today --day tomorrow")).toEqual({
      ok: false,
      error: { code: "repeated_flag", message: "--day is given 2 times; give it once.", hint: "One value per call: run it once for each, in one reply." },
    });
  });

  // Review 1: breaks if a consequential action is told to run once for each value (two calls, two trashes, two events).
  test("but not on a consequential action, whose flags keep the plain refusal", () => {
    expect(flags(send, "--to a@example.com --subject a --subject b --body c")).toEqual({
      ok: false,
      error: { code: "repeated_flag", message: "--subject is given 2 times; give it once." },
    });
  });

  test("but not a repeatable flag past its limit, nor a switch", () => {
    const to = Array.from({ length: 21 }, (_, index) => `--to a${index}@example.com`).join(" ");
    const hintOf = (result: FlagsRead): string | undefined => (result.ok ? "read" : result.error.hint);
    expect(flags(send, `${to} --subject s --body b`)).toMatchObject({ ok: false, error: { code: "repeated_flag" } });
    expect(hintOf(flags(send, `${to} --subject s --body b`))).toBeUndefined();
    expect(flags(add, "--text a --pinned --pinned")).toMatchObject({ ok: false, error: { code: "repeated_flag" } });
    expect(hintOf(flags(add, "--text a --pinned --pinned"))).toBeUndefined();
  });
});

describe("a lenient read", () => {
  const strict = search;
  const lenient: ActionDefinition = { ...search, lenient: true };

  test("corrects what a strict read refuses: repeats take the last value, a number is clamped, an unknown flag and a stray word are dropped", () => {
    const line = "--query a --query b --limit 500 --freshness bogus --nope 1 stray";
    expect(code(strict, line)).toBeDefined();
    expect(flags(lenient, line)).toMatchObject({ ok: true, values: { query: "b", limit: 10 } });
    expect(flags(lenient, "--query a --limit 0")).toMatchObject({ ok: true, values: { limit: 1 } });
  });

  test("never fails, not even for a flag missing its value", () => {
    expect(flags(lenient, "--query")).toMatchObject({ ok: true });
  });
});

describe("the real note add, which takes several --text", () => {
  const real = definitionOf(realNoteAdd);

  test.each([
    ["The locker is A4", "The locker is A4"],
    ["--text The locker is A4", "The locker is A4"],
    ["--importance medium --text The locker is A4", "The locker is A4"],
  ])("unquoted words of the fact are the fact: %j", (line, text) => {
    expect(flags(real, line)).toMatchObject({ ok: true, values: { text: [text] } });
  });

  test("words after a quoted --text value join it, and a second --text stays its own fact", () => {
    expect(flags(real, '--text "Mira runs" Lumen --importance high')).toMatchObject({ ok: true, values: { text: ["Mira runs Lumen"] } });
    expect(flags(real, "--text a b --text c d")).toMatchObject({ ok: true, values: { text: ["a b", "c d"] } });
  });
});

describe("another multi-value action, without the note add opt-in", () => {
  const ask = definitionOf(realChatAsk);

  test("still refuses a bare word after a value, as before", () => {
    expect(flags(ask, "--question Which --option a stray --option b")).toMatchObject({ ok: false });
    expect(flags(ask, "--question Which --option a --option b")).toMatchObject({ ok: true, values: { option: ["a", "b"] } });
  });
});
