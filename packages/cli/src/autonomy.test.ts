import { autonomyActsAt, autonomyLevels } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { asksFirst, type CommandGate, confirmFlags, declinedError, expiredError, type GateCall, tooLongError, UNASKED } from "./autonomy.ts";
import { NAMESPACES, type TestContext } from "./catalog.fixture.ts";
import { CommandLine, type ExecuteContext } from "./command-line.ts";
import { GATES } from "./definition.ts";
import { formatError } from "./output.ts";
import { ManualsRead } from "./run.ts";

const commandLine = CommandLine.build(NAMESPACES);

/** A run's context with `gate` at the gate, recording what it was asked and what the handlers ran. */
function run(gate?: CommandGate, manuals = new ManualsRead()) {
  const controller = new AbortController();
  const asked: GateCall[] = [];
  const ctx: TestContext = { calls: [], abort: () => controller.abort(new Error("stopped")) };
  const recording: CommandGate | undefined =
    gate === undefined
      ? undefined
      : (call, signal) => {
          asked.push(call);
          return gate(call, signal);
        };
  const context: ExecuteContext<TestContext> = { manuals, ctx, signal: controller.signal, ...(recording === undefined ? {} : { gate: recording }) };
  return { asked, ctx, controller, execute: (command: string) => commandLine.execute(command, context) };
}

describe("which actions ask first (commands spec, rules 72 and 74)", () => {
  // Every level against every gate class: only a write action at conservative asks, and no level asks for less than proactive.
  test.for(autonomyLevels.flatMap((level) => GATES.map((gate) => [level, gate] as const)))("%s, a %s action", ([level, gate]) => {
    const acts = autonomyActsAt(level);
    expect(asksFirst(acts, { namespace: "note", action: "add", gate })).toBe(level === "conservative" && gate === "write");
  });

  test("changing the feed's brief asks only at conservative, like any write, and nothing asks at proactive", () => {
    expect(asksFirst("proactive", { namespace: "feed", action: "brief-set", gate: "write" })).toBe(false);
    expect(asksFirst("conservative", { namespace: "feed", action: "brief-set", gate: "write" })).toBe(true);
    expect(asksFirst("proactive", { namespace: "feed", action: "delete", gate: "write" })).toBe(false);
    expect(asksFirst("conservative", { namespace: "feed", action: "delete", gate: "write" })).toBe(true);
    expect(asksFirst("conservative", { namespace: "feed", action: "list", gate: "read" })).toBe(false);
  });

  test("transcendence acts at proactive until its envelope exists, and conservative at conservative", () => {
    expect(autonomyActsAt("transcendence")).toBe("proactive");
    expect(autonomyActsAt("proactive")).toBe("proactive");
    expect(autonomyActsAt("conservative")).toBe("conservative");
  });

  test("the sixteen write actions conservative doesn't ask about, and only those", () => {
    expect([...UNASKED].sort()).toEqual([
      "app draft",
      "chat ask",
      "chat react",
      "chat skip",
      "doc write",
      "image make",
      "mac files-share",
      "people ask",
      "people tell",
      "people withdraw",
      "schedule create",
      "schedule update",
      "task ask",
      "task finish",
      "task step",
      "video make",
    ]);
    for (const name of UNASKED) {
      const [namespace = "", action = ""] = name.split(" ");
      expect(asksFirst("conservative", { namespace, action, gate: "write" })).toBe(false);
    }
    for (const name of ["chat act", "task start", "task steer", "task cancel", "note add", "note edit", "note remove", "mail draft", "schedule cancel"]) {
      const [namespace = "", action = ""] = name.split(" ");
      expect(asksFirst("conservative", { namespace, action, gate: "write" })).toBe(true);
    }
  });
});

