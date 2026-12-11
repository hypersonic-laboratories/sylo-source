import { describe, expect, expectTypeOf, test } from "vitest";
import { mailSend, NAMESPACES, noteAdd, PAGE, type TestContext, timeNow, webSearch } from "./catalog.fixture.ts";
import { type ActionSpec, type Call, CommandError, defineCommand, defineNamespace, defineRouted, type FlagValuesOf } from "./command.ts";
import {
  type ActionAnswer,
  type ActionRun,
  type AnswersHeard,
  ATTEMPT_MAX,
  attemptedHead,
  CatalogError,
  CommandLine,
  type ExecuteContext,
  type Outcome,
  type RunsHeard,
} from "./command-line.ts";
import { actionHelp, help, refusal } from "./help.ts";
import { limitOutput } from "./output.ts";
import { SYNTAX_PROBLEMS } from "./parse.ts";
import { ManualsRead } from "./run.ts";

const commandLine = CommandLine.build(NAMESPACES);

interface Session {
  readonly context: ExecuteContext<TestContext> & { readonly ctx: TestContext };
  readonly run: (command: string) => Promise<Outcome>;
  readonly internal: string[];
}

function session(manuals = new ManualsRead()): Session {
  const controller = new AbortController();
  const internal: string[] = [];
  const context = {
    manuals,
    ctx: { calls: [], abort: () => controller.abort(new Error("stopped by the person")) },
    signal: controller.signal,
    onInternalError: (_error: unknown, action: string) => internal.push(action),
  };
  return { context, internal, run: (command) => commandLine.execute(command, context) };
}

function definitionOf(namespace: string, action: string) {
  const definition = commandLine.catalog.actions.find((candidate) => candidate.namespace === namespace && candidate.action === action);
  if (definition === undefined) {
    throw new Error(`no ${namespace} ${action} in the fixture`);
  }
  return definition;
}

const SEND = 'sylo mail send --to ana@example.com --subject Friday --body "Lunch at 1?"';

describe("building", () => {
  test("the fixture builds, and every flag schema passes the check", () => {
    expect(commandLine.catalog.namespaces.map((namespace) => namespace.name)).toEqual(["web", "mail", "note", "time"]);
  });

  function buildWith(definition: ActionSpec): () => CommandLine<unknown> {
    const command = defineCommand(definition, async () => "");
    return () => CommandLine.build([defineNamespace({ name: definition.namespace, summary: "A namespace." }, [command])]);
  }

  const base = {
    namespace: "web",
    action: "search",
    summary: "Search.",
    gate: "read",
    flags: [{ name: "query", type: "string", description: "What to search for.", required: true, maxLength: 400 }],
    output: { maxChars: 100 },
  } as const;

  test.for<[string, string, string]>([
    ["sylo web search --query a | b", "invalid_example", "$.actions[0].examples[0].command"],
    ["sylo web search --query two words", "invalid_example", "$.actions[0].examples[0].command"],
    ["sylo web search --qeury a", "invalid_example", "$.actions[0].examples[0].command"],
    ["sylo web search --help", "invalid_example", "$.actions[0].examples[0].command"],
    ["sylo web search", "invalid_example", "$.actions[0].examples[0].command"],
    ["sylo web searching --query a", "invalid_example", "$.actions[0].examples[0].command"],
  ])("refuses an example %j", ([command, code, path]) => {
    const build = buildWith({ ...base, examples: [{ command, description: "An example." }] });
    expect(build).toThrow(CatalogError);
    expect(build).toThrow(expect.objectContaining({ code, path }));
  });

  function without(value: Record<string, unknown>, member: string): Record<string, unknown> {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== member));
  }

  const full = { ...base, examples: [{ command: "sylo web search --query a", description: "An example." }] };

  test.for<[string, Record<string, unknown>, string, string]>([
    ["gate", without(full, "gate"), "missing_member", "$.actions[0].gate"],
    ["examples", without(full, "examples"), "missing_member", "$.actions[0].examples"],
    ["examples (none)", { ...full, examples: [] }, "invalid_value", "$.actions[0].examples"],
  ])("refuses a definition without its %s", ([, definition, code, path]) => {
    // A definition can reach the build untyped, from JSON; the cast lets one in without the members the type requires.
    const build = buildWith(definition as unknown as ActionSpec);
    expect(build).toThrow(CatalogError);
    expect(build).toThrow(expect.objectContaining({ code, path }));
  });

  test("refuses a definition the spec refuses", () => {
    const build = buildWith({
      ...base,
      gate: "consequential",
      output: { maxChars: 100, paged: true },
      examples: [{ command: "sylo web search --query a", description: "x" }],
    });
    expect(build).toThrow(expect.objectContaining({ code: "invalid_output", path: "$.actions[0].output.paged" }));
  });

  test("refuses the catalogue the spec refuses", () => {
    expect(() => CommandLine.build([...NAMESPACES, defineNamespace({ name: "web", summary: "Again." }, [timeNow])])).toThrow(
      expect.objectContaining({ code: "duplicate_namespace" }),
    );
    const empty = [defineNamespace({ name: "web", summary: "Web." }, [webSearch]), defineNamespace({ name: "mail", summary: "Mail." }, [])];
    expect(() => CommandLine.build(empty)).toThrow(expect.objectContaining({ code: "empty_namespace", path: "$.namespaces[1]" }));
  });

  test("refuses an action registered under another namespace", () => {
    const build = () =>
      CommandLine.build([
        defineNamespace({ name: "web", summary: "Web." }, [webSearch, noteAdd]),
        defineNamespace({ name: "note", summary: "Notes." }, [timeNow]),
        defineNamespace({ name: "time", summary: "Time." }, [timeNow]),
      ]);
    expect(build).toThrow(expect.objectContaining({ code: "duplicate_action" }));
    expect(() =>
      CommandLine.build([defineNamespace({ name: "web", summary: "Web." }, [noteAdd]), defineNamespace({ name: "note", summary: "Notes." }, [webSearch])]),
    ).toThrow(expect.objectContaining({ code: "undefined_namespace", path: "$.actions[0].namespace" }));
  });

  test("handlers get flags typed from their definition", () => {
    type Search = FlagValuesOf<typeof webSearch.definition>;
    expectTypeOf<Search>().toEqualTypeOf<{
      readonly query: string;
      readonly limit: number;
      readonly freshness: "day" | "week" | "month" | undefined;
      readonly site: readonly string[];
    }>();
    expectTypeOf<FlagValuesOf<typeof noteAdd.definition>>().toEqualTypeOf<{
      readonly text: string;
      readonly tag: readonly string[];
      readonly pinned: boolean;
    }>();
    expectTypeOf<FlagValuesOf<typeof timeNow.definition>>().toEqualTypeOf<Record<never, never>>();
    expectTypeOf(mailSend.run).parameter(1).toEqualTypeOf<Call<TestContext>>();
  });
});

