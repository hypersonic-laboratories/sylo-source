import { defineConsequential } from "@sylo/cli/approval";
import type { CommandGate } from "@sylo/cli/autonomy";
import { syloCommandLine } from "@sylo/cli/catalog";
import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine, type Outcome } from "@sylo/cli/command-line";
import { NO_ROUTINES, type SyloContext } from "@sylo/cli/context";
import { hubAppNamespace, type InstalledHubApp } from "@sylo/cli/hub-app";
import { approvalText, routineText } from "@sylo/cli/output";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { FrameError } from "@sylo/protocol/client/codec";
import { readAppManifest } from "@sylo/protocol/client/hub-app";
import { describe, expect, it, vi } from "vitest";
import { SAME_FAILURE_NOTE } from "./same-failure.ts";
import type { CommandWatch } from "./steps.ts";
import { type CommandLedger, type CommandReport, InFlightCommands, syloAgentTool } from "./sylo-tool.ts";

interface Services {
  readonly ran: string[];
}

const timeNow = defineCommand(
  {
    namespace: "time",
    action: "now",
    summary: "The current time.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo time now", description: "The time now." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("time now");
    return "12:00";
  },
);

const bellRing = defineCommand(
  {
    namespace: "bell",
    action: "ring",
    summary: "Ring the bell.",
    gate: "consequential",
    output: { maxChars: 100 },
    examples: [{ command: "sylo bell ring", description: "Ring it." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("bell ring");
    return "Rang.";
  },
);

const bellStop = defineCommand(
  {
    namespace: "bell",
    action: "stop",
    summary: "Stop the bell.",
    gate: "consequential",
    stops: true,
    output: { maxChars: 100 },
    examples: [{ command: "sylo bell stop", description: "Stop it." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("bell stop");
    return "Stopped.";
  },
);

const appSearch = defineCommand(
  {
    namespace: "app",
    action: "search",
    summary: "Find what an app can do.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo app search", description: "Look." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("app search");
    return "notion.search";
  },
);

/** How a page is written, as `sylo doc show` prints it from the build: the same for everyone, and nothing of the person's. */
const docShow = defineCommand(
  {
    namespace: "doc",
    action: "show",
    summary: "Show how to write a page.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo doc show", description: "How to write a page." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("doc show");
    return "A page: a head, then sections.";
  },
);

const appRun = defineCommand(
  {
    namespace: "app",
    action: "run",
    summary: "Run a read of an app.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo app run", description: "Run." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("app run");
    return "found";
  },
);

const webSearch = defineCommand(
  {
    namespace: "web",
    action: "search",
    summary: "Search the web.",
    gate: "read",
    flags: [{ name: "query", type: "string", description: "What to search for.", required: true, maxLength: 400 }],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo web search --query "hours"', description: "Search." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("web search");
    return "Found.";
  },
);

// A write that holds its first call with an error and starts on the second, as `task start --browser` does for an app that isn't connected.
const taskStart = defineCommand(
  {
    namespace: "task",
    action: "start",
    summary: "Start a task.",
    gate: "write",
    output: { maxChars: 100 },
    examples: [{ command: "sylo task start", description: "Start." }],
  },
  async (_flags, call: Call<Services>) => {
    if (!call.ctx.ran.includes("held")) {
      call.ctx.ran.push("held");
      throw new CommandError({ code: "not_connected", message: "Not started: an app they named isn't connected." });
    }
    call.ctx.ran.push("task start");
    return "Started.";
  },
);

const commandLine = CommandLine.build([
  defineNamespace<Services>({ name: "app", summary: "Their apps." }, [appSearch, appRun]),
  defineNamespace<Services>({ name: "doc", summary: "Documents." }, [docShow]),
  defineNamespace<Services>({ name: "time", summary: "The clock." }, [timeNow]),
  defineNamespace<Services>({ name: "web", summary: "The web." }, [webSearch]),
  defineNamespace<Services>({ name: "bell", summary: "The bell." }, [bellRing, bellStop]),
  defineNamespace<Services>({ name: "task", summary: "Their tasks." }, [taskStart]),
]);

// Namespaces that carry what is typed on the Mac, the Vault's answers, keys and ids: their steps keep neither call nor result (client protocol, rule 849).
const SECRET_NAMESPACES: readonly [string, string][] = [
  ["mac", "type"],
  ["vault", "login-add"],
  ["remote", "read"],
  ["details", "list"],
  ["browser", "type"],
];
const secretNamespaces = SECRET_NAMESPACES.map(([namespace, action]) =>
  defineNamespace<Services>({ name: namespace, summary: `The ${namespace}.` }, [
    defineCommand(
      {
        namespace,
        action,
        summary: `Does ${action}.`,
        gate: "read",
        output: { maxChars: 100 },
        examples: [{ command: `sylo ${namespace} ${action}`, description: "Does it." }],
      },
      async () => "answer",
    ),
  ]),
);
const withSecrets = CommandLine.build([
  defineNamespace<Services>({ name: "web", summary: "The web." }, [webSearch]),
  defineNamespace<Services>({ name: "bell", summary: "The bell." }, [bellRing, bellStop]),
  ...secretNamespaces,
]);

function run(watch: CommandWatch) {
  const ran: string[] = [];
  const internal: { error: unknown; action: string }[] = [];
  const onInternalError = (error: unknown, action: string) => internal.push({ error, action });
  const tool = syloAgentTool({ commandLine, ctx: { ran }, onInternalError }, new ManualsRead(), { watch });
  const result = tool.execute("call-1", { command: "sylo time now" }, new AbortController().signal);
  return { result, ran, internal };
}

describe("which steps keep a call and result", () => {
  async function keeps(command: string): Promise<boolean | undefined> {
    let heard: boolean | undefined;
    const tool = syloAgentTool({ commandLine: withSecrets, ctx: { ran: [] } }, new ManualsRead(), {
      watch: (_command, _generic, _app, keepsCall) => {
        heard = keepsCall;
        return undefined;
      },
    });
    await tool.execute("call-1", { command }, new AbortController().signal);
    return heard;
  }

  it("keeps them for a plain action", async () => {
    expect(await keeps("sylo web search")).toBe(true);
  });

  it.each(SECRET_NAMESPACES)("keeps neither for %s %s, however the line is spelled", async (namespace, action) => {
    for (const spelled of [
      `sylo ${namespace} ${action}`,
      `  sylo ${namespace} ${action}`,
      `\n\nsylo ${namespace} ${action} --x 1`,
      `sylo "${namespace}" ${action}`,
      `sylo '${namespace}' "${action}"`,
      `sylo\t${namespace}   ${action}`,
    ]) {
      expect(await keeps(spelled), JSON.stringify(spelled)).toBe(false);
    }
  });
});

describe("the words a step is given for a command with no words of its own", () => {
  const notes = CommandLine.build([
    defineNamespace<Services>({ name: "note", summary: "Their notes." }, [
      defineCommand(
        {
          namespace: "note",
          action: "list",
          summary: "List the person's notes, newest first.",
          gate: "read",
          output: { maxChars: 100 },
          examples: [{ command: "sylo note list", description: "Lists them." }],
        },
        async () => "answer",
      ),
    ]),
  ]);
  async function labelWith(extra: { readonly stepVoice?: "you" }): Promise<string | undefined> {
    let label: string | undefined;
    const tool = syloAgentTool({ commandLine: notes, ctx: { ran: [] }, ...extra }, new ManualsRead(), {
      watch: (_command, generic) => {
        label = generic?.label;
        return undefined;
      },
    });
    await tool.execute("call-1", { command: "sylo note list" }, new AbortController().signal);
    return label;
  }

  it("speak to the person when the tool says so, and about them as the catalogue does when it does not", async () => {
    expect(await labelWith({ stepVoice: "you" })).toBe("List your notes");
    expect(await labelWith({})).toBe("List the person's notes");
  });
});

describe("the sylo tool", () => {
  it("tells the watcher a command started and how it went", async () => {
    const heard: (string | boolean)[] = [];
    const { result } = run((command) => {
      heard.push(command);
      return (ok) => heard.push(ok);
    });
    expect((await result).content).toEqual([{ type: "text", text: "12:00" }]);
    expect(heard).toEqual(["sylo time now", true]);
  });

  it("hands the model the pictures a command showed beside its words, and keeps none of them in the command's record", async () => {
    const seeing = defineCommand(
      {
        namespace: "page",
        action: "look",
        summary: "A picture of the page.",
        gate: "read",
        output: { maxChars: 100 },
        examples: [{ command: "sylo page look", description: "Look." }],
      },
      async (_flags, call: Call<Services>) => {
        call.pictures?.push({ mimeType: "image/jpeg", data: "AAAA" });
        return "A picture.";
      },
    );
    const line = CommandLine.build([defineNamespace({ name: "page", summary: "Pages." }, [seeing])]);
    const finished: unknown[] = [];
    const ledger: CommandLedger = {
      key: (id) => id,
      recorded: () => undefined,
      started: async () => undefined,
      finished: async (_key, outcome) => void finished.push(outcome),
    };
    const tool = syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead(), { ledger });
    const result = await tool.execute("call-1", { command: "sylo page look" }, new AbortController().signal);
    expect(result.content).toEqual([
      { type: "text", text: "A picture." },
      { type: "image", data: "AAAA", mimeType: "image/jpeg" },
    ]);
    expect(JSON.stringify(finished)).not.toContain("AAAA");
  });

  it("shows a search that holds a price, `$` and a digit, to the person like any other", async () => {
    const heard: (string | boolean)[] = [];
    const ran: string[] = [];
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead(), {
      watch: (command) => {
        heard.push(command);
        return (ok) => heard.push(ok);
      },
    });
    const priced = 'sylo web search --query "e-bikes under $2000"';
    expect((await tool.execute("call-1", { command: priced }, new AbortController().signal)).content).toEqual([{ type: "text", text: "Found." }]);
    expect(ran).toEqual(["web search"]);
    expect(heard).toEqual([priced, true]);
  });

  it("reads a call that leaves `sylo` off as the call with it: it runs, and the person's step shows the line the tool ran", async () => {
    const heard: (string | boolean)[] = [];
    const ran: string[] = [];
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead(), {
      watch: (command) => {
        heard.push(command);
        return (ok) => heard.push(ok);
      },
    });
    const result = await tool.execute("call-1", { command: 'web search --query "e-bikes under $2000"' }, new AbortController().signal);
    expect(result.content).toEqual([{ type: "text", text: "Found." }]);
    expect(result.isError).toBe(false);
    expect(ran).toEqual(["web search"]);
    expect(heard).toEqual(['sylo web search --query "e-bikes under $2000"', true]);
    // a line that begins with no namespace is refused for it, and nothing ran
    const refused = await tool.execute("call-2", { command: "pwned search --query x" }, new AbortController().signal);
    expect(refused.isError).toBe(true);
    expect(ran).toEqual(["web search"]);
  });

  it("still runs the command when showing it to the person fails, and reports the failure", async () => {
    const refused = new FrameError("invalid_frame");
    const { result, ran, internal } = run(() => {
      throw refused;
    });
    const outcome = await result;
    expect(outcome.content).toEqual([{ type: "text", text: "12:00" }]);
    expect(outcome.isError).toBe(false);
    expect(ran).toEqual(["time now"]);
    expect(internal).toEqual([{ error: refused, action: "step" }]);
  });

  it("counts an app lookup as reading a manual, so it takes no step of a run's budget, and an app run as work", async () => {
    const ran: string[] = [];
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead());
    const signal = new AbortController().signal;
    expect((await tool.execute("call-1", { command: "sylo app search" }, signal)).details).toMatchObject({ action: "app search", manual: true, acted: false });
    expect((await tool.execute("call-2", { command: "sylo app run" }, signal)).details).toMatchObject({ action: "app run", manual: false });
    expect(ran).toEqual(["app search", "app run"]);
  });

  it("counts how a page is written (`doc show`) as reading a manual, so a turn asked for a page keeps its steps for writing it", async () => {
    const ran: string[] = [];
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead());
    const result = await tool.execute("call-1", { command: "sylo doc show" }, new AbortController().signal);
    expect(result.details).toMatchObject({ action: "doc show", manual: true, acted: false });
    expect(ran).toEqual(["doc show"]);
  });

  it("shows the person a step for an action spelled by its synonym, as for the action itself", async () => {
    const ran: string[] = [];
    const heard: string[] = [];
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead(), {
      watch: (command) => {
        heard.push(command);
        return undefined;
      },
    });
    await tool.execute("call-1", { command: "sylo app call" }, new AbortController().signal);
    expect(ran).toEqual(["app run"]);
    expect(heard).toEqual(["sylo app call"]);
  });

  it("says a call may have taken effect when its handler ran an acting action, whatever its error, or a restart cut it off", async () => {
    const cut = defineCommand(
      {
        namespace: "cal",
        action: "add",
        summary: "Add an event.",
        gate: "write",
        output: { maxChars: 100 },
        examples: [{ command: "sylo cal add", description: "Add one." }],
      },
      async () => {
        throw new CommandError({ code: "cut_off", message: "The request was cut off, so the event may or may not have been saved." });
      },
    );
    const broke = defineCommand(
      {
        namespace: "cal",
        action: "move",
        summary: "Move an event.",
        gate: "write",
        output: { maxChars: 100 },
        examples: [{ command: "sylo cal move", description: "Move one." }],
      },
      async () => {
        throw new Error("boom");
      },
    );
    const look = defineCommand(
      {
        namespace: "cal",
        action: "look",
        summary: "Look.",
        gate: "read",
        output: { maxChars: 100 },
        examples: [{ command: "sylo cal look", description: "Look." }],
      },
      async () => {
        throw new CommandError({ code: "not_found", message: "Nothing there." });
      },
    );
    const line = CommandLine.build([defineNamespace<Services>({ name: "cal", summary: "Calendar." }, [cut, broke, look])]);
    const kept = new Map<string, Outcome | "interrupted" | "unconfirmed">();
    const ledger: CommandLedger = {
      key: (toolCallId) => toolCallId,
      recorded: (key) => kept.get(key),
      started: async (key) => void kept.set(key, "interrupted"),
      finished: async (key, outcome) => void kept.set(key, outcome),
    };
    const tool = syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead());
    const signal = new AbortController().signal;
    const touched = async (command: string): Promise<unknown> => Reflect.get((await tool.execute(command, { command }, signal)).details as object, "touched");
    expect(await touched("sylo cal add")).toBe(true);
    expect(await touched("sylo cal move")).toBe(true);
    expect(await touched("sylo cal look")).toBe(false);
    expect(await touched("sylo cal nothing")).toBe(false);
    // A restart cut the call off after it started: the ledger says so, with no action named.
    kept.set("call-9", "interrupted");
    const replayed = await syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead(), { ledger }).execute(
      "call-9",
      { command: "sylo cal add" },
      signal,
    );
    expect(replayed.details).toMatchObject({ action: undefined, error: "interrupted", acted: false, touched: true });
    // The handler ran and the ledger's own save after it threw: the call is touched, not a bare throw pi would give `{}`.
    const failing: CommandLedger = { ...ledger, finished: async () => Promise.reject(new Error("storage hiccup")) };
    const saved = await syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead(), { ledger: failing }).execute(
      "call-10",
      { command: "sylo cal add" },
      signal,
    );
    expect(saved.details).toMatchObject({ touched: true, acted: false });
    expect(saved.isError).toBe(true);
    // An abort still throws: the ledger replays that call as interrupted.
    const stop = new AbortController();
    stop.abort();
    await expect(
      syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead(), { ledger: failing }).execute(
        "call-11",
        { command: "sylo cal add" },
        stop.signal,
      ),
    ).rejects.toThrow();
  });

  it("counts a write that held with an error as no action, and the same write once it starts as one", async () => {
    const ran: string[] = [];
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead());
    const signal = new AbortController().signal;
    const held = await tool.execute("call-1", { command: "sylo task start" }, signal);
    expect(held.details).toMatchObject({ action: "task start", error: "not_connected", acted: false });
    const started = await tool.execute("call-2", { command: "sylo task start" }, signal);
    expect(started.details).toMatchObject({ action: "task start", acted: true });
  });

  it("shows the person no step while a consequential action only hands over its manual, and one once it runs", async () => {
    const ran: string[] = [];
    const heard: (string | boolean)[] = [];
    const watch: CommandWatch = (command) => {
      heard.push(command);
      return (ok) => heard.push(ok);
    };
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead(), { watch });
    const signal = new AbortController().signal;
    const refused = await tool.execute("call-1", { command: "sylo bell ring" }, signal);
    expect(refused.details).toEqual({ action: "bell ring", error: "help_required", manual: true, acted: false, touched: false, card: false });
    expect(heard).toEqual([]);
    const rang = await tool.execute("call-2", { command: "sylo bell ring" }, signal);
    expect(rang.content).toEqual([{ type: "text", text: "Rang." }]);
    expect(rang.details).toEqual({ action: "bell ring", error: undefined, manual: false, acted: true, touched: true, card: false });
    expect(heard).toEqual(["sylo bell ring", true]);
    expect(ran).toEqual(["bell ring"]);
    // Its manual asked for by name is no step either, in a run that hasn't read it; like the index, it only reads a manual; so does a refusal that carries a page.
    const fresh = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead(), { watch });
    expect((await fresh.execute("call-3", { command: "sylo bell ring --help" }, signal)).details).toMatchObject({ manual: true });
    expect((await fresh.execute("call-4", { command: "sylo help" }, signal)).details).toMatchObject({ manual: true });
    expect((await fresh.execute("call-5", { command: "sylo bell rung" }, signal)).details).toMatchObject({ error: "unknown_action", manual: true });
    expect(heard).toEqual(["sylo bell ring", true]);
  });

  it("shows the person no step for a command that names no action the command line offers, or that only prints a manual", async () => {
    const heard: (string | boolean)[] = [];
    const watch: CommandWatch = (command) => {
      heard.push(command);
      return (ok) => heard.push(ok);
    };
    const tool = syloAgentTool({ commandLine, ctx: { ran: [] } }, new ManualsRead(), { watch });
    const signal = new AbortController().signal;
    const unknown = ["sylo mac notes-search --query milk", "sylo time later", "sylo", "sylo time", "ls -la", 'sylo time now "unclosed'];
    for (const command of unknown) {
      expect((await tool.execute("call-1", { command }, signal)).content, command).not.toEqual([{ type: "text", text: "12:00" }]);
    }
    await tool.execute("call-2", { command: "sylo time now --help" }, signal);
    await tool.execute("call-3", { command: "sylo help time now" }, signal);
    expect(heard).toEqual([]);
  });

  it("shows no step again for a manual a restart has the run hand over a second time", async () => {
    const heard: (string | boolean)[] = [];
    const watch: CommandWatch = (command) => {
      heard.push(command);
      return (ok) => heard.push(ok);
    };
    const kept = new Map<string, Outcome | "interrupted">();
    const ledger: CommandLedger = {
      key: (toolCallId) => toolCallId,
      recorded: (key) => kept.get(key),
      started: async (key) => void kept.set(key, "interrupted"),
      finished: async (key, outcome) => void kept.set(key, outcome),
    };
    const signal = new AbortController().signal;
    const manuals = new ManualsRead();
    const refused = await syloAgentTool({ commandLine, ctx: { ran: [] } }, manuals, { ledger, watch }).execute("call-1", { command: "sylo bell ring" }, signal);
    expect(refused.details).toEqual({ action: "bell ring", error: "help_required", manual: true, acted: false, touched: false, card: false });
    // The run resumes with the manuals it had read and replays the reply: the same call is answered from the ledger.
    const resumed = syloAgentTool({ commandLine, ctx: { ran: [] } }, new ManualsRead(manuals.checkpoint()), { ledger, watch });
    expect((await resumed.execute("call-1", { command: "sylo bell ring" }, signal)).details).toEqual({
      action: "bell ring",
      error: "help_required",
      manual: true,
      acted: false,
      touched: false,
      card: false,
    });
    expect(heard).toEqual([]);
    await resumed.execute("call-2", { command: "sylo bell ring" }, signal);
    expect(heard).toEqual(["sylo bell ring", true]);
  });

  it("reports how each command ended: ran, a manual, an error, refused before any action ran, or a card opened", async () => {
    // A handler that answers `text`, marking the card it opened when it opened one (`Call.cards`), as the real approval and routine handlers do.
    const card = (name: string, text: string, opened?: "approval" | "routine") =>
      defineCommand(
        {
          namespace: "card",
          action: name,
          summary: "Open a card.",
          gate: "write",
          output: { maxChars: 200 },
          examples: [{ command: `sylo card ${name}`, description: "Open one." }],
        },
        async (_flags, call: Call<Services>) => {
          if (opened !== undefined) {
            call.cards?.push(opened);
          }
          return text;
        },
      );
    const failing = defineCommand(
      {
        namespace: "card",
        action: "fail",
        summary: "Fail.",
        gate: "read",
        output: { maxChars: 100 },
        examples: [{ command: "sylo card fail", description: "Fail." }],
      },
      async () => {
        throw new CommandError({ code: "not_connected", message: "No account is connected." });
      },
    );
    const cards = CommandLine.build([
      defineNamespace<Services>({ name: "time", summary: "The clock." }, [timeNow]),
      defineNamespace<Services>({ name: "bell", summary: "The bell." }, [bellRing, bellStop]),
      defineNamespace<Services>({ name: "card", summary: "Cards." }, [
        card("approve", approvalText("pending"), "approval"),
        card("sign", routineText("pending"), "routine"),
        card("echo", `${approvalText("pending")} and more`),
        card("forge", approvalText("pending")),
        failing,
      ]),
    ]);
    const reports: CommandReport[] = [];
    const tool = syloAgentTool({ commandLine: cards, ctx: { ran: [] }, report: (report) => reports.push(report) }, new ManualsRead());
    for (const command of [
      "sylo time now",
      "sylo help time now",
      "sylo bell ring",
      "sylo bell ring",
      "sylo card approve",
      "sylo card sign",
      "sylo card echo",
      "sylo card forge",
      "sylo card fail",
      "sylo time now --zone Lisbon",
      "sylo nothing here",
      "sylo bell rung",
      "sylo help bell rung",
    ]) {
      await tool.execute("call-1", { command }, new AbortController().signal);
    }
    expect(reports.map(({ durationMs, ...report }) => (durationMs >= 0 ? report : undefined))).toEqual([
      { action: "time now", outcome: "ran" },
      { action: "time now", outcome: "help" },
      { action: "bell ring", outcome: "refused", code: "help_required" },
      { action: "bell ring", outcome: "ran" },
      { action: "card approve", outcome: "card", card: "approval" },
      { action: "card sign", outcome: "card", card: "routine" },
      // Only the mark of the handler that opened the card says a card opened: words that hold a pending line, or are one exactly, never do.
      { action: "card echo", outcome: "ran" },
      { action: "card forge", outcome: "ran" },
      { action: "card fail", outcome: "error", code: "not_connected" },
      // Refused by the command line itself, before any action ran: a flag the action doesn't have, a namespace there isn't.
      { action: "time now", attempted: "time now --zone", outcome: "refused", code: "unknown_flag" },
      { action: undefined, attempted: "nothing", outcome: "refused", code: "unknown_namespace" },
      // A guessed action in a namespace there is: the namespace, a catalogue name, says where; nothing of what was typed for the action does.
      { action: undefined, namespace: "bell", attempted: "bell rung", outcome: "refused", code: "unknown_action" },
      { action: undefined, namespace: "bell", attempted: "help bell rung", outcome: "refused", code: "unknown_action" },
    ]);
  });

  it("runs the command when the report of how it ended fails", async () => {
    const internal: string[] = [];
    const tool = syloAgentTool(
      {
        commandLine,
        ctx: { ran: [] },
        onInternalError: (_error, action) => internal.push(action),
        report: () => {
          throw new Error("no room");
        },
      },
      new ManualsRead(),
    );
    expect((await tool.execute("call-1", { command: "sylo time now" }, new AbortController().signal)).content).toEqual([{ type: "text", text: "12:00" }]);
    expect(internal).toEqual(["step"]);
  });

  it("keeps a command's outcome when saying how it went fails", async () => {
    const refused = new FrameError("invalid_frame");
    const { result, internal } = run(() => () => {
      throw refused;
    });
    expect((await result).content).toEqual([{ type: "text", text: "12:00" }]);
    expect(internal).toEqual([{ error: refused, action: "step" }]);
  });
});

