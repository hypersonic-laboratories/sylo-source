// An action that goes out or changes something, once the turn has gone on without it, is not made a second time: not in other words, not by a worker.
// Real command line and tool, an action that ends when the test says so, and a clock the test moves. The hold is the router's: a read is let go of at
// 4 s and an action at 10 s, and with it commands are kept by what they do.

import { syloCommandLine } from "@sylo/cli/catalog";
import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { ManualsRead } from "@sylo/cli/run";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { targetOf } from "./act.ts";
import type { ActsMade } from "./acts-made.ts";
import { alikeEndedText, alikeRunningText, HANDED_OFF_AGAIN_TEXT, InFlightCommands, type LateCommand, syloAgentTool } from "./sylo-tool.ts";

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
const HOLD_MS = 10_000;
const READ_HOLD_MS = 4_000;
const SEND = 'sylo mail send --to ana@example.com --subject Friday --body "Lunch at 1?"';
const SEND_BOB = 'sylo mail send --to bob@example.com --subject Dinner --body "Dinner on Saturday?"';
const SEND_REWORDED = 'sylo mail send --to ana@example.com --subject "Lunch on Friday" --body "Are you free at 1 for lunch?"';

interface Services {
  readonly ran: string[];
  readonly open: Array<() => void>;
  /** The signal each handler was given, in the order they started: what a stop of the conversation must abort. */
  readonly signals: AbortSignal[];
  /** A send that ends while this is true ends with an error: the account did not answer, and nothing was sent. */
  failing?: boolean;
}

const FLAG = (name: string) => ({ name, type: "string", description: name, maxLength: 200 }) as const;