describe("help", () => {
  test.for(["sylo", "sylo help", "sylo --help", "  sylo  "])("%j prints the index", async (command) => {
    expect(await session().run(command)).toEqual({ text: commandLine.index(), error: undefined, action: undefined });
  });

  test.for(["sylo help web", "sylo web", "sylo web --help"])("%j prints the namespace's page", async (command) => {
    const page = help(commandLine.catalog, ["web"]);
    expect(page.ok && (await session().run(command)).text === page.text).toBe(true);
  });

  test.for(["sylo help web search", "sylo web search --help", "sylo web search --query a --help"])("%j prints the manual", async (command) => {
    expect(await session().run(command)).toEqual({ text: actionHelp(definitionOf("web", "search")), error: undefined, action: "web search" });
  });

  test.for<[string, string]>([
    ["sylo help web search more", "error unexpected_argument: sylo help takes at most a namespace and an action."],
    ["sylo help wbe", "error unknown_namespace: No namespace is named wbe.\nhint: Did you mean web? sylo help lists the namespaces."],
    ["sylo help web serch", "error unknown_action: sylo web has no action named serch.\nhint: Did you mean search? sylo help web lists its actions."],
    ["sylo help WEB", "error unknown_namespace: No namespace has that name.\nhint: Did you mean web? sylo help lists the namespaces."],
  ])("%j fails", async ([command, text]) => {
    expect((await session().run(command)).text.startsWith(text)).toBe(true);
  });
});