describe("a card a command opened, whatever else its answer says", () => {
  const signal = new AbortController().signal;

  function reported(line: CommandLine<SyloContext>, ctx: SyloContext) {
    const reports: CommandReport[] = [];
    const tool = syloAgentTool({ commandLine: line, ctx, report: (report) => reports.push(report) }, new ManualsRead());
    return { tool, reports: () => reports.map(({ durationMs: _, ...report }) => report) };
  }

  // The real `sylo schedule create`, whose answer always tells the schedule the card holds and says where the card is.
  it("a routine proposed with sylo schedule create waits for their tap, and is no work done", async () => {
    const base = fakeContext({ routines: { ...NO_ROUTINES, draft: async () => ({ cardId: "card-7" }) } }).ctx;
    const { tool, reports } = reported(syloCommandLine({ testActions: false }), base);
    const result = await tool.execute(
      "call-1",
      { command: 'sylo schedule create --title "Morning brief" --instructions "Brief them on the day." --at 08:00 --tz Europe/Lisbon' },
      signal,
    );
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/^pending signature: .*The card's schedule reads: /u) });
    expect(result.details).toMatchObject({ action: "schedule create", error: undefined, card: true });
    expect(reports()).toEqual([{ action: "schedule create", outcome: "card", card: "routine" }]);
  });

  // A routine joined to the card already waiting for it (`--same-as`, or a change the desk found waiting): the work that joined is told the card's outcome as
  // the work that opened it is (rule 47), so it waits for their tap too.
  it("a routine joined to the card already waiting for it waits for their tap, and is no work done", async () => {
    const brief = {
      id: "morningBriefOnWeekdays",
      title: "Morning brief",
      instructions: "Brief them on the day.",
      schedule: { tz: "Europe/Lisbon", at: [480] },
      scopes: ["core"],
      state: "active",
      exp: Date.UTC(2027, 9, 1),
    } as const;
    const routines = {
      ...NO_ROUTINES,
      draft: async () => ({ cardId: "card-7", joined: true as const, title: "Morning brief" }),
      change: async () => ({ cardId: "card-8", joined: true as const, title: "Morning brief" }),
      list: async () => [brief],
    };
    const base = fakeContext({ routines }).ctx;
    const { tool, reports } = reported(syloCommandLine({ testActions: false }), base);
    const joined = await tool.execute(
      "call-1",
      { command: 'sylo schedule create --title "Morning brief" --instructions "Brief them on the day." --at 08:00 --tz Europe/Lisbon --same-as card-7' },
      signal,
    );
    expect(joined.content[0]).toMatchObject({ text: expect.stringMatching(/^pending signature: This routine is already /u) });
    expect(joined.details).toMatchObject({ action: "schedule create", error: undefined, card: true });
    const changed = await tool.execute("call-2", { command: "sylo schedule update --id morningBriefOnWeekdays --at 07:30" }, signal);
    expect(changed.content[0]).toMatchObject({ text: expect.stringMatching(/^pending signature: This routine is already /u) });
    expect(changed.details).toMatchObject({ action: "schedule update", error: undefined, card: true });
    expect(reports()).toEqual([
      { action: "schedule create", outcome: "card", card: "routine" },
      { action: "schedule update", outcome: "card", card: "routine" },
    ]);
  });

  // A send whose card opened with a line before the pending one: not sent since the person didn't ask for it, or with an address left off the card.
  it.for([
    ["not sent yet", { cardId: "card-3", notSent: true }],
    ["an address left off", { cardId: "card-4", leftOff: ["bo@example.com"] }],
  ] as const)("an approval card with %s before its pending line waits for their tap, and is no work done", async ([, pending]) => {
    const postSend = defineConsequential(
      {
        namespace: "post",
        action: "send",
        summary: "Send a post.",
        gate: "consequential",
        output: { maxChars: 600 },
        examples: [{ command: "sylo post send", description: "Send it." }],
      },
      {
        propose: async () => ({ kind: "send", members: { to: ["ana@example.com"], text: "Lunch?" }, connection: "c1" }),
        carryOut: async () => "Sent.",
      },
    );
    const line = CommandLine.build([defineNamespace<SyloContext>({ name: "post", summary: "Posts." }, [postSend])]).withoutManualGate();
    const ctx: SyloContext = { ...fakeContext().ctx, approvals: { propose: async () => pending } };
    const { tool, reports } = reported(line, ctx);
    const result = await tool.execute("call-1", { command: "sylo post send" }, signal);
    expect(result.content[0]).toMatchObject({ text: expect.stringMatching(/\npending approval: Waiting for the person/u) });
    expect(result.details).toMatchObject({ action: "post send", error: undefined, card: true });
    expect(reports()).toEqual([{ action: "post send", outcome: "card", card: "approval" }]);
  });
});

