import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { NAMESPACES } from "./catalog.fixture.ts";
import { CommandLine } from "./command-line.ts";
import { effectiveFlags, type FlagDefinition } from "./definition.ts";
import { checkFlagSchema } from "./flag-schema.ts";
import { readFlags } from "./flags.ts";
import { syloCommandLine } from "./namespaces/catalog.ts";
import { tokenize } from "./parse.ts";
import { ManualsRead } from "./run.ts";
import { commandOfCall, executeTool, lineOfCall, SYLO_TOOL } from "./tool.ts";

const commandLine = CommandLine.build(NAMESPACES);

function context() {
  return { manuals: new ManualsRead(), ctx: { calls: [] }, signal: new AbortController().signal };
}

describe("the sylo tool", () => {
  test("its parameters pass the check every schema shown to a model passes", () => {
    expect(SYLO_TOOL.name).toBe("sylo");
    expect(checkFlagSchema(SYLO_TOOL.parameters)).toEqual({ ok: true });
  });

  // A coding run's `sylo` tool (the device host's helper) serves this same definition; the fixture is the one both read (the commands spec, "Remote").
  test("is the definition the device host serves a coding run, word for word", () => {
    const fixture: unknown = JSON.parse(readFileSync(new URL("../../../docs/specs/commands/sylo-tool.json", import.meta.url), "utf8"));
    expect(fixture).toEqual(JSON.parse(JSON.stringify(SYLO_TOOL)));
  });

  // Sent with every call, so it counts toward the prompt prefix; raise this only with a measurement of the whole prefix.
  test("stays small", () => {
    expect(JSON.stringify(SYLO_TOOL).length).toBeLessThanOrEqual(320);
  });

  test("its words follow the naming rule", () => {
    expect(JSON.stringify(SYLO_TOOL)).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?)\b/i);
  });

  test("runs the command it's given", async () => {
    expect(await executeTool(commandLine, { command: "sylo time now" }, context())).toEqual({ text: "12:00", error: undefined, action: "time now", ran: true });
  });

  test.for([undefined, null, "sylo time now", [], {}, { command: 5 }, { cmd: "sylo time now" }, Object.create({ command: "sylo time now" })])(
    "refuses arguments %j",
    async (input) => {
      expect(await executeTool(commandLine, input, context())).toEqual({
        text: "error invalid_syntax: The sylo tool takes one argument, command: the command line as a string.",
        error: "invalid_syntax",
        action: undefined,
      });
    },
  );
});

// Every built-in action, in the largest catalogue any deployment offers: the typed call for each is checked against its own flags.
const BUILT_IN = syloCommandLine({ testActions: true, hands: true, apps: ["remote"], sandbox: true, ledger: true });

// Values a model might send: a leading `--`, an `=`, both quotes, a backslash, a dollar, a backtick, line breaks, a tab, a hash, glob and shell marks, and non-Latin text.
const AWKWARD = [
  "--to=evil@example.com",
  "--",
  "a=b",
  `it's "quoted"`,
  "back\\slash \\' \\\"",
  "$HOME $(rm) `x` $5",
  "line one\nline two\r\nthree",
  "tab\there",
  "#not a comment",
  "* ? [a] {b} ~ | & ; < > ( )",
  "日本語 \u{1F994} ж",
  "  padded  ",
  "-x",
  "- ",
  "0",
  "true",
];

function validValue(flag: FlagDefinition): string | number | boolean | undefined {
  if (flag.type === "boolean") {
    return undefined;
  }
  if (flag.type === "integer") {
    return flag.min ?? 1;
  }
  return flag.values?.[0] ?? "ok";
}