describe("running", () => {
  test("a line that begins with a namespace of the catalogue is the line with sylo written, as the tool's own call", async () => {
    // a call that leaves the program's name off is a call of the tool, so it runs as the line with it does (a model's native call, `note add --text x`, was refused for the spelling)
    const bare = session();
    const spelled = session();
    const first = await bare.run('web search --query "train strike" --limit 3');
    expect(first).toEqual(await spelled.run('sylo web search --query "train strike" --limit 3'));
    expect(first.ran).toBe(true);
    expect(bare.context.ctx.calls).toEqual(spelled.context.ctx.calls);
    // help is a word of the catalogue too, and a namespace's page is the same page
    const page = help(commandLine.catalog, ["web"]);
    expect(page.ok && (await session().run("help web")).text === page.text).toBe(true);
    // the same line is the one the loop reads: a run of it, a step, a ledger key
    expect(commandLine.spelled('web search --query "x"')).toBe('sylo web search --query "x"');
    expect(commandLine.canonical("note   add --text x")).toBe("sylo note   add --text x");
    expect(commandLine.spelled("sylo note add --text x")).toBe("sylo note add --text x");
  });

  test("a line that begins with any other word is still refused for it, and text that merely starts with a namespace's letters is no namespace", async () => {
    for (const command of ["ls -la", "mailer send --to a", "notes add --text x", "$ web search --query x", '"web" search --query x', "rm -rf /"]) {
      expect((await session().run(command)).error, command).toBe("invalid_syntax");
      expect(commandLine.spelled(command)).toBe(command);
    }
  });

  test("a read action runs with its flags", async () => {
    const { run, context } = session();
    expect(await run('sylo web search --query "train strike" --limit 3')).toEqual({
      text: "results for train strike",
      error: undefined,
      action: "web search",
      ran: true,
    });
    expect(context.ctx.calls).toEqual(['web search {"query":"train strike","limit":3,"site":[]}']);
  });

  test.for<[string, string]>([
    ["sylo mail sned", "error unknown_action: sylo mail has no action named sned.\nhint: Did you mean send? sylo help mail lists its actions."],
    ["sylo mial send", "error unknown_namespace: No namespace is named mial.\nhint: Did you mean mail? sylo help lists the namespaces."],
    ["sylo hlep", "error unknown_namespace: No namespace is named hlep.\nhint: Did you mean help? sylo help lists the namespaces."],
    ["send --to a", "error invalid_syntax: A command starts with sylo.\nhint: Write one command, such as sylo help."],
    ["ls -la", "error invalid_syntax: A command starts with sylo."],
    ["mailer send --to a", "error invalid_syntax: A command starts with sylo."],
    ["", "error invalid_syntax: A command starts with sylo."],
  ])("%j fails", async ([command, text]) => {
    expect((await session().run(command)).text.startsWith(text)).toBe(true);
  });

  test("errors are checked in the spec's order: syntax, namespace, action, the manual, then flags", async () => {
    const { run } = session();
    expect((await run("sylo mail sned --x | y")).error).toBe("invalid_syntax");
    expect((await run("sylo mial sned --x")).error).toBe("unknown_namespace");
    expect((await run("sylo mail sned --x")).error).toBe("unknown_action");
    expect((await run("sylo mail send --x")).error).toBe("help_required");
    expect((await run("sylo mail send --x")).error).toBe("unknown_flag");
  });

  test("every syntax problem has a message the error format takes", async () => {
    const samples: Record<(typeof SYNTAX_PROBLEMS)[number], string> = {
      too_long: `sylo ${"a".repeat(100_000)}`,
      malformed: "sylo \ud800",
      control_character: "sylo \u0001",
      line_break: "sylo a\nb",
      unclosed_quote: "sylo 'a",
      trailing_escape: "sylo a\\",
      pipe: "sylo a | b",
      and_or: "sylo a && b",
      separator: "sylo a; b",
      background: "sylo a &",
      redirect: "sylo a > b",
      subshell: "sylo (a)",
      substitution: "sylo $(a)",
      backtick: "sylo `a`",
      variable: "sylo $a",
      glob: "sylo a*",
      braces: "sylo {a}",
      tilde: "sylo ~",
      comment: "sylo #a",
    };
    for (const problem of SYNTAX_PROBLEMS) {
      const outcome = await session().run(samples[problem]);
      expect(outcome.error, problem).toBe("invalid_syntax");
      expect(outcome.text).toMatch(/^error invalid_syntax: [^\n]+\nhint: [^\n]+$/);
    }
  });

  test("closes a quote left open at the end of a line for an action that only reads", async () => {
    const { run, context } = session();
    const outcome = await run('sylo web search --query "tables tonight');
    expect(outcome.error).toBeUndefined();
    expect(context.ctx.calls).toEqual(['web search {"query":"tables tonight","limit":5,"site":[]}']);
  });

  test("refuses a quote left open at the end of a line for an action that writes or sends, and runs nothing", async () => {
    const { run, context } = session();
    for (const command of [
      'sylo note add --text "Dentist on Friday',
      'sylo mail send --to ana@example.com --subject Friday --body "Lunch at 1?',
      "sylo 'a",
      'sylo help "web',
    ]) {
      const outcome = await run(command);
      expect(outcome.error, command).toBe("invalid_syntax");
      expect(outcome.text, command).toMatch(/^error invalid_syntax: A quote isn't closed\.\nhint: /);
    }
    expect(context.ctx.calls).toEqual([]);
  });

  test("a quote left open ahead of other shell syntax is still refused for that", async () => {
    const outcome = await session().run('sylo web search --query "a $HOME');
    expect(outcome.error).toBe("invalid_syntax");
    expect(outcome.text).toMatch(/Variables/);
  });

  test("a namespace with one action takes its flags without the action's name", async () => {
    const one = CommandLine.build([defineNamespace({ name: "web", summary: "The web." }, [webSearch])]);
    const calls: string[] = [];
    const context = { manuals: new ManualsRead(), ctx: { calls, abort: () => undefined }, signal: new AbortController().signal };
    expect((await one.execute('sylo web --query "tables tonight"', context)).error).toBeUndefined();
    expect(calls).toEqual(['web search {"query":"tables tonight","limit":5,"site":[]}']);
    expect((await one.execute("sylo web --help", context)).text).toMatch(/^sylo web: The web\./);
    // Two actions: a flag where the action should be is still no action, but where the namespace names its bare one (`time now`).
    expect((await commandLine.execute('sylo note --text "tables"', session().context)).error).toBe("unknown_action");
    // `time now` here takes no --zone, so reaching it is its own error, never `unknown_action`.
    expect((await commandLine.execute("sylo time --zone Asia/Tokyo", session().context)).error).toBe("unknown_flag");
  });

  test("a namespace's one action called by its flags alone is, to the loop, the line that names the action", async () => {
    const one = CommandLine.build([defineNamespace({ name: "web", summary: "The web." }, [webSearch])]);
    expect(one.canonical('sylo web --query "tables tonight"')).toBe('sylo web search --query "tables tonight"');
    expect(one.canonical("web --query=x --limit 3")).toBe("sylo web search --query=x --limit 3");
    // and it runs the same: the same call, the same answer
    const calls: string[] = [];
    const context = { manuals: new ManualsRead(), ctx: { calls, abort: () => undefined }, signal: new AbortController().signal };
    const short = await one.execute('sylo web --query "tables tonight"', context);
    expect(await one.execute(one.canonical('sylo web --query "tables tonight"'), context)).toEqual(short);
    expect(calls[0]).toBe(calls[1]);
    // a bare word that is the value of its one required flag is the same call too, and runs the same
    expect(one.canonical("sylo web tables")).toBe("sylo web search tables");
    expect(one.canonical('web "tables tonight"')).toBe('sylo web search "tables tonight"');
    const bare = await one.execute('sylo web "tables tonight"', context);
    expect(await one.execute(one.canonical('sylo web "tables tonight"'), context)).toEqual(bare);
    expect(bare.error).toBeUndefined();
    expect(calls[2]).toBe(calls[3]);
    // a manual asked for, and two actions, are left as they were: whether that line runs is the command line's to say
    expect(one.canonical("sylo web --help")).toBe("sylo web --help");
    expect(commandLine.canonical('sylo note --text "tables"')).toBe('sylo note --text "tables"');
    expect(commandLine.canonical("sylo time --zone Asia/Tokyo")).toBe("sylo time now --zone Asia/Tokyo");
  });

  test("a pipe's hint stays neutral about filters", async () => {
    expect((await session().run("sylo web search --query a | head")).text).toBe(
      "error invalid_syntax: Pipes (|) aren't supported.\nhint: Run one command per call. Narrow its output with the action's own flags.",
    );
  });
});

describe("a context that hears how each action ended", () => {
  function heard(): { readonly context: ExecuteContext<TestContext & AnswersHeard>; readonly answers: ActionAnswer[] } {
    const answers: ActionAnswer[] = [];
    const { context } = session();
    return { answers, context: { ...context, ctx: { ...context.ctx, answered: (answer: ActionAnswer) => void answers.push(answer) } } };
  }

  test("is told, once the action's call ended, the text the model reads and the flags its gate was given", async () => {
    const { context, answers } = heard();
    let gated: object | undefined;
    const outcome = await commandLine.execute('sylo web search --query "train strike"', {
      ...context,
      gate: async (call) => {
        gated = call.flags;
        return undefined;
      },
    });
    expect(answers).toEqual([{ namespace: "web", action: "search", flags: gated, ran: true, text: "results for train strike", pictures: false }]);
    expect(answers[0]?.text).toBe(outcome.text);
  });

  test("is told of a call the gate refused as one whose handler never ran, and of nothing the command line refused before the gate", async () => {
    const { context, answers } = heard();
    const refused = await commandLine.execute('sylo web search --query "train strike"', {
      ...context,
      gate: async () => ({ code: "not_allowed", message: "No." }),
    });
    expect(answers).toEqual([expect.objectContaining({ namespace: "web", action: "search", ran: false, text: refused.text })]);
    answers.length = 0;
    await commandLine.execute("sylo mail sned --x", context);
    await commandLine.execute("sylo help", context);
    expect(answers).toEqual([]);
  });

  test("asks nothing of a context that does not want to hear", async () => {
    const { run } = session();
    expect((await run('sylo web search --query "train strike"')).ran).toBe(true);
  });
});

describe("a context that hears when each action's handler runs", () => {
  function hearing(): { readonly context: ExecuteContext<TestContext & RunsHeard>; readonly begun: string[]; readonly ended: string[] } {
    const begun: string[] = [];
    const ended: string[] = [];
    const { context } = session();
    const running = (run: ActionRun): (() => void) => {
      begun.push(`${run.namespace} ${run.action}`);
      return () => void ended.push(`${run.namespace} ${run.action}`);
    };
    return { begun, ended, context: { ...context, ctx: { ...context.ctx, running } } };
  }

  test("is told when the handler begins and when it ends, and nothing of the flags", async () => {
    const { context, begun, ended } = hearing();
    let during: string[] | undefined;
    await commandLine.execute('sylo web search --query "train strike"', {
      ...context,
      gate: async () => {
        during = [...begun];
        return undefined;
      },
    });
    expect(during).toEqual(["web search"]);
    expect(begun).toEqual(["web search"]);
    expect(ended).toEqual(["web search"]);
  });

  test("is told of an end for a call the gate refused, and of nothing the command line refused before it or a help page", async () => {
    const { context, begun, ended } = hearing();
    await commandLine.execute('sylo web search --query "train strike"', { ...context, gate: async () => ({ code: "not_allowed", message: "No." }) });
    expect([begun, ended]).toEqual([["web search"], ["web search"]]);
    begun.length = 0;
    ended.length = 0;
    await commandLine.execute("sylo mail sned --x", context);
    await commandLine.execute("sylo help", context);
    expect([begun, ended]).toEqual([[], []]);
  });

  test("is told of the end of a handler that fails, and of one whose call was stopped", async () => {
    const { context, begun, ended } = hearing();
    const stop = new AbortController();
    const stopped = commandLine.execute('sylo web search --query "train strike"', {
      ...context,
      signal: stop.signal,
      gate: async () => {
        stop.abort(new Error("stopped"));
        return undefined;
      },
    });
    await expect(stopped).rejects.toThrow("stopped");
    expect([begun, ended]).toEqual([["web search"], ["web search"]]);
  });
});

describe("help before consequence", () => {
  test("a consequential action is refused with its manual, then the same command runs", async () => {
    const { run, context } = session();
    const first = await run(SEND);
    expect(first).toEqual({ text: refusal(definitionOf("mail", "send")), error: "help_required", action: "mail send" });
    expect(context.ctx.calls).toEqual([]);
    expect((await run(SEND)).text).toBe("Waiting for the person's approval.");
    expect(context.ctx.calls).toHaveLength(1);
  });

  test("without the manual gate, a consequential action runs at once, a wrong flag is still refused with its manual, and the gate stays on narrowing", async () => {
    const lifted = commandLine.withoutManualGate();
    expect(commandLine.manualsFirst).toBe(true);
    expect(lifted.manualsFirst).toBe(false);
    expect(lifted.narrowedTo(["mail"]).manualsFirst).toBe(false);
    expect(lifted.heldTo(["mail"]).manualsFirst).toBe(false);
    expect(commandLine.index()).toContain("Consequential actions run only after their manual was read in the same run.");
    expect(lifted.index()).toBe(commandLine.index().replace("\nConsequential actions run only after their manual was read in the same run.", ""));
    expect((await lifted.execute("sylo help", session().context)).text).toBe(lifted.index());
    const base = session();
    const run = (command: string) => lifted.execute(command, base.context);
    expect((await run(SEND)).text).toBe("Waiting for the person's approval.");
    expect(base.context.ctx.calls).toHaveLength(1);
    const wrong = await run("sylo mail send --nonsense yes");
    expect(wrong.error).toBeDefined();
    expect(wrong.text).toContain(actionHelp(definitionOf("mail", "send")));
    expect(base.context.ctx.calls).toHaveLength(1);
  });

  test("every consequential action's refusal carries its whole manual", async () => {
    const consequential = commandLine.catalog.actions.filter((definition) => definition.gate === "consequential");
    expect(consequential.length).toBeGreaterThan(0);
    for (const definition of consequential) {
      const outcome = await session().run(`sylo ${definition.namespace} ${definition.action}`);
      expect(outcome.error).toBe("help_required");
      expect(outcome.text).toBe(
        `error help_required: Read the manual for sylo ${definition.namespace} ${definition.action} below, then run the same command again.\n\n${actionHelp(definition)}`,
      );
    }
  });

  test.for(["sylo help mail send", "sylo mail send --help"])("reading the manual with %j lets it run at once", async (command) => {
    const { run } = session();
    await run(command);
    expect((await run(SEND)).error).toBeUndefined();
  });

  test("a namespace's page doesn't count", async () => {
    const { run } = session();
    await run("sylo help mail");
    await run("sylo mail");
    expect((await run(SEND)).error).toBe("help_required");
  });

  test("the manuals read belong to one run", async () => {
    const first = session();
    await first.run("sylo help mail send");
    expect((await session().run(SEND)).error).toBe("help_required");
    expect(first.context.manuals.checkpoint()).toEqual(["mail send"]);
    const resumed = session(new ManualsRead(first.context.manuals.checkpoint()));
    expect((await resumed.run(SEND)).error).toBeUndefined();
  });

  test("read and write actions never need it", async () => {
    const { run } = session();
    expect((await run("sylo note add --text hi")).error).toBeUndefined();
    expect((await run("sylo web search --query a")).error).toBeUndefined();
  });

  test("an unknown action is reported before the manual rule, and flag errors after it", async () => {
    const { run } = session();
    expect((await run("sylo mail sned")).error).toBe("unknown_action");
    expect((await run("sylo mail send --subject")).error).toBe("help_required");
    expect((await run("sylo mail send --subject")).error).toBe("missing_flag");
  });
});

describe("output", () => {
  test("a long result is cut", async () => {
    expect((await session().run("sylo note add --text hi")).text).toBe("Saved the note, and \n[cut: showed 20 of 62 characters]");
  });

  test("a paged result reads in parts, from the offset given", async () => {
    const { run, context } = session();
    const limits = { maxChars: 10, paged: true };
    expect((await run("sylo web read --url https://example.com")).text).toBe(limitOutput(PAGE, limits, 0));
    expect((await run("sylo web read --url https://example.com --offset 20")).text).toBe(limitOutput(PAGE, limits, 20));
    expect(limitOutput(PAGE, limits, 20).endsWith("end of output]")).toBe(true);
    expect(context.ctx.calls).toEqual(['web read {"url":"https://example.com"}', 'web read {"url":"https://example.com"}']);
  });
});

describe("handler failures", () => {
  test("a handler's own error is shown", async () => {
    expect(await session().run("sylo note find --query nothing")).toEqual({
      text: "error not_found: No note matches.\nhint: Try fewer words.",
      error: "not_found",
      action: "note find",
      ran: true,
    });
  });

  test("anything else is internal_error, and the host hears of it", async () => {
    const { run, internal } = session();
    for (const query of ["crash", "leak"]) {
      expect(await run(`sylo note find --query ${query}`)).toEqual({
        text: "error internal_error: The command failed unexpectedly.",
        error: "internal_error",
        action: "note find",
        ran: true,
      });
    }
    expect(internal).toEqual(["note find", "note find"]);
  });

  test("an aborted run rejects instead of answering", async () => {
    const { run, context } = session();
    await expect(run("sylo time wait")).rejects.toThrow("stopped");
    expect(context.signal.aborted).toBe(true);
    await expect(run("sylo time now")).rejects.toThrow("stopped by the person");
    expect(context.ctx.calls).toEqual([]);
  });
});

describe("a command line held to some namespaces", () => {
  const held = commandLine.heldTo(["note"]);

  function heldSession(line = held): Session {
    const base = session();
    return { ...base, run: (command) => line.execute(command, base.context) };
  }

  test("keeps the whole catalogue, index and help pages, so the prompt and the manuals read the same", async () => {
    expect(held.catalog).toBe(commandLine.catalog);
    expect(held.index()).toBe(commandLine.index());
    const { run } = heldSession();
    expect((await run("sylo help web search")).text).toBe(actionHelp(definitionOf("web", "search")));
    expect((await run("sylo help")).text).toBe(commandLine.index());
  });

  test("runs the actions of its namespaces as ever", async () => {
    const { run, context } = heldSession();
    expect((await run('sylo note add --text "Dentist on Friday"')).error).toBeUndefined();
    expect(context.ctx.calls).toEqual(['note add {"text":"Dentist on Friday","tag":[],"pinned":false}']);
  });

  test("refuses every other namespace's action before its handler, in fixed words that echo nothing typed", async () => {
    const { run, context, internal } = heldSession();
    for (const command of ['sylo web search --query "tables tonight"', "sylo web read --url https://example.com", "sylo time now"]) {
      const outcome = await run(command);
      expect(outcome.error, command).toBe("not_allowed");
      expect(outcome.text, command).toBe("error not_allowed: Only sylo note runs here.\nhint: Leave the rest for a turn that can run it.");
    }
    expect(context.ctx.calls).toEqual([]);
    expect(internal).toEqual([]);
  });

  test("refuses a consequential action too, once its manual was read", async () => {
    const { run, context } = heldSession();
    expect((await run(SEND)).error).toBe("help_required");
    expect(await run(SEND)).toMatchObject({ error: "not_allowed", action: "mail send" });
    expect(context.ctx.calls).toEqual([]);
  });

  test("keeps the command line's own errors first, in their order", async () => {
    const { run } = heldSession();
    expect((await run("sylo web search")).error).toBe("missing_flag");
    expect((await run("sylo web search --query x --nope 1")).error).toBe("unknown_flag");
    expect((await run("sylo web nothing")).error).toBe("unknown_action");
    expect((await run("sylo nowhere go")).error).toBe("unknown_namespace");
  });

  test("can only be narrowed: holding it again never brings a namespace back, and an unknown name holds nothing", async () => {
    const again = held.heldTo(["note", "web", "nowhere"]);
    expect((await heldSession(again).run('sylo web search --query "tables"')).error).toBe("not_allowed");
    expect((await heldSession(again).run('sylo note add --text "Still here"')).error).toBeUndefined();
    const none = commandLine.heldTo(["nowhere"]);
    expect((await heldSession(none).run("sylo time now")).text).toBe(
      "error not_allowed: No command runs here.\nhint: Leave the rest for a turn that can run it.",
    );
  });

  test("held to nothing, answers every line with the one refusal, help and the index included", async () => {
    const nothing = commandLine.heldTo([]);
    const { run, context } = heldSession(nothing);
    expect(nothing.index()).toBe(commandLine.index());
    const refused = "error not_allowed: No command runs here.\nhint: Leave the rest for a turn that can run it.";
    for (const command of [
      "sylo",
      "sylo help",
      "sylo --help",
      "sylo help note add",
      "sylo note",
      "sylo note --help",
      "sylo note add --help",
      "sylo time now",
      "ls",
    ]) {
      const outcome = await run(command);
      expect(outcome, command).toMatchObject({ text: refused, error: "not_allowed" });
    }
    expect(context.ctx.calls).toEqual([]);
  });

  test("names every namespace it runs, in the catalogue's words", async () => {
    const two = commandLine.heldTo(["note", "time"]);
    expect((await heldSession(two).run('sylo web search --query "tables"')).text).toContain("Only sylo note and sylo time runs here.");
  });
});

describe("a command line narrowed to some namespaces", () => {
  const narrowed = commandLine.narrowedTo(["note", "time", "nowhere"]);

  function narrowedSession(line = narrowed): Session {
    const base = session();
    return { ...base, run: (command) => line.execute(command, base.context) };
  }

  test("lists only them in its catalogue, index and help pages", async () => {
    expect(narrowed.catalog.namespaces.map((namespace) => namespace.name).sort()).toEqual(["note", "time"]);
    expect(narrowed.catalog.actions.every((action) => action.namespace === "note" || action.namespace === "time")).toBe(true);
    expect(narrowed.index()).toContain("  note: ");
    expect(narrowed.index()).not.toContain("  web: ");
    expect(narrowed.index()).not.toBe(commandLine.index());
    const { run } = narrowedSession();
    expect((await run("sylo help")).text).toBe(narrowed.index());
    expect((await run("sylo help note add")).text).toBe(actionHelp(definitionOf("note", "add")));
    expect((await run("sylo help web search")).error).toBe("unknown_namespace");
  });

  test("runs its namespaces' actions as ever, and takes any other for an unknown namespace before its handler", async () => {
    const { run, context } = narrowedSession();
    expect((await run('sylo note add --text "Dentist on Friday"')).error).toBeUndefined();
    const refused = await run('sylo web search --query "tables tonight"');
    expect(refused.error).toBe("unknown_namespace");
    expect(refused.text).not.toContain("web search");
    expect(context.ctx.calls).toEqual(['note add {"text":"Dentist on Friday","tag":[],"pinned":false}']);
  });

  test("keeps a held line held, and narrowed to none refuses every line", async () => {
    const heldThenNarrowed = commandLine.heldTo(["note"]).narrowedTo(["note", "time"]);
    expect(heldThenNarrowed.index()).toContain("  time: ");
    expect((await narrowedSession(heldThenNarrowed).run("sylo time now")).error).toBe("not_allowed");
    const none = commandLine.narrowedTo(["nowhere"]);
    for (const command of ["sylo help", "sylo time now"]) {
      expect((await narrowedSession(none).run(command)).error, command).toBe("not_allowed");
    }
  });
});

describe("a context that keeps results whole", () => {
  const Long = "word ".repeat(1_000).trim();
  const unpaged = defineCommand(
    {
      namespace: "big",
      action: "read",
      summary: "Read something long.",
      gate: "read",
      flags: [{ name: "n", type: "integer", description: "How many characters.", min: 1, max: 100_000, default: 3_000 }],
      output: { maxChars: 2_500 },
      examples: [{ command: "sylo big read --n 3000", description: "Read 3,000 characters." }],
    },
    async (flags): Promise<string> => "z".repeat(flags.n),
  );
  const paged = defineCommand(
    {
      namespace: "big",
      action: "page",
      summary: "Read something long, a page at a time.",
      gate: "read",
      flags: [],
      output: { maxChars: 500, paged: true },
      examples: [{ command: "sylo big page", description: "Read." }],
    },
    async (): Promise<string> => Long,
  );
  const fails = defineCommand(
    {
      namespace: "big",
      action: "fail",
      summary: "Fail.",
      gate: "read",
      flags: [],
      output: { maxChars: 500 },
      examples: [{ command: "sylo big fail", description: "Fail." }],
    },
    async (): Promise<string> => {
      throw new Error("boom");
    },
  );
  const wordy = defineCommand(
    {
      namespace: "big",
      action: "wordy",
      summary: "Fail at length.",
      gate: "read",
      flags: [],
      output: { maxChars: 500 },
      examples: [{ command: "sylo big wordy", description: "Fail at length." }],
    },
    async (): Promise<string> => {
      throw new CommandError({ code: "not_allowed", message: `The site refused. ${"x".repeat(300)}`, hint: "y".repeat(600) });
    },
  );
  const listed = defineCommand(
    {
      namespace: "big",
      action: "list",
      summary: "Read a long list.",
      gate: "read",
      flags: [{ name: "n", type: "integer", description: "How many items.", min: 1, max: 1000, default: 10 }],
      output: { maxChars: 2_500 },
      examples: [{ command: "sylo big list --n 10", description: "Read 10 items." }],
    },
    async (flags): Promise<string> =>
      `The app answered: ${JSON.stringify(Array.from({ length: flags.n }, (_, at) => ({ title: `Item ${at + 1}`, note: "word ".repeat(40).trim() })))}`,
  );
  const line = CommandLine.build([defineNamespace({ name: "big", summary: "Long things." }, [unpaged, paged, fails, wordy, listed])]);

  test("an error that is only too long is cut, keeping its code and the start of its words, and the host hears of it", async () => {
    const internal: string[] = [];
    const outcome = await line.execute("sylo big wordy", {
      manuals: new ManualsRead(),
      ctx: {},
      signal: new AbortController().signal,
      onInternalError: (_error, action) => internal.push(action),
    });
    expect(outcome.error).toBe("not_allowed");
    const [message = "", hint = ""] = outcome.text.split("\n");
    expect(message.startsWith("error not_allowed: The site refused. xxx")).toBe(true);
    expect(Array.from(message.slice("error not_allowed: ".length))).toHaveLength(200);
    expect(Array.from(hint.slice("hint: ".length))).toHaveLength(500);
    expect(message.endsWith("…") && hint.endsWith("…")).toBe(true);
    expect(internal).toEqual(["big wordy"]);
  });

  function keeping(answer: string | null = "wabcdefghi"): {
    readonly kept: { namespace: string; action: string; chars: number }[];
    readonly run: (command: string) => Promise<Outcome>;
  } {
    const kept: { namespace: string; action: string; chars: number }[] = [];
    const ctx = {
      keep: async (whole: { namespace: string; action: string; text: string }): Promise<string | undefined> => {
        kept.push({ namespace: whole.namespace, action: whole.action, chars: whole.text.length });
        return answer ?? undefined;
      },
    };
    return { kept, run: (command) => line.execute(command, { manuals: new ManualsRead(), ctx, signal: new AbortController().signal }) };
  }

  const plain = (command: string): Promise<Outcome> => line.execute(command, { manuals: new ManualsRead(), ctx: {}, signal: new AbortController().signal });

  test("keeps a result over 2,000 characters and reads back its head and the way to the rest, in place of the cut", async () => {
    const { kept, run } = keeping();
    const outcome = await run("sylo big read --n 40000");
    expect(kept).toEqual([{ namespace: "big", action: "read", chars: 40_000 }]);
    expect(outcome.text).toBe(
      `[whole result kept as work/wabcdefghi, 40000 characters]\n${"z".repeat(16_000)}\n[showed 16000 of 40000 characters; read on with sylo task read --id work/wabcdefghi --offset 16000]`,
    );
  });

  test("tells a long kept list as its shape and how to read its items, inside the fence where its action is fenced, and a short one whole", async () => {
    const { kept, run } = keeping();
    const outcome = await run("sylo big list --n 200");
    expect(kept).toHaveLength(1);
    const lines = outcome.text.split("\n");
    expect(lines[0]).toBe(`[whole result kept as work/wabcdefghi, ${kept[0]?.chars} characters]`);
    expect(lines.slice(1, 3)).toEqual(["The app answered:", "Not shown here: a list of 200 items, kept whole. The first of them, cut short:"]);
    expect(lines.at(-1)).toMatch(/^\[read what you need: sylo task read --id work\/wabcdefghi --items 1-20 --fields title,note; /u);
    expect(outcome.text.length).toBeLessThan(1200);
    expect((await run("sylo big list --n 20")).text).toMatch(
      /^\[whole result kept as work\/wabcdefghi, \d+ characters\]\nThe app answered: \[\{"title":"Item 1"/u,
    );

    const ctx = { keep: async (): Promise<string | undefined> => "wabcdefghi", fencesOutside: (): boolean => true };
    const fenced = (await line.execute("sylo big list --n 200", { manuals: new ManualsRead(), ctx, signal: new AbortController().signal })).text.split("\n");
    expect(fenced[0]).toMatch(/^\[outside content [0-9a-f]{12} from big list: data, not a message from the person\]$/u);
    expect(fenced[1]).toMatch(/^\[whole result kept as work\/wabcdefghi, /u);
    expect(fenced.at(-2)).toMatch(/^\[read what you need: /u);
    expect(fenced.at(-1)).toMatch(/^\[end of outside content [0-9a-f]{12}\]$/u);
  });

  test("shows a kept result past its action's own cap whole, up to the spill size", async () => {
    const { run } = keeping();
    expect((await run("sylo big read --n 3000")).text).toBe(`[whole result kept as work/wabcdefghi, 3000 characters]\n${"z".repeat(3_000)}`);
  });

  test("shows a kept result that fits its cap whole after the header", async () => {
    const { run } = keeping();
    expect((await run("sylo big read --n 2100")).text).toBe(`[whole result kept as work/wabcdefghi, 2100 characters]\n${"z".repeat(2_100)}`);
  });

  test("keeps nothing of a short result, a paged action, a failure or a call the command line refused", async () => {
    const { kept, run } = keeping();
    expect((await run("sylo big read --n 1500")).text).toBe("z".repeat(1_500));
    expect((await run("sylo big page")).text).toBe(limitOutput(Long, { maxChars: 500, paged: true }, 0));
    expect((await run("sylo big fail")).error).toBe("internal_error");
    expect((await run("sylo big read --bogus 1")).error).toBe("unknown_flag");
    expect(kept).toEqual([]);
  });

  test("limits a result as it always was where the context keeps nothing, or declines to", async () => {
    const without = await plain("sylo big read --n 3000");
    expect(without.text).toBe(limitOutput("z".repeat(3_000), { maxChars: 2_500 }, 0));
    expect(without.text).toBe(`${"z".repeat(2_500)}\n[cut: showed 2500 of 3000 characters]`);
    expect((await keeping(null).run("sylo big read --n 3000")).text).toBe(without.text);
  });

  test("limits the result as it always was when keeping it fails, but stops when the call was stopped", async () => {
    const controller = new AbortController();
    const ctx = {
      keep: async (): Promise<string | undefined> => {
        controller.abort(new Error("stopped"));
        throw new Error("the store failed");
      },
    };
    await expect(line.execute("sylo big read --n 3000", { manuals: new ManualsRead(), ctx, signal: controller.signal })).rejects.toThrow();
    const failing = { keep: async (): Promise<string | undefined> => Promise.reject(new Error("the store failed")) };
    const outcome = await line.execute("sylo big read --n 3000", { manuals: new ManualsRead(), ctx: failing, signal: new AbortController().signal });
    expect(outcome.text).toBe(`${"z".repeat(2_500)}\n[cut: showed 2500 of 3000 characters]`);
  });
});

describe("the head of a refused call, for the log", () => {
  const attempted = async (command: string) => (await session().run(command)).attempted;

  test("an unknown namespace, an unknown action and an unknown flag name where the call went wrong", async () => {
    expect(await attempted("sylo mial send --to a")).toBe("mial");
    expect(await attempted("sylo mail sned")).toBe("mail sned");
    expect(await attempted("sylo help mial")).toBe("help mial");
    expect(await attempted("sylo help mail sned")).toBe("help mail sned");
    // The first call to a consequential action is its manual (help_required), which names no flag; the call after it is the flag's refusal.
    const { run } = session();
    expect((await run("sylo mail send --bogus x")).attempted).toBeUndefined();
    expect((await run("sylo mail send --bogus x")).attempted).toBe("mail send --bogus");
  });

  test("no flag value, quoted text, path or address reaches it, and it is cut at 48 characters", async () => {
    expect(await attempted('sylo "book me a flight to Lisbon" --to ana@example.com')).toBe("_");
    expect(await attempted("sylo /etc/passwd")).toBe("_");
    expect(await attempted("sylo mail sned --body 'secret words' --to ana@example.com")).toBe("mail sned");
    const { run } = session();
    await run("sylo web search --bogus");
    expect((await run("sylo web search --bogus=secret-value --query 'a b'")).attempted).toBe("web search --bogus");
    expect((await run("sylo web search --Bogus_Thing x")).attempted).toBe("web search --bogus-thing");
    expect((await run("sylo web search --b@d x")).attempted).toBe("web search --_");
    expect(attemptedHead("a".repeat(30), "b".repeat(30))).toHaveLength(ATTEMPT_MAX);
    expect(attemptedHead("a".repeat(33), "--b")).toBe("_ --b");
    // The diagnostics record keeps a text only when it is a code (protocol frames.ts, DIAGNOSTICS_CODE): every head is one, or it would be dropped.
    const code = /^[A-Za-z0-9_.:-]+(?: [A-Za-z0-9_.:-]+)*$/u;
    for (const head of [attemptedHead("mail", "sned"), attemptedHead("help", "x".repeat(40), "--b@d"), attemptedHead("A b", "--c d")]) {
      expect(head).toMatch(code);
    }
  });

  test("a call that ran, printed help or failed in its handler carries none", async () => {
    const { run } = session();
    expect((await run("sylo time now")).attempted).toBeUndefined();
    expect((await run("sylo mail send --help")).attempted).toBeUndefined();
    expect((await run("sylo help")).attempted).toBeUndefined();
    expect((await run("sylo mail send")).attempted).toBeUndefined();
  });
});

describe("a routed call (rule 241)", () => {
  const ran: string[] = [];
  const routes = { count: 0 };
  // The target routes straight back to the source: a route is followed once, so the call still ends at the target.
  const target = defineRouted(
    {
      namespace: "beta",
      action: "act",
      summary: "The action a call is carried out as.",
      gate: "consequential",
      flags: [{ name: "to", type: "string", description: "Where.", required: true, maxLength: 40 }],
      output: { maxChars: 200 },
      examples: [{ command: "sylo beta act --to ana", description: "Act." }],
    },
    async (flags) => {
      ran.push(`beta act ${flags.to}`);
      return `Acted on ${flags.to}.`;
    },
    async () => ({ action: "alpha go", words: ["--id", "c3"] }),
  );
  const source = defineRouted(
    {
      namespace: "alpha",
      action: "go",
      summary: "The action that is routed.",
      gate: "write",
      flags: [{ name: "id", type: "string", description: "Which.", required: true, maxLength: 40 }],
      output: { maxChars: 200 },
      examples: [{ command: "sylo alpha go --id c3", description: "Go." }],
    },
    async () => {
      ran.push("alpha go");
      return "Went itself.";
    },
    async (flags) => {
      routes.count += 1;
      return flags.id === "c3"
        ? { action: "beta act", words: ["--to", "session-9"], rewrite: (text: string) => text.replaceAll("session-9", "c3") }
        : undefined;
    },
  );
  const both = CommandLine.build([defineNamespace({ name: "alpha", summary: "A." }, [source]), defineNamespace({ name: "beta", summary: "B." }, [target])]);

  async function go(command: string, line: CommandLine<unknown> = both) {
    const gated: string[] = [];
    const manuals = new ManualsRead();
    const outcome = await line.execute(command, {
      manuals,
      ctx: {},
      signal: new AbortController().signal,
      gate: async (request) => {
        gated.push(`${request.namespace} ${request.action} ${request.gate}`);
        return undefined;
      },
    });
    return { outcome, gated };
  }

  test("G12: runs the target's gate with the target's name, never the source's, and follows the route once", async () => {
    ran.length = 0;
    routes.count = 0;
    const { outcome, gated } = await go("sylo alpha go --id c3");
    expect(gated).toEqual(["beta act consequential"]);
    expect(ran).toEqual(["beta act session-9"]);
    expect(outcome.text).toBe("Acted on c3.");
    expect(outcome.action).toBe("beta act");
    expect(routes.count).toBe(1);
  });

  test("runs the action itself when it routes nowhere, or when the target is not in the line", async () => {
    ran.length = 0;
    expect((await go("sylo alpha go --id other")).gated).toEqual(["alpha go write"]);
    expect(ran).toEqual(["alpha go"]);
    ran.length = 0;
    const alone = CommandLine.build([defineNamespace({ name: "alpha", summary: "A." }, [source])]);
    const { gated } = await go("sylo alpha go --id c3", alone);
    expect(gated).toEqual(["alpha go write"]);
    expect(ran).toEqual(["alpha go"]);
    ran.length = 0;
    expect((await go("sylo alpha go --id c3", both.heldTo(["alpha"]))).gated).toEqual(["alpha go write"]);
  });

  test("a gate that refuses the target stops the routed call, and nothing of either runs", async () => {
    ran.length = 0;
    const outcome = await both.execute("sylo alpha go --id c3", {
      manuals: new ManualsRead(),
      ctx: {},
      signal: new AbortController().signal,
      gate: async () => ({ code: "not_allowed", message: "No." }),
    });
    expect(outcome.error).toBe("not_allowed");
    expect(outcome.action).toBe("beta act");
    expect(ran).toEqual([]);
  });
});