describe("a namespace's one action called by its flags alone, without the action's name", () => {
  const signal = new AbortController().signal;
  // A namespace with one action, as `sylo image` has `make` alone: `sylo image --prompt "a cat"` runs it.
  const imageMake = defineCommand(
    {
      namespace: "image",
      action: "make",
      summary: "Make a picture from words.",
      gate: "write",
      flags: [{ name: "prompt", type: "string", description: "What to draw.", required: true, maxLength: 400 }],
      output: { maxChars: 100 },
      examples: [{ command: 'sylo image make --prompt "a cat"', description: "Draw it." }],
    },
    async (_flags, call: Call<Services>) => {
      call.ctx.ran.push("image make");
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return "Made a picture.";
    },
  );
  // A namespace with one action that goes out, as `sylo test` has `send` alone on staging.
  const chimeRing = defineCommand(
    {
      namespace: "chime",
      action: "ring",
      summary: "Ring the chime for someone.",
      gate: "consequential",
      flags: [{ name: "to", type: "string", description: "Who hears it.", required: true, maxLength: 100 }],
      output: { maxChars: 100 },
      examples: [{ command: "sylo chime ring --to ana@example.com", description: "Ring it." }],
    },
    async (_flags, call: Call<Services>) => {
      call.ctx.ran.push("chime ring");
      return "Rang.";
    },
  );
  const line = CommandLine.build([
    defineNamespace<Services>({ name: "image", summary: "Pictures." }, [imageMake]),
    defineNamespace<Services>({ name: "chime", summary: "The chime." }, [chimeRing]),
  ]);

  it("is the same line as the one that names it, to every reader of the call", () => {
    expect(line.canonical('sylo image --prompt "a cat"')).toBe('sylo image make --prompt "a cat"');
    expect(line.canonical("image --prompt=cat")).toBe("sylo image make --prompt=cat");
    // a bare word that fills its one required flag is the same call too
    expect(line.canonical('sylo image "a cat"')).toBe('sylo image make "a cat"');
    expect(line.canonical("sylo image cat")).toBe("sylo image make cat");
  });

  // A consequential action takes no bare word for a flag (its approval names the values): read as the line that names it, it is refused just the same.
  it("is refused a bare word for a consequential action's flag, as the line that names it is, and runs nothing", async () => {
    const ran: string[] = [];
    const tool = syloAgentTool({ commandLine: line.withoutManualGate(), ctx: { ran } }, new ManualsRead());
    const short = await tool.execute("call-1", { command: "sylo chime ana@example.com" }, signal);
    const named = await tool.execute("call-2", { command: "sylo chime ring ana@example.com" }, signal);
    expect(short.isError).toBe(true);
    expect(short.details).toMatchObject({ action: "chime ring", error: (named.details as { error?: string }).error });
    expect(ran).toEqual([]);
  });

  it.for(['sylo image --prompt "a cat"', 'sylo image "a cat"'])("shows the person the step it is, as the line that names it does: %s", async (command) => {
    const heard: string[] = [];
    const ran: string[] = [];
    vi.useFakeTimers();
    try {
      const tool = syloAgentTool({ commandLine: line, ctx: { ran } }, new ManualsRead(), {
        watch: (watched) => {
          heard.push(watched);
          return undefined;
        },
      });
      const result = tool.execute("call-1", { command }, signal);
      await vi.advanceTimersByTimeAsync(5_000);
      expect((await result).details).toMatchObject({ action: "image make", error: undefined });
    } finally {
      vi.useRealTimers();
    }
    expect(ran).toEqual(["image make"]);
    expect(heard).toEqual([command]);
  });

  it.for(['sylo image --prompt "a cat"', 'sylo image "a cat"'])(
    "holds the run for the picture as long as the line that names it would: %s",
    async (command) => {
      vi.useFakeTimers();
      try {
        const tool = syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead(), {
          hold: {
            holdMs: 1_000,
            makeHoldMs: 10_000,
            steerAfterMs: 1_000,
            inflight: new InFlightCommands(),
            steered: () => () => undefined,
            late: () => undefined,
          },
        });
        const result = tool.execute("call-1", { command }, signal);
        await vi.advanceTimersByTimeAsync(5_000);
        expect((await result).content).toEqual([{ type: "text", text: "Made a picture." }]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("is barred as a repeat of an act the turn went on without, as the line that names it is", async () => {
    const ran: string[] = [];
    const acts = { refuses: async () => true, checkpoint: () => ({ barred: [] }) } as never;
    const tool = syloAgentTool({ commandLine: line, ctx: { ran } }, new ManualsRead(), { acts });
    const made = await tool.execute("call-1", { command: "sylo chime --to ana@example.com" }, signal);
    expect(made.details).toMatchObject({ error: "already_made" });
    expect(ran).toEqual([]);
  });
});

describe("the autonomy gate (commands spec, rules 72 and 73)", () => {
  it("hands every call's action to the run's gate before its handler, which runs nothing it refuses", async () => {
    const ran: string[] = [];
    const asked: string[] = [];
    const gate = async (call: { readonly namespace: string; readonly action: string }) => {
      asked.push(`${call.namespace} ${call.action}`);
      return { code: "declined", message: "The person said no." };
    };
    const tool = syloAgentTool({ commandLine, ctx: { ran }, gate }, new ManualsRead());
    const result = await tool.execute("call-1", { command: "sylo time now" }, new AbortController().signal);
    expect(asked).toEqual(["time now"]);
    expect(ran).toEqual([]);
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "error declined: The person said no." }]);
  });

  it("tells a call a restart cut off while it waited on the person's yes that it did nothing, and one cut off past the yes that it may have run", async () => {
    // A write, as a gate asks first only for one (a read keeps no start in the ledger at all).
    const noteAdd = defineCommand(
      {
        namespace: "note",
        action: "add",
        summary: "Keep a note.",
        gate: "write",
        output: { maxChars: 100 },
        examples: [{ command: "sylo note add", description: "Keep one." }],
      },
      async (_flags, call: Call<Services>) => {
        call.ctx.ran.push("note add");
        return "Kept.";
      },
    );
    const writes = CommandLine.build([defineNamespace<Services>({ name: "note", summary: "Notes." }, [noteAdd])]);
    const steps: string[] = [];
    const kept = new Map<string, Outcome | "interrupted" | "unconfirmed">();
    const ledger: CommandLedger = {
      key: (toolCallId) => toolCallId,
      recorded: (key) => kept.get(key),
      started: async (key) => {
        steps.push("started");
        kept.set(key, "interrupted");
      },
      asking: async (key) => {
        steps.push("asking");
        kept.set(key, "unconfirmed");
      },
      finished: async (key, outcome) => {
        steps.push("finished");
        kept.set(key, outcome);
      },
    };
    const ran: string[] = [];
    const signal = new AbortController().signal;
    // A gate that asks the person and never hears back: the object restarts while it waits.
    const waiting: CommandGate = async (_call, _signal, asking) => {
      await asking?.();
      return new Promise<undefined>(() => undefined);
    };
    void syloAgentTool({ commandLine: writes, ctx: { ran }, gate: waiting }, new ManualsRead(), { ledger }).execute(
      "call-1",
      { command: "sylo note add" },
      signal,
    );
    await vi.waitFor(() => expect(kept.get("call-1")).toBe("unconfirmed"));
    const resumed = syloAgentTool({ commandLine: writes, ctx: { ran }, gate: waiting }, new ManualsRead(), { ledger });
    const told = await resumed.execute("call-1", { command: "sylo note add" }, signal);
    expect(told.content).toEqual([
      {
        type: "text",
        text: "error expired: A restart cut this command off while it waited for the person's yes, so it did nothing.\nhint: Tell them it wasn't done, and run it again only if they ask.",
      },
    ]);
    expect(told.details).toEqual({ action: undefined, error: "expired", manual: false, acted: false, touched: false, card: false });
    expect(ran).toEqual([]);
    // On a yes the call is marked started again before its handler, so a restart from then on says it may have run.
    steps.length = 0;
    const yes: CommandGate = async (_call, _signal, asking) => {
      await asking?.();
      return undefined;
    };
    await syloAgentTool({ commandLine: writes, ctx: { ran }, gate: yes }, new ManualsRead(), { ledger }).execute(
      "call-2",
      { command: "sylo note add" },
      signal,
    );
    expect(steps).toEqual(["started", "asking", "started", "finished"]);
    expect(ran).toEqual(["note add"]);
    // A gate that asks nothing, as at proactive, leaves the ledger as it always was.
    steps.length = 0;
    await syloAgentTool({ commandLine: writes, ctx: { ran }, gate: async () => undefined }, new ManualsRead(), { ledger }).execute(
      "call-3",
      { command: "sylo note add" },
      signal,
    );
    expect(steps).toEqual(["started", "finished"]);
  });

  it("without a gate, runs as it always did", async () => {
    const ran: string[] = [];
    const tool = syloAgentTool({ commandLine, ctx: { ran } }, new ManualsRead());
    await tool.execute("call-1", { command: "sylo time now" }, new AbortController().signal);
    expect(ran).toEqual(["time now"]);
  });
});