describe("the gate in the command line (rule 73)", () => {
  test("is asked about an action once its own checks passed, with the flags it read, and its handler runs on undefined", async () => {
    const { asked, ctx, execute } = run(async () => undefined);
    const outcome = await execute('sylo note add --text "Dentist on Friday" --tag health --tag teeth --pinned');
    expect(asked).toEqual([{ namespace: "note", action: "add", gate: "write", flags: { text: "Dentist on Friday", tag: ["health", "teeth"], pinned: true } }]);
    expect(outcome.error).toBeUndefined();
    expect(outcome.ran).toBe(true);
    expect(ctx.calls.map((call) => call.split(" {")[0])).toEqual(["note add"]);
  });

  test("runs nothing of an action it refuses, and the model reads its error", async () => {
    const { ctx, execute } = run(async (call) => declinedError(`${call.namespace} ${call.action}`));
    const outcome = await execute('sylo note add --text "Dentist on Friday"');
    expect(outcome).toEqual({ text: formatError(declinedError("note add")), error: "declined", action: "note add" });
    expect(ctx.calls).toEqual([]);
  });

  test("is asked about every class: a read and a consequential action's second call too", async () => {
    const { asked, execute } = run(async () => undefined);
    await execute('sylo web search --query "dentist"');
    await execute('sylo mail send --to ana@example.com --subject Friday --body "Lunch at 1?"');
    await execute('sylo mail send --to ana@example.com --subject Friday --body "Lunch at 1?"');
    expect(asked.map((call) => `${call.namespace} ${call.action} ${call.gate}`)).toEqual(["web search read", "mail send consequential"]);
  });

  test("isn't asked about a command the command line refuses first, or help", async () => {
    const { asked, execute } = run(async () => expiredError("x y"));
    expect((await execute("sylo note add")).error).toBe("missing_flag");
    expect((await execute("sylo note add --text a --colour red")).error).toBe("unknown_flag");
    expect((await execute("sylo note nope")).error).toBe("unknown_action");
    expect((await execute("sylo help note add")).error).toBeUndefined();
    expect((await execute("sylo note add --help")).error).toBeUndefined();
    // The manual rule refuses a consequential action's first call before anything.
    expect((await execute('sylo mail send --to ana@example.com --subject Friday --body "Lunch at 1?"')).error).toBe("help_required");
    expect(asked).toEqual([]);
  });

  test("isn't asked about an action a held command line refuses", async () => {
    const asked: GateCall[] = [];
    const held = commandLine.heldTo(["web"]);
    const outcome = await held.execute('sylo note add --text "a"', {
      manuals: new ManualsRead(),
      ctx: { calls: [], abort: () => undefined },
      signal: new AbortController().signal,
      gate: async (call) => {
        asked.push(call);
        return undefined;
      },
    });
    expect(outcome.error).toBe("not_allowed");
    expect(asked).toEqual([]);
  });

  test("without a gate, every action runs as it always did", async () => {
    const { ctx, execute } = run();
    expect((await execute('sylo note add --text "Dentist"')).ran).toBe(true);
    expect(ctx.calls.map((call) => call.split(" {")[0])).toEqual(["note add"]);
  });

  test("a call stopped while its gate waits rejects, and runs nothing", async () => {
    const { ctx, controller, execute } = run(
      (_call, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const outcome = execute('sylo note add --text "Dentist"');
    controller.abort(new Error("stopped"));
    await expect(outcome).rejects.toThrow("stopped");
    expect(ctx.calls).toEqual([]);
  });
});

describe("what a confirm card carries and what the model reads (rules 73 and 228)", () => {
  test("the flags with values, as read; none left out but those absent", () => {
    expect(confirmFlags({ text: "Dentist", tag: ["a", "b"], pinned: false, count: 3, topic: undefined })).toEqual({
      text: "Dentist",
      tag: ["a", "b"],
      pinned: false,
      count: 3,
    });
    expect(confirmFlags({})).toEqual({});
    // A flag that may be given several times and was given none reads as an empty list, and is shown as absent.
    expect(confirmFlags({ text: "Dentist", about: [] })).toEqual({ text: "Dentist" });
  });

  test("none when they don't fit a card: too many, too long together, or a list of numbers", () => {
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`f${index}`, "x"]));
    expect(confirmFlags(many)).toBeUndefined();
    expect(confirmFlags({ body: "x".repeat(20_001) })).toBeUndefined();
    expect(confirmFlags({ a: "x".repeat(20_000), b: "x".repeat(4_001) })).toBeUndefined();
    expect(confirmFlags({ at: [480, 1020] })).toBeUndefined();
  });

  test("the exact errors", () => {
    expect(formatError(declinedError("note add"))).toBe(
      "error declined: The person said no to sylo note add on their device, so it did nothing.\nhint: Don't run it again unless they ask for it. Tell them it wasn't done.",
    );
    expect(formatError(expiredError("task start"))).toBe(
      "error expired: The person didn't confirm sylo task start in time, so it did nothing.\nhint: Tell them it is waiting for their yes, and run it again only if they ask.",
    );
    expect(formatError(tooLongError("mail draft"))).toBe(
      "error limit_reached: sylo mail draft is too long to show the person for their yes, so it did nothing.\nhint: Make it shorter, then run it again.",
    );
  });
});