const mailSend = defineCommand(
  {
    namespace: "mail",
    action: "send",
    summary: "Sends an email.",
    gate: "consequential",
    flags: [FLAG("to"), FLAG("cc"), FLAG("subject"), FLAG("body")],
    output: { maxChars: 100 },
    examples: [{ command: "sylo mail send --to ana@example.com", description: "Send." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`send ${flags.subject ?? ""}`);
    call.ctx.signals.push(call.signal);
    await new Promise<void>((resolve) => call.ctx.open.push(resolve));
    if (call.ctx.failing === true) {
      throw new CommandError({ code: "unavailable", message: "The mail account did not answer, and nothing was sent.", hint: "Try again." });
    }
    return "Sent.";
  },
);

const mailSearch = defineCommand(
  {
    namespace: "mail",
    action: "search",
    summary: "Searches mail.",
    gate: "read",
    flags: [FLAG("query")],
    output: { maxChars: 100 },
    examples: [{ command: "sylo mail search --query a", description: "Search." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`search ${flags.query ?? ""}`);
    await new Promise<void>((resolve) => call.ctx.open.push(resolve));
    return "Found.";
  },
);

// An action that says nothing of who or what it is done to: it is known by its name alone.
const mailNote = defineCommand(
  {
    namespace: "mail",
    action: "note",
    summary: "Pins a note.",
    gate: "consequential",
    flags: [FLAG("text")],
    output: { maxChars: 100 },
    examples: [{ command: "sylo mail note --text a", description: "Pin." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`note ${flags.text ?? ""}`);
    await new Promise<void>((resolve) => call.ctx.open.push(resolve));
    return "Pinned.";
  },
);

const taskStart = defineCommand(
  {
    namespace: "task",
    action: "start",
    summary: "Starts a worker.",
    gate: "write",
    flags: [FLAG("brief"), { name: "open", type: "boolean", description: "Open a browser." }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo task start --brief x", description: "Start." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`task ${flags.open === true ? "open" : "start"}`);
    return "Started.";
  },
);

// Commands that drive the person's screen or run code: a job that does them does them again as it goes on.
const macClick = defineCommand(
  {
    namespace: "mac",
    action: "click",
    summary: "Clicks.",
    gate: "consequential",
    flags: [FLAG("app"), { name: "x", type: "integer", description: "x" }, { name: "y", type: "integer", description: "y" }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo mac click --app Safari --x 1 --y 2", description: "Click." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`click ${flags.x ?? ""},${flags.y ?? ""}`);
    await new Promise<void>((resolve) => call.ctx.open.push(resolve));
    return "Clicked.";
  },
);

const macCodeExec = defineCommand(
  {
    namespace: "mac",
    action: "code-exec",
    summary: "Runs code.",
    gate: "consequential",
    flags: [FLAG("language"), FLAG("code")],
    output: { maxChars: 100 },
    examples: [{ command: "sylo mac code-exec --language python --code x", description: "Run." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`code ${flags.code ?? ""}`);
    await new Promise<void>((resolve) => call.ctx.open.push(resolve));
    return "Ran.";
  },
);

/** How a turn holds a call: the router's (reads held 4 s, commands kept by what they do), lab's (a worker guard alone), or the default's (neither). */
type Holding = "router" | "lab" | "default";

function rig(holding: Holding = "router", acts?: ActsMade, owner?: string, held?: InFlightCommands) {
  const ctx: Services = { ran: [], open: [], signals: [] };
  const commandLine = CommandLine.build([
    defineNamespace<Services>({ name: "mail", summary: "Mail." }, [mailSend, mailSearch, mailNote]),
    defineNamespace<Services>({ name: "task", summary: "Workers." }, [taskStart]),
    defineNamespace<Services>({ name: "mac", summary: "Their Mac." }, [macClick, macCodeExec]),
  ]);
  const late: LateCommand[] = [];
  const reads: Array<() => void> = [];
  const inflight = held ?? new InFlightCommands();
  const tool = syloAgentTool({ commandLine, ctx }, new ManualsRead(), {
    ...(acts === undefined ? {} : { acts }),
    hold: {
      holdMs: HOLD_MS,
      ...(holding === "router" ? { readHoldMs: READ_HOLD_MS } : {}),
      ...(holding === "lab" ? { guardsWorker: true as const } : {}),
      steerAfterMs: 2_000,
      inflight: owner === undefined ? inflight : inflight.scoped(owner),
      steered: () => () => undefined,
      late: (each, read) => {
        late.push(each);
        reads.push(read);
      },
    },
  });
  let ids = 0;
  const run = async (command: string): Promise<{ readonly text: string; readonly error: string | undefined }> => {
    const result = await tool.execute(`call-${++ids}`, { command }, new AbortController().signal);
    const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return { text, error: (result.details as { readonly error?: string } | undefined)?.error };
  };
  /** The send, released at the hold: the turn goes on without it. */
  const released = async (command: string): Promise<void> => {
    await run("sylo mail send --help");
    const first = run(command);
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect((await first).error).toBe("still_running");
  };
  /** The commands, all asked at once as one reply asks them, released together at the hold. */
  const releasedTogether = async (...commands: string[]): Promise<void> => {
    await run("sylo mail send --help");
    await run("sylo mail note --help");
    const asked = commands.map((command) => run(command));
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    for (const each of asked) {
      expect((await each).error).toBe("still_running");
    }
  };
  return { ctx, late, reads, run, released, releasedTogether, inflight, commandLine };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an action that goes out, once the turn went on without it", () => {
  it("is the same send when the call leaves `sylo` off: it runs, and the turn that went on without it does not make it again with the word back", async () => {
    const { ctx, run, released } = rig();
    await released(SEND.replace(/^sylo /, ""));
    expect(ctx.ran).toEqual(["send Friday"]);
    const again = await run(SEND_REWORDED);
    expect(again.error).toBe("still_running");
    expect(again.text).toContain("NOT made");
    expect(ctx.ran).toEqual(["send Friday"]);
  });

  it("is not made again in other words: the same send with another subject and body is refused, and only one went", async () => {
    const { ctx, run, released } = rig();
    await released(SEND);
    const again = await run(SEND_REWORDED);
    expect(again.error).toBe("still_running");
    expect(again.text).toContain("NOT made");
    // It is another send of the same effect, not the first one's result: nothing in it says it is the same command, or to tell what that came to.
    expect(again.text).not.toContain("same command");
    expect(again.text).not.toContain("tell the person that");
    expect(ctx.ran).toEqual(["send Friday"]);
  });

  it("is another effect when it goes to someone else: a mail to Bob runs while Ana's is going or unread, and is never answered as Ana's", async () => {
    const { ctx, late, run, released } = rig();
    await released(SEND);
    // Going: Bob's is made.
    const bobWhileRunning = run(SEND_BOB);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.ran).toEqual(["send Friday", "send Dinner"]);
    ctx.open[1]?.();
    expect((await bobWhileRunning).error).toBeUndefined();
    // Ended, not read: Bob's is made as well, and Ana's result is still on its way.
    ctx.open[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveLength(1);
    const bobAfter = run('sylo mail send --to bob@example.com --subject Later --body "See you."');
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.ran).toEqual(["send Friday", "send Dinner", "send Later"]);
    ctx.open[2]?.();
    expect((await bobAfter).text).not.toContain("same command");
  });

  it("is answered as another one that was not made, never as the first's result, when it ended unread and the reply is in other words", async () => {
    const { ctx, late, run, released } = rig();
    await released(SEND);
    ctx.open[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveLength(1);
    const again = await run(SEND_REWORDED);
    expect(again.error).toBe("still_running");
    expect(again.text).toContain("NOT made");
    expect(again.text).not.toContain("same command");
    expect(again.text).not.toContain("tell the person that");
    expect(ctx.ran).toEqual(["send Friday"]);
  });

  it("knows an action that names no target by its name alone, and answers another of it as not made", async () => {
    const { ctx, run, releasedTogether } = rig();
    await releasedTogether("sylo mail note --text a");
    const other = await run("sylo mail note --text b");
    expect(other.error).toBe("still_running");
    expect(other.text).toContain("NOT made");
    expect(other.text).not.toContain("same command");
    expect(ctx.ran).toEqual(["note a"]);
  });

  it("is not blocked by an unrelated action: a note while a send is going runs", async () => {
    const { ctx, run, released } = rig();
    await released(SEND);
    await run("sylo mail note --help");
    const note = run("sylo mail note --text a");
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.ran).toEqual(["send Friday", "note a"]);
    ctx.open[1]?.();
    expect((await note).error).toBeUndefined();
  });

  it("holds each released send on its own: two in one reply are two, and a stop withdraws both", async () => {
    const { ctx, releasedTogether, inflight } = rig();
    await releasedTogether(SEND, SEND_BOB);
    expect(ctx.ran).toEqual(["send Friday", "send Dinner"]);
    expect(ctx.signals).toHaveLength(2);
    expect(inflight.size).toBe(2);
    expect(ctx.signals.map((each) => each.aborted)).toEqual([false, false]);
    inflight.withdraw(new Error("The person stopped."));
    expect(ctx.signals.map((each) => each.aborted)).toEqual([true, true]);
    expect(inflight.size).toBe(0);
  });

  it("lets one of two released sends end without the other losing its place", async () => {
    const { ctx, run, releasedTogether, inflight } = rig();
    await releasedTogether(SEND, SEND_BOB);
    ctx.open[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    // Ana's ended unread, Bob's still goes: both still hold their effect, each its own way.
    expect(inflight.size).toBe(2);
    const bobAgain = await run(SEND_BOB);
    expect(bobAgain.text).toContain("same command");
    expect(bobAgain.text).toContain("NOT run again");
    inflight.withdraw(new Error("The person stopped."));
    expect(ctx.signals.map((each) => each.aborted)).toEqual([true, true]);
  });

  it("is not given to a worker either: the worker is refused, and told not to hand that job on", async () => {
    const { ctx, run, released } = rig();
    await released(SEND);
    const handed = await run('sylo task start --brief "Email Ana: lunch on Friday at 1"');
    expect(handed.error).toBe("still_running");
    expect(handed.text).toBe(HANDED_OFF_AGAIN_TEXT);
    expect(ctx.ran).toEqual(["send Friday"]);
  });

  it("still lets a browser be opened for the person, who asked for it and is not that job", async () => {
    const { ctx, run, released } = rig();
    await released(SEND);
    expect((await run("sylo task start --open")).error).toBeUndefined();
    expect(ctx.ran).toEqual(["send Friday", "task open"]);
  });

  it("holds its repeat and its worker until the conversation has read how it ended, and not after", async () => {
    const { ctx, late, reads, run, released } = rig();
    await released(SEND);
    ctx.open[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveLength(1);
    // Ended, not read: a send in other words and a worker are both still refused.
    expect((await run(SEND_REWORDED)).error).toBe("still_running");
    expect((await run("sylo task start --brief x")).text).toBe(HANDED_OFF_AGAIN_TEXT);
    reads[0]?.();
    expect((await run("sylo task start --brief x")).error).toBeUndefined();
    const next = run(SEND_REWORDED);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.ran).toEqual(["send Friday", "task start", "send Lunch on Friday"]);
    ctx.open[1]?.();
    expect((await next).error).toBeUndefined();
  });
});

describe("a command that only reads", () => {
  it("is still the line it is: a search in other words runs, and a worker may start while one is going", async () => {
    const { ctx, run } = rig();
    const first = run("sylo mail search --query lunch");
    await vi.advanceTimersByTimeAsync(READ_HOLD_MS);
    expect((await first).error).toBe("still_running");
    expect((await run("sylo task start --brief x")).error).toBeUndefined();
    const other = run("sylo mail search --query dinner");
    await vi.advanceTimersByTimeAsync(READ_HOLD_MS);
    expect((await other).error).toBe("still_running");
    expect(ctx.ran).toEqual(["search lunch", "task start", "search dinner"]);
  });
});

describe("how long a command holds the turn", () => {
  it("lets a read go at the read hold, and waits on an action up to the action hold", async () => {
    const { ctx, run } = rig();
    await run("sylo mail send --help");
    const search = run("sylo mail search --query lunch");
    const send = run(SEND);
    let settled = 0;
    void search.then(() => (settled += 1));
    void send.then(() => (settled += 1));
    await vi.advanceTimersByTimeAsync(READ_HOLD_MS - 1);
    expect(settled).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(1);
    expect((await search).error).toBe("still_running");
    // The send is still waited on, and ends with its result when it does inside the action hold.
    for (const finish of ctx.open) {
      finish();
    }
    expect((await send).error).toBeUndefined();
    expect([...ctx.ran].sort()).toEqual(["search lunch", "send Friday"]);
  });

  it("holds a read the default way when the hold sets no read hold: no read is let go before the action hold", async () => {
    const ctx: Services = { ran: [], open: [], signals: [] };
    const commandLine = CommandLine.build([defineNamespace<Services>({ name: "mail", summary: "Mail." }, [mailSend, mailSearch, mailNote])]);
    const tool = syloAgentTool({ commandLine, ctx }, new ManualsRead(), {
      hold: { holdMs: HOLD_MS, steerAfterMs: 2_000, inflight: new InFlightCommands(), steered: () => () => undefined, late: () => undefined },
    });
    let settled = false;
    void tool.execute("call-1", { command: "sylo mail search --query lunch" }, new AbortController().signal).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(READ_HOLD_MS * 2);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(settled).toBe(true);
  });
});

describe("what an action is done to", () => {
  it("reads the recipients of a send, however they are typed, and not what it says", () => {
    const { commandLine } = rig();
    const send = commandLine.catalog.actions.find((each) => each.namespace === "mail" && each.action === "send");
    if (send === undefined) {
      throw new Error("no send");
    }
    const ana = targetOf(send, ["--to", "Ana@Example.com", "--subject", "Friday", "--body", "Lunch?"]);
    expect(ana).toBe("who|email|ana@example.com");
    expect(targetOf(send, ["--body", "Other words", "--subject", "Other", "--to", " ana@example.com "])).toBe(ana);
    // However the address is written, and with another person copied in, it is the same mail.
    expect(targetOf(send, ["--to", "Ana Lopez <ana@example.com>", "--cc", "me@example.com", "--subject", "Friday", "--body", "Lunch?"])).toBe(ana);
    expect(targetOf(send, ["--to", "bob@example.com", "--subject", "Friday", "--body", "Lunch?"])).not.toBe(ana);
  });

  it("reads none for an action that names none", () => {
    const { commandLine } = rig();
    const note = commandLine.catalog.actions.find((each) => each.action === "note");
    if (note === undefined) {
      throw new Error("no note");
    }
    expect(targetOf(note, ["--text", "a"])).toBeUndefined();
  });
});

describe("the words for an action that is not made again", () => {
  it("fit the error format for every consequential action of the largest catalogue, so naming it never throws", () => {
    const actions = syloCommandLine({ testActions: true, hands: true, apps: ["remote"] }).catalog.actions.filter((each) => each.gate === "consequential");
    expect(actions.length).toBeGreaterThan(10);
    for (const each of actions) {
      const name = `${each.namespace} ${each.action}`;
      expect(alikeRunningText(name), name).toContain("NOT made");
      expect(alikeEndedText(name), name).toContain("NOT made");
    }
  });
});

describe("lab's chat turn, which holds no read shorter but guards its workers", () => {
  it("does not give a send it went on without to a worker, and tells the model not to hand that job on", async () => {
    const { ctx, run, released } = rig("lab");
    await released(SEND);
    const handed = await run('sylo task start --brief "Email Ana: lunch on Friday at 1"');
    expect(handed.error).toBe("still_running");
    expect(handed.text).toBe(HANDED_OFF_AGAIN_TEXT);
    expect(ctx.ran).toEqual(["send Friday"]);
  });

  it("starts the worker once the send's result is read: the guard waits on the action, not for good", async () => {
    const { ctx, late, reads, run, released } = rig("lab");
    await released(SEND);
    ctx.open[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveLength(1);
    expect((await run("sylo task start --brief x")).error).toBe("still_running");
    reads[0]?.();
    expect((await run("sylo task start --brief x")).error).toBeUndefined();
  });

  it("starts a worker for any other ask while only a read is going", async () => {
    const { run } = rig("lab");
    await run("sylo mail search --help");
    const search = run("sylo mail search --query a");
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect((await search).error).toBe("still_running");
    expect((await run("sylo task start --brief x")).error).toBeUndefined();
  });
});