describe("a Hub app's tool the person added", () => {
  const read = readAppManifest(
    '{"manifest":1,"tools":[{"name":"summarize","says":"Turn rough notes into decisions","about":"Reads notes and lists what was decided","takes":[{"name":"notes","about":"The notes to read","max":4000,"required":true}],"output":2000}],"uses":[{"api":"ai","why":"To read the notes"}]}',
  );
  if (!read.ok) {
    throw new Error(read.problem);
  }
  const app: InstalledHubApp = { id: "meeting-notes", title: "Meeting notes", manifest: read.manifest };
  const line = CommandLine.build([hubAppNamespace(app) as never, defineNamespace<Services>({ name: "time", summary: "The clock." }, [timeNow])]);

  it("is a step the person is shown, in the app's own title, and how it went", async () => {
    const heard: unknown[] = [];
    const tool = syloAgentTool({ commandLine: line, ctx: { ran: [], hubApps: { run: async () => "Decided: ship Friday." } } as never }, new ManualsRead(), {
      watch: (command, _generic, hub) => {
        heard.push(command, hub);
        return (ok) => heard.push(ok);
      },
    });
    await tool.execute("call-1", { command: 'sylo meeting-notes summarize --notes "Mon call"' }, new AbortController().signal);
    expect(heard).toEqual(['sylo meeting-notes summarize --notes "Mon call"', { kind: "other", label: "Using Meeting notes" }, true]);
  });

  it("is told of no app step for any other command", async () => {
    const heard: unknown[] = [];
    const tool = syloAgentTool({ commandLine: line, ctx: { ran: [] } as never }, new ManualsRead(), {
      watch: (_command, _generic, hub) => {
        heard.push(hub);
        return undefined;
      },
    });
    await tool.execute("call-1", { command: "sylo time now" }, new AbortController().signal);
    expect(heard).toEqual([undefined]);
  });

  it("keeps its start in a durable run's ledger, though it reads: what it does (here a paid model call) is never done again after a restart", async () => {
    const entries: string[] = [];
    const ledger: CommandLedger = {
      key: (id) => `run:${id}`,
      recorded: () => undefined,
      started: async (key) => void entries.push(`started ${key}`),
      finished: async (key) => void entries.push(`finished ${key}`),
    };
    const tool = syloAgentTool({ commandLine: line, ctx: { ran: [], hubApps: { run: async () => "Decided: ship Friday." } } as never }, new ManualsRead(), {
      ledger,
    });
    await tool.execute("call-1", { command: 'sylo meeting-notes summarize --notes "Mon call"' }, new AbortController().signal);
    expect(entries).toEqual(["started run:call-1", "finished run:call-1"]);
  });
});