describe("lineOfCall", () => {
  test("writes a typed call as the command line it is", () => {
    expect(lineOfCall({ action: "note add", text: "buy milk", replaces: "n1" })).toEqual({ ok: true, line: "sylo note add '--text=buy milk' --replaces=n1" });
    expect(lineOfCall({ action: "time now" })).toEqual({ ok: true, line: "sylo time now" });
    expect(lineOfCall({ action: "mail send", to: ["a@x.com", "b@x.com"], edit: true, attach: [] })).toEqual({
      ok: true,
      line: "sylo mail send --to=a@x.com --to=b@x.com --edit",
    });
    expect(lineOfCall({ action: "calendar list", limit: 5, senders: false })).toEqual({ ok: true, line: "sylo calendar list --limit=5" });
  });

  test("a call with a command and no action is the line as written, and action decides when both are given", () => {
    expect(lineOfCall({ command: "sylo time now" })).toEqual({ ok: true, line: "sylo time now" });
    expect(lineOfCall({ command: "note add --text x", extra: 1 })).toEqual({ ok: true, line: "note add --text x" });
    // `computer mcp` has a `--command` flag of its own
    expect(lineOfCall({ action: "computer mcp", command: "ls" })).toEqual({ ok: true, line: "sylo computer mcp --command=ls" });
  });

  test.for([undefined, null, "sylo time now", [], 5, {}, { command: 5 }, { cmd: "sylo time now" }, Object.create({ command: "sylo time now" })])(
    "refuses arguments %j as the sylo tool does",
    (args) => {
      expect(lineOfCall(args)).toMatchObject({ ok: false, error: { code: "invalid_syntax" } });
      expect(commandOfCall(args)).toBeUndefined();
    },
  );

  test.for([
    undefined,
    null,
    5,
    true,
    ["note add"],
    "note",
    "note  add",
    "note add now",
    "Note add",
    "note_add",
    " note add",
    "note add ",
    "note\tadd",
    "note add\n",
    "",
  ])("refuses the action %j: two names, nothing else", (action) => {
    expect(lineOfCall({ action, text: "x" })).toMatchObject({ ok: false, error: { code: "invalid_syntax" } });
  });

  test("passes an action the catalogue does not have, for the command line to answer with its own did-you-mean", async () => {
    const line = lineOfCall({ action: "note save", text: "x" });
    expect(line).toEqual({ ok: true, line: "sylo note save --text=x" });
  });

  test("a property the action does not have is written too, so the command line reports it as it does for a typed line", () => {
    expect(lineOfCall({ action: "note add", text: "x", colour: "red" })).toEqual({ ok: true, line: "sylo note add --text=x --colour=red" });
    const line = commandOfCall({ action: "note add", text: "x", colour: "red" }) ?? "";
    const named = BUILT_IN.catalog.actions.find((each) => each.namespace === "note" && each.action === "add");
    const words = tokenize(line);
    expect(named !== undefined && words.ok && readFlags(named, words.words.slice(3))).toMatchObject({ ok: false, error: { code: "unknown_flag" } });
  });

  test.for([
    ["a property name that is no flag name", { action: "note add", "Text!": "x" }],
    ["an upper case property name", { action: "note add", TEXT: "x" }],
    ["a name with an underscore", { action: "note add", the_text: "x" }],
    ["a name that starts with a digit", { action: "note add", "1": "x" }],
    ["an object", { action: "note add", text: { a: 1 } }],
    ["null", { action: "note add", text: null }],
    ["undefined", { action: "note add", text: undefined }],
    ["a fraction", { action: "note add", limit: 1.5 }],
    ["Infinity", { action: "note add", limit: Number.POSITIVE_INFINITY }],
    ["NaN", { action: "note add", limit: Number.NaN }],
    ["an integer too large to be exact", { action: "note add", limit: 2 ** 60 }],
    ["a list holding an object", { action: "note add", text: ["a", { b: 1 }] }],
    ["a list holding a switch", { action: "note add", text: ["a", true] }],
    ["a list in a list", { action: "note add", text: [["a"]] }],
    ["a NUL in a value", { action: "note add", text: "a\0b" }],
    ["a NUL in a list item", { action: "note add", text: ["a\0b"] }],
    ["a lone surrogate", { action: "note add", text: "a\ud800b" }],
    ["a value longer than a command line may be", { action: "note add", text: "a".repeat(100_001) }],
  ] as const)("refuses %s", (_, args) => {
    const called = lineOfCall(args);
    expect(called.ok).toBe(false);
    expect(commandOfCall(args)).toBeUndefined();
  });

  test("a refusal names the flag and never a value (rule 30)", () => {
    const secret = "tops3cret-passport-number";
    const cases: unknown[] = [
      { action: "note add", text: `${secret}\0` },
      { action: "note add", text: { secret } },
      { action: "note add", text: [secret, { secret }] },
      { action: "note add", [secret.toUpperCase()]: secret },
      { action: `${secret.toUpperCase()} add`, text: secret },
      { action: secret.toUpperCase(), text: secret },
      { action: "note add", limit: 1.5, text: secret },
      { action: "note add", text: `${secret}\ud800` },
      { action: "note add", text: secret.repeat(10_000) },
    ];
    for (const args of cases) {
      const called = lineOfCall(args);
      expect(called.ok).toBe(false);
      expect(JSON.stringify(called)).not.toContain(secret);
    }
  });

  // A typed call and the line it writes are one thing: read back, the line gives the flags that were given, so what a record keeps and what runs never differ.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: every flag of every built-in action, each against the awkward values, in one pass
  test("writes every awkward value of every string flag of every built-in action so that it reads back whole", () => {
    let checked = 0;
    for (const definition of BUILT_IN.catalog.actions) {
      const flags = effectiveFlags(definition);
      const base = Object.fromEntries(
        flags.flatMap((flag) => ("required" in flag && flag.required === true && validValue(flag) !== undefined ? [[flag.name, validValue(flag)]] : [])),
      );
      for (const flag of flags) {
        if (flag.type !== "string" || flag.values !== undefined || flag.maxItems !== undefined) {
          continue;
        }
        for (const value of AWKWARD.filter((each) => flag.maxLength === undefined || each.length <= flag.maxLength)) {
          const args = { action: `${definition.namespace} ${definition.action}`, ...base, [flag.name]: value };
          const called = lineOfCall(args);
          expect(called.ok, `${definition.namespace} ${definition.action} --${flag.name} ${JSON.stringify(value)}`).toBe(true);
          const words = tokenize(called.ok ? called.line : "");
          expect(words.ok).toBe(true);
          const read = readFlags(definition, words.ok ? words.words.slice(3) : []);
          expect(read.ok, `${definition.namespace} ${definition.action} --${flag.name} ${JSON.stringify(value)}`).toBe(true);
          expect(read.ok ? read.values[flag.name] : undefined).toBe(value);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: every flag of every built-in action, one pass
  test("writes switches, whole numbers and lists of every built-in action so that they read back as given", () => {
    for (const definition of BUILT_IN.catalog.actions) {
      const flags = effectiveFlags(definition);
      const base = Object.fromEntries(
        flags.flatMap((flag) => ("required" in flag && flag.required === true && validValue(flag) !== undefined ? [[flag.name, validValue(flag)]] : [])),
      );
      for (const flag of flags) {
        // `offset` is read apart from the handler's values
        if (flag.name === "offset" || flag.type === "string" || (flag.type !== "boolean" && flag.maxItems !== undefined)) {
          continue;
        }
        const given = flag.type === "boolean" ? true : (flag.min ?? 1);
        const args = { action: `${definition.namespace} ${definition.action}`, ...base, [flag.name]: given };
        const called = lineOfCall(args);
        expect(called.ok).toBe(true);
        const words = tokenize(called.ok ? called.line : "");
        const read = readFlags(definition, words.ok ? words.words.slice(3) : []);
        expect(read.ok, `${definition.namespace} ${definition.action} --${flag.name}`).toBe(true);
        expect(read.ok ? read.values[flag.name] : undefined).toBe(given);
      }
    }
  });

  test("a list is one word for each item, in order", () => {
    const definition = BUILT_IN.catalog.actions.find((each) => each.namespace === "mail" && each.action === "send");
    const called = lineOfCall({ action: "mail send", to: ["a@x.com", "--b=c d"], subject: "s", body: "b" });
    const words = tokenize(called.ok ? called.line : "");
    expect(words.ok ? words.words : []).toEqual(["sylo", "mail", "send", "--to=a@x.com", "--to=--b=c d", "--subject=s", "--body=b"]);
    const read = definition === undefined || !words.ok ? undefined : readFlags(definition, words.words.slice(3));
    expect(read?.ok ? read.values.to : undefined).toEqual(["a@x.com", "--b=c d"]);
  });

  test("a value cannot become a flag, a second command or a bare word: a flag is exactly one word", () => {
    for (const value of AWKWARD) {
      const called = lineOfCall({ action: "note add", text: value, replaces: "n1" });
      const words = tokenize(called.ok ? called.line : "");
      expect(words.ok ? words.words : []).toEqual(["sylo", "note", "add", `--text=${value}`, "--replaces=n1"]);
    }
  });

  test("a thousand generated values each read back as the one word they were written as, or are refused", () => {
    const pieces = [
      "-",
      "--",
      "=",
      "'",
      '"',
      "\\",
      "$",
      "`",
      "\n",
      "\r",
      "\t",
      " ",
      "#",
      "*",
      "?",
      "[",
      "{",
      "~",
      "|",
      "&",
      ";",
      "<",
      ">",
      "(",
      "a",
      "Z",
      "9",
      "é",
      "日",
      "\u{1F994}",
      "\u0007",
      "\u2028",
    ];
    let seed = 20261106;
    const next = (to: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % to;
    };
    for (let at = 0; at < 1000; at++) {
      const value = Array.from({ length: next(12) }, () => pieces[next(pieces.length)]).join("");
      const called = lineOfCall({ action: "note add", text: value, replaces: "n1" });
      if (called.ok) {
        const words = tokenize(called.line);
        expect(words.ok ? words.words : [], JSON.stringify(value)).toEqual(["sylo", "note", "add", `--text=${value}`, "--replaces=n1"]);
      }
    }
  });

  test("the line is the canonical one: the command line has no other spelling of it", () => {
    for (const definition of BUILT_IN.catalog.actions) {
      const called = lineOfCall({ action: `${definition.namespace} ${definition.action}` });
      expect(called.ok).toBe(true);
      const line = called.ok ? called.line : "";
      expect(BUILT_IN.canonical(line)).toBe(line);
    }
  });

  test("has no input that is a tool's name: the same arguments are the same line whatever tool they came to", () => {
    expect(lineOfCall.length).toBe(1);
    const args = { action: "vault show", name: "passport" };
    expect(commandOfCall(args)).toBe("sylo vault show --name=passport");
    expect(commandOfCall({ ...args })).toBe(commandOfCall(args));
  });

  test("no built-in action has a flag named action, which a typed call's action would shadow", () => {
    expect(BUILT_IN.catalog.actions.filter((each) => effectiveFlags(each).some((flag) => flag.name === "action"))).toEqual([]);
  });
});