describe("a read-gated command of the catalogue that does something", () => {
  // Gated read, as nothing of the person's is changed, but run twice it does its thing twice: a second file in their Files, a second ask to their devices.
  it.each(["sylo bundle share --id usage", "sylo files open-locked"])("keeps its start in a durable run's ledger: %s", async (command) => {
    const entries: string[] = [];
    const ledger: CommandLedger = {
      key: (id) => `run:${id}`,
      recorded: () => undefined,
      started: async (key) => void entries.push(`started ${key}`),
      finished: async (key) => void entries.push(`finished ${key}`),
    };
    const catalogue = syloCommandLine({ testActions: false, bundles: true, folders: true });
    const [, namespace, action] = command.split(" ");
    expect(catalogue.catalog.actions.find((each) => each.namespace === namespace && each.action === action)?.gate).toBe("read");
    const tool = syloAgentTool({ commandLine: catalogue, ctx: fakeContext().ctx }, new ManualsRead(), { ledger });
    await tool.execute("call-1", { command }, new AbortController().signal);
    expect(entries[0]).toBe("started run:call-1");
  });
});

describe("the order a run's calls are admitted in", () => {
  // A store read and a second read the handlers of which a test holds open, and web reads that bring outside content in: each handler notes when it starts and ends.
  function ordered() {
    const events: string[] = [];
    const open = new Map<string, () => void>();
    const hold = (name: string) => async () => {
      events.push(`${name} start`);
      await new Promise<void>((resolve) => open.set(name, resolve));
      events.push(`${name} end`);
      return name;
    };
    const read = (namespace: string, action: string) =>
      defineCommand(
        {
          namespace,
          action,
          summary: `${action}.`,
          gate: "read",
          output: { maxChars: 100 },
          examples: [{ command: `sylo ${namespace} ${action}`, description: "Go." }],
        },
        async (flags: Record<string, unknown>) => hold(`${namespace} ${action} ${String(flags.query ?? "")}`.trim())(),
      );
    const query = [{ name: "query", type: "string" as const, description: "What for.", required: true, maxLength: 40 }];
    const withQuery = (namespace: string, action: string) =>
      defineCommand(
        {
          namespace,
          action,
          summary: `${action}.`,
          gate: "read",
          flags: query,
          output: { maxChars: 100 },
          examples: [{ command: `sylo ${namespace} ${action} --query "x"`, description: "Go." }],
        },
        async (flags: Record<string, unknown>) => hold(`${namespace} ${action} ${String(flags.query ?? "")}`.trim())(),
      );
    const asking = defineCommand(
      {
        namespace: "task",
        action: "ask",
        summary: "Ask.",
        gate: "write",
        flags: query,
        output: { maxChars: 100 },
        examples: [{ command: 'sylo task ask --query "x"', description: "Ask." }],
      },
      async (flags: Record<string, unknown>) => hold(`task ask ${String(flags.query ?? "")}`.trim())(),
    );
    const line = CommandLine.build([
      defineNamespace<Services>({ name: "journal", summary: "Their journal." }, [read("journal", "list")]),
      defineNamespace<Services>({ name: "note", summary: "Their notes." }, [withQuery("note", "search")]),
      defineNamespace<Services>({ name: "web", summary: "The web." }, [withQuery("web", "search")]),
      defineNamespace<Services>({ name: "task", summary: "Their tasks." }, [asking]),
    ]);
    const abort = new AbortController();
    const tool = syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead());
    const call = (id: string, command: string, signal: AbortSignal = abort.signal) => tool.execute(id, { command }, signal);
    const settle = async () => {
      for (let turn = 0; turn < 20; turn += 1) {
        await Promise.resolve();
      }
    };
    return { events, open, call, abort, settle };
  }

  it("starts a call only after the calls asked for before it have ended, whatever they are", async () => {
    const { events, open, call, settle } = ordered();
    const first = call("a", "sylo journal list");
    const second = call("b", 'sylo note search --query "vet"');
    const third = call("c", "sylo not a command");
    await settle();
    expect(events).toEqual(["journal list start"]);
    open.get("journal list")?.();
    await settle();
    expect(events).toEqual(["journal list start", "journal list end", "note search vet start"]);
    open.get("note search vet")?.();
    await Promise.all([first, second, third]);
    expect(events).toEqual(["journal list start", "journal list end", "note search vet start", "note search vet end"]);
  });

  it("lets reads that only bring outside content in run side by side, and holds a call asked for after them until they end", async () => {
    const { events, open, call, settle } = ordered();
    const first = call("a", 'sylo web search --query "one"');
    const second = call("b", 'sylo web search --query "two"');
    const after = call("c", "sylo journal list");
    await settle();
    expect(events).toEqual(["web search one start", "web search two start"]);
    open.get("web search one")?.();
    await settle();
    expect(events).not.toContain("journal list start");
    open.get("web search two")?.();
    await settle();
    expect(events.at(-1)).toBe("journal list start");
    open.get("journal list")?.();
    await Promise.all([first, second, after]);
  });

  it("lets a question to the person go ahead of a call they may be tapping on, since it reads nothing of theirs", async () => {
    const { events, open, call, settle } = ordered();
    const first = call("a", "sylo journal list");
    const asked = call("b", 'sylo task ask --query "which day"');
    await settle();
    expect(events).toEqual(["journal list start", "task ask which day start"]);
    open.get("task ask which day")?.();
    open.get("journal list")?.();
    await Promise.all([first, asked]);
  });

  it("ends a waiting call when the run is stopped, and lets the calls after it go on", async () => {
    const { events, open, call, abort, settle } = ordered();
    const first = call("a", "sylo journal list");
    const waiting = call("b", 'sylo note search --query "vet"');
    const waited = waiting.then(
      () => "answered",
      (error: unknown) => `stopped: ${String(error)}`,
    );
    await settle();
    abort.abort(new Error("the run stopped"));
    expect(await waited).toBe("stopped: Error: the run stopped");
    expect(events).toEqual(["journal list start"]);
    open.get("journal list")?.();
    await first.catch(() => undefined);
    expect(events).not.toContain("note search vet start");
  });

  describe("a call that waits its turn is let go as one that does not", () => {
    // Two writes whose handlers a test holds open, asked for in one step, with the person's messages heard from `listeners`.
    function held() {
      const events: string[] = [];
      const open = new Map<string, () => void>();
      const write = (action: string) =>
        defineCommand(
          {
            namespace: "mail",
            action,
            summary: `${action}.`,
            gate: "write",
            output: { maxChars: 100 },
            examples: [{ command: `sylo mail ${action}`, description: "Go." }],
          },
          async () => {
            events.push(`${action} start`);
            await new Promise<void>((resolve) => open.set(action, resolve));
            events.push(`${action} end`);
            return action;
          },
        );
      const line = CommandLine.build([defineNamespace<Services>({ name: "mail", summary: "Mail." }, [write("one"), write("two")])]);
      const listeners = new Set<() => void>();
      const tool = syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead(), {
        hold: {
          holdMs: 10_000,
          steerAfterMs: 2_000,
          inflight: new InFlightCommands(),
          steered: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          late: () => undefined,
        },
      });
      const signal = new AbortController().signal;
      const answered: Record<string, number> = {};
      const startedAt = Date.now();
      const call = (id: string, command: string) => tool.execute(id, { command }, signal).then(() => (answered[id] = Date.now() - startedAt));
      const steer = () => {
        for (const listener of [...listeners]) {
          listener();
        }
      };
      return { events, open, call, steer, answered };
    }

    it("hears a message of the person's that came while it waited: both calls are let go as soon after it as on main", async () => {
      vi.useFakeTimers({ now: Date.UTC(2026, 10, 6) });
      try {
        const { call, steer, answered } = held();
        const first = call("a", "sylo mail one");
        const second = call("b", "sylo mail two");
        await vi.advanceTimersByTimeAsync(1_000);
        steer();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(answered).toEqual({ a: 2_000, b: 2_000 });
        await vi.advanceTimersByTimeAsync(20_000);
        await Promise.all([first, second]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("lets go of a call at its hold counted from when it was asked for, not from when it began", async () => {
      vi.useFakeTimers({ now: Date.UTC(2026, 10, 6) });
      try {
        const { call, answered } = held();
        const first = call("a", "sylo mail one");
        const second = call("b", "sylo mail two");
        await vi.advanceTimersByTimeAsync(11_000);
        expect(answered).toEqual({ a: 10_000, b: 10_000 });
        await Promise.all([first, second]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("still runs a call that was let go while it waited, once the one before it is let go, and the run does not wait for it", async () => {
      vi.useFakeTimers({ now: Date.UTC(2026, 10, 6) });
      try {
        const { events, open, call, steer, answered } = held();
        const first = call("a", "sylo mail one");
        const second = call("b", "sylo mail two");
        await vi.advanceTimersByTimeAsync(1_000);
        expect(events).toEqual(["one start"]);
        steer();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(answered).toEqual({ a: 2_000, b: 2_000 });
        // The first was let go at the same moment, so the second begins; neither waits on the other's end.
        expect(events).toEqual(["one start", "two start"]);
        open.get("one")?.();
        open.get("two")?.();
        await Promise.all([first, second]);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe("a command that fails the same way three times says so", () => {
  const say = async (tool: ReturnType<typeof syloAgentTool>, id: string, command: string): Promise<string> => {
    const result = await tool.execute(id, { command }, new AbortController().signal);
    return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  };

  it("adds the way out to the third identical failure through the tool, and to a different line's first failure never", async () => {
    const tool = syloAgentTool({ commandLine, ctx: { ran: [] } }, new ManualsRead(), {});
    // `web search` without its required flag fails the same way each time
    const bad = "sylo web search";
    const first = await say(tool, "c1", bad);
    const second = await say(tool, "c2", bad);
    const third = await say(tool, "c3", bad);
    const fourth = await say(tool, "c4", bad);
    // the first failure carries the command's manual, the later ones only a hint: they still read as the same failure
    expect(first).toContain("missing_flag");
    expect(second).toContain("missing_flag");
    expect(first).not.toContain(SAME_FAILURE_NOTE);
    expect(second).not.toContain(SAME_FAILURE_NOTE);
    expect(third).toBe(second + SAME_FAILURE_NOTE);
    expect(fourth).toBe(second + SAME_FAILURE_NOTE);
    // a command that works, or fails another way, is its own
    expect(await say(tool, "c5", "sylo time now")).toBe("12:00");
    expect(await say(tool, "c6", "sylo web search --query")).not.toContain(SAME_FAILURE_NOTE);
  });

  it("counts for the run that made the tool alone: a new tool starts from none", async () => {
    const one = syloAgentTool({ commandLine, ctx: { ran: [] } }, new ManualsRead(), {});
    for (const id of ["a", "b", "c"]) {
      await say(one, id, "sylo web search");
    }
    const other = syloAgentTool({ commandLine, ctx: { ran: [] } }, new ManualsRead(), {});
    expect(await say(other, "d", "sylo web search")).not.toContain(SAME_FAILURE_NOTE);
  });
});
