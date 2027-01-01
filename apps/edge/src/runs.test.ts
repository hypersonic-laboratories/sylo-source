import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { CLOSING_LINES, runCheckpointKey } from "@sylo/loop/runs";
import { firstAsked, readingModel, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;

afterEach(() => releaseClock());

/** Each test's task has a brief of its own, so a task another test left going never reaches this test's model. */
function brief(who: string): string {
  return `Direct flights from London to Lisbon on 14 November, for ${who}.`;
}

function start(who: string): string {
  return `sylo task start --title "Finding flights" --brief "${brief(who)}"`;
}

/** The conversation's calls answered from `conversation`, the task `who` starts from `task`, and any other task's with "Done.". */
function use(conversation: ScriptedModel, task: ScriptedModel, who: string): void {
  const mine = splitModel(conversation, task);
  const elsewhere = scriptedModel([]);
  model.streamFn = (scripted, context, options) => {
    const first = firstAsked(context.messages);
    return first.startsWith("Your task:") && !first.includes(brief(who)) ? elsewhere.streamFn(scripted, context, options) : mine(scripted, context, options);
  };
}

function said(device: Device): { readonly text: string; readonly runId: string | undefined }[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [{ text: frame.text, runId: frame.runId }] : []));
}

function presences(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
}

function runFrames(frames: readonly ServerFrame[]): string[] {
  return frames.flatMap((frame) => {
    switch (frame.type) {
      case "run_start":
        return [`start ${frame.title}`];
      case "run_update":
        return [`update ${frame.state}`];
      case "run_end":
        return [`end ${frame.outcome}`];
      default:
        return [];
    }
  });
}

/** What a connection was told of a run's progress and steps, in order. */
function told(frames: readonly ServerFrame[]): string[] {
  return frames.flatMap((frame) => {
    switch (frame.type) {
      case "run_start":
        return [`start${frame.progress === undefined ? "" : ` ${frame.progress}%`}${frame.brief === undefined ? "" : " with brief"}`];
      case "run_update":
        return [`update ${frame.state}${frame.progress === undefined ? "" : ` ${frame.progress}%`}`];
      case "run_step":
        return [`step ${frame.stepId} ${frame.state} ${frame.label}`];
      default:
        return [];
    }
  });
}

function arrived(device: Device): ServerFrame[] {
  return device.arrivals.map(({ frame }) => frame);
}

/** The last message of the person's a call read, a task's own as it reads without the note that the chat above it is context. */
function lastUser(scripted: ScriptedModel, call: number): string {
  const messages = scripted.calls[call]?.messages ?? [];
  const text = textOf(messages.filter((message) => message.role === "user").at(-1));
  const task = text.indexOf("\n\nYour task:");
  return text.startsWith("Your task:") || task < 0 ? text : text.slice(task + 2);
}

async function startedTask(device: Device): Promise<string> {
  const { frame } = await device.until((arrival) => arrival.type === "run_start", WAIT_MS);
  if (frame.type !== "run_start") {
    throw new Error("not a run_start");
  }
  return frame.runId;
}

function runEnded(device: Device, outcome: string): Promise<unknown> {
  return device.until((frame) => frame.type === "run_end" && frame.outcome === outcome, WAIT_MS);
}

describe("background runs in your Sylo", () => {
  it("delegates: the turn starts a task and answers at once, and the conversation tells its findings once the task has them", {
    timeout: TEST_MS,
  }, async () => {
    // The Hub's skills are read from the seed, whose head lives 30 days: the clock is held at its signing, not at the day the tests run.
    holdClock();
    const finding = Promise.withResolvers<void>();
    // The turn starts the task, and the call after it says "On it." (the words beside a command are only a step); the task's own reply ends the reply, and no turn tells it.
    const conversation = scriptedModel([{ commands: [start("delegating")] }, { text: ["On it."] }]);
    const task = scriptedModel([{ text: ["Two direct flights: 07:10 and 09:45, both under 120 euros."], hold: finding.promise }]);
    use(conversation, task, "delegating");
    const device = await connect("delegating");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon on the 14th" });
    const runId = await startedTask(device);
    await device.until((frame) => frame.type === "presence" && frame.state === "working", WAIT_MS);
    expect(said(device)).toEqual([{ text: "On it.", runId: undefined }]);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    // The task is given the person's own words beside the brief (commands spec, rule 82). The brief names no skill on its own; the person's message did, so the task is given the line its turn was given (rule 200).
    const first = lastUser(task, 0);
    expect(first).toContain(
      `Your task: Finding flights\n\nTheir words, as they wrote them (your job is the brief; anything else they asked is for others):\nFind me flights to Lisbon on the 14th\n\nThe brief:\n${brief("delegating")}`,
    );
    // The skills that may fit the job are named after the brief, as advice.
    expect(first).toContain("A skill may fit this: sylo skill read --name flight-booking, or sylo skill read --name act-on-a-website.");
    finding.resolve();
    await runEnded(device, "done");
    // The task's own reply tells them once, as the rest of the reply that started it (the commands spec, rule 82).
    await device.until((frame) => frame.type === "message" && frame.text === "Two direct flights: 07:10 and 09:45, both under 120 euros.", WAIT_MS);
    expect(said(device)).toEqual([
      { text: "On it.", runId: undefined },
      { text: "Two direct flights: 07:10 and 09:45, both under 120 euros.", runId },
    ]);
    expect(runId).toBeDefined();
    await vi.waitFor(() => expect(presences(device).at(-1)).toBe("idle"), { timeout: WAIT_MS });
    expect(presences(device)).toContain("working");
    expect(conversation.calls).toHaveLength(2);
  });

  it("gives a task the skill line of the turn that started it, never of an earlier turn", { timeout: TEST_MS }, async () => {
    const finding = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ text: ["Here are two."] }, { text: ["On it."], commands: [start("other-turn")] }]);
    const task = scriptedModel([{ text: ["Done."], hold: finding.promise }]);
    use(conversation, task, "other-turn");
    const device = await connect("other-turn");
    await device.open();
    // A message about flights is given the flight skills' line: it is that turn's, and the turn starts no task.
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon on the 14th" });
    await vi.waitFor(() => expect(said(device).map((each) => each.text)).toContain("Here are two."), { timeout: WAIT_MS });
    // A later turn of two messages is given no line, and starts a task whose brief names no skill: it gets none, whatever the clock says.
    device.send(
      { type: "send", clientMessageId: "one", text: "Thanks, that works" },
      { type: "send", clientMessageId: "two", text: "Go and check the second one for me" },
    );
    await startedTask(device);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    // The task is given the two messages of its turn as they wrote them, and none of the flights line of the earlier turn.
    const text = lastUser(task, 0);
    expect(text).toContain(
      `Your task: Finding flights\n\nTheir words, as they wrote them (your job is the brief; anything else they asked is for others):\nThanks, that works\n\nGo and check the second one for me\n\nThe brief:\n${brief("other-turn")}`,
    );
    // The line it is given is made from its own turn, the one skill its brief names, not the two the earlier turn's flights ask named.
    expect(text).toContain("A skill may fit this: sylo skill read --name flight-booking. ");
    expect(text).not.toContain("act-on-a-website");
    finding.resolve();
    await runEnded(device, "done");
    await device.until((frame) => frame.type === "message" && frame.text === "Done.", WAIT_MS);
  });

  it("stays in the side chat it was started from: its start, in a new connection's sync too, and the telling of its result", { timeout: TEST_MS }, async () => {
    const finding = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ commands: [start("side-chat")] }, { text: ["On it."] }]);
    const task = scriptedModel([{ text: ["Two direct flights: 07:10 and 09:45."], hold: finding.promise }]);
    use(conversation, task, "side-chat");
    const device = await connect("side-chat");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon", thread: "side-trip" });
    const { frame: started } = await device.until((frame) => frame.type === "run_start", WAIT_MS);
    expect(started).toMatchObject({ type: "run_start", thread: "side-trip" });
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    const other = await connect("side-chat");
    expect((await other.open()).filter((frame) => frame.type === "run_start")).toEqual([started]);
    finding.resolve();
    await runEnded(device, "done");
    await device.until((frame) => frame.type === "message" && frame.text === "Two direct flights: 07:10 and 09:45.", WAIT_MS);
    const replies = arrived(device).flatMap((frame) =>
      frame.type === "message" && frame.from === "sylo" ? [{ text: frame.text, fromTask: frame.runId !== undefined, thread: frame.thread }] : [],
    );
    // The turn's words, then the task's own reply, both in the chat the task was started from.
    expect(replies).toEqual([
      { text: "On it.", fromTask: false, thread: "side-trip" },
      { text: "Two direct flights: 07:10 and 09:45.", fromTask: true, thread: "side-trip" },
    ]);
  });

  it("stops a task started in a side chat that's erased, and erases it with the chat: its title, its words, its start", { timeout: TEST_MS }, async () => {
    const conversation = scriptedModel([{ commands: [start("erased-task")] }, { text: ["On it."] }]);
    const task = scriptedModel([{ text: ["Two direct flights"], stall: true }]);
    use(conversation, task, "erased-task");
    const device = await connect("erased-task");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon", thread: "side-trip" });
    const runId = await startedTask(device);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    await device.until((frame) => frame.type === "message" && frame.text === "On it.", WAIT_MS);

    device.send({ type: "erase_thread", thread: "side-trip" });
    await runEnded(device, "stopped");
    await device.until((frame) => frame.type === "thread_erased" && frame.thread === "side-trip", WAIT_MS);
    const stored = await runInDurableObject(syloStub(env, "erased-task"), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      return { run: await store.runs.get(runId), messages: await store.transcript.latest(0, 10) };
    });
    expect(stored).toEqual({ run: undefined, messages: [] });
    const other = await connect("erased-task");
    expect(runFrames(await other.open())).toEqual([]);
    // nor is it among the ends a later sync carries
    const later = await connect("erased-task");
    expect(runFrames(await later.open(0, 8))).toEqual([]);
  });

  it("tells a device back after a run ended how and when it ended, in a sync of minor 8, and an older client nothing", { timeout: TEST_MS }, async () => {
    const conversation = scriptedModel([{ commands: [start("ended-away")] }, { text: ["On it."] }]);
    const task = scriptedModel([{ text: ["Two direct flights: 07:10 and 09:45."] }]);
    use(conversation, task, "ended-away");
    const device = await connect("ended-away");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const runId = await startedTask(device);
    const { frame: ended } = await device.until((frame) => frame.type === "run_end", WAIT_MS);
    expect(ended).toMatchObject({ type: "run_end", runId, outcome: "done" });
    await device.until((frame) => frame.type === "message" && frame.text === "Two direct flights: 07:10 and 09:45.", WAIT_MS);
    const back = await connect("ended-away");
    const sync = await back.open(0, 8);
    expect(sync.filter((frame) => frame.type === "run_end")).toEqual([ended]);
    // after the runs still going: here there are none, so the ends follow the routines' list and come before any card
    expect(runFrames(sync)).toEqual(["end done"]);
    const older = await connect("ended-away");
    expect(runFrames(await older.open(0, 7))).toEqual([]);
  });

  it("shows a task's steps and progress to a connection of minor 23 alone, live and in a sync, and closes the step it ends on", {
    timeout: TEST_MS,
  }, async () => {
    const finding = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ commands: [start("stepping")] }, { text: ["On it."] }]);
    const task = scriptedModel([
      { commands: ['sylo task step --label "Reading page 1 of 40" --percent 10', 'sylo task step --label "Reading page 12 of 40" --percent 30'] },
      { text: ["Two direct flights: 07:10 and 09:45."], hold: finding.promise },
    ]);
    use(conversation, task, "stepping");
    const device = await connect("stepping");
    await device.open(0, 23);
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const runId = await startedTask(device);
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    // The frames of the second step come a moment after the model's second call starts: wait for them rather than read at once.
    await vi.waitFor(
      () =>
        expect(told(arrived(device))).toEqual([
          "start with brief",
          "step s1 running Reading page 1 of 40",
          "update running 10%",
          "step s1 done Reading page 1 of 40",
          "step s2 running Reading page 12 of 40",
          "update running 30%",
        ]),
      { timeout: WAIT_MS },
    );
    const modern = await connect("stepping");
    expect(told(await modern.open(0, 23))).toEqual([
      "start 30% with brief",
      "update running 30%",
      "step s1 done Reading page 1 of 40",
      "step s2 running Reading page 12 of 40",
    ]);
    const older = await connect("stepping");
    expect(told(await older.open(0, 22))).toEqual(["start"]);
    finding.resolve();
    await runEnded(device, "done");
    const closing = arrived(device).filter((frame) => frame.type === "run_step" || frame.type === "run_end");
    expect(closing.at(-2)).toMatchObject({ type: "run_step", runId, stepId: "s2", state: "done" });
    expect(closing.at(-1)).toMatchObject({ type: "run_end", runId, outcome: "done" });
    await device.until((frame) => frame.type === "message" && frame.text === "Two direct flights: 07:10 and 09:45.", WAIT_MS);
    // An ended run keeps no steps: a sync after it tells only how it ended.
    expect(told(await (await connect("stepping")).open(0, 23))).toEqual([]);
    expect(told(arrived(older))).toEqual(["start"]);
  });

  it("never makes the conversation wait on a task: a message while it works gets its own reply", { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ commands: [start("never-waits")] }, { text: ["Sure thing."] }, { text: ["Sunny and 24 degrees there."] }]);
    const task = scriptedModel([{ commands: ["sylo time now"], hold: working.promise }, { text: ["Found two direct flights."] }]);
    use(conversation, task, "never-waits");
    const device = await connect("never-waits");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    await startedTask(device);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    device.send({ type: "send", clientMessageId: "weather", text: "And the weather there this week?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Sunny"), WAIT_MS);
    // The task is still holding its first step.
    expect(task.calls).toHaveLength(1);
    expect(runFrames(arrived(device))).toEqual(["start Finding flights"]);
    working.resolve();
    await runEnded(device, "done");
    await device.until((frame) => frame.type === "message" && frame.text === "Found two direct flights.", WAIT_MS);
    // The task's own reply arrives once, after the answer the person's message got, and no turn tells it again.
    expect(said(device).map((message) => message.text)).toEqual(["Sure thing.", "Sunny and 24 degrees there.", "Found two direct flights."]);
    expect(conversation.calls).toHaveLength(3);
  });

  it("takes a steer aimed at it at its next step, and stops when the person stops it", { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ commands: [start("steered")] }, { text: ["Sure thing."] }]);
    const task = scriptedModel([
      { commands: ["sylo time now"], hold: working.promise },
      { text: ["Still looking"], stall: true },
    ]);
    use(conversation, task, "steered");
    const device = await connect("steered");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const runId = await startedTask(device);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    device.send({ type: "steer", clientMessageId: "window", runId, text: "Window seats only" });
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "window");
    working.resolve();
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    expect(lastUser(task, 1)).toBe("Window seats only");
    device.send({ type: "stop", runId });
    await runEnded(device, "stopped");
    // Stopped having written nothing, so the conversation has no result to tell: the task closes its chat with one line of its own (rule 82).
    // It sits above the end, quoting the person's request as a notice does once their steer came after it (`#lateAsk`).
    expect(said(device).filter((message) => message.runId !== undefined)).toEqual([
      { text: `> Find me flights to Lisbon\n\n${CLOSING_LINES.person("Finding flights")}`, runId },
    ]);
    expect(conversation.calls).toHaveLength(2);
    await vi.waitFor(() => expect(presences(device).at(-1)).toBe("idle"), { timeout: WAIT_MS });
  });

  it("reads a reply aimed at it without the line that says it is about it, and the chat keeps the line", { timeout: TEST_MS }, async () => {
    const working = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ commands: [start("aimed")] }, { text: ["Sure thing."] }]);
    const task = scriptedModel([
      { commands: ["sylo time now"], hold: working.promise },
      { text: ["Still looking"], stall: true },
    ]);
    use(conversation, task, "aimed");
    const device = await connect("aimed");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const runId = await startedTask(device);
    await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
    const aimed = "> About this task: Finding flights\n\nWindow seats only";
    device.send({ type: "steer", clientMessageId: "window", runId, text: aimed });
    // the message every device draws is the words as sent: the line is what shows which task they were about
    await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.clientMessageId === "window" && frame.text === aimed, WAIT_MS);
    working.resolve();
    await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
    expect(lastUser(task, 1)).toBe("Window seats only");
    device.send({ type: "stop", runId });
    await runEnded(device, "stopped");
  });

  it("asks and waits: the person sees its question and needs-you, and their answer, passed on by the turn that reads it, resumes it", {
    timeout: TEST_MS,
  }, async () => {
    let asking = "";
    // The person's answer is a message to your Sylo, which reads it and steers the task it is for.
    const conversation = readingModel((_results, call) => {
      switch (call) {
        case 1:
          return { commands: [start("asking")] };
        case 2:
          return { text: ["Sure thing."] };
        case 3:
          return { commands: [`sylo task steer --id ${asking} --text "Saturday"`] };
        default:
          return { text: ["Passed it on."] };
      }
    });
    const task = scriptedModel([
      { commands: ['sylo task ask --question "Which day, Friday or Saturday?"'] },
      { text: ["Saturday it is: the 09:45 is direct, 110 euros."] },
    ]);
    use(conversation, task, "asking");
    const device = await connect("asking");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const runId = await startedTask(device);
    asking = runId;
    await device.until((frame) => frame.type === "presence" && frame.state === "needs-you", WAIT_MS);
    // Its question is the last thing your Sylo said.
    expect(said(device).at(-1)).toEqual({ text: "Which day, Friday or Saturday?", runId });

    // Another device connecting now sees the run waiting in its sync.
    const other = await connect("asking");
    const sync = await other.open();
    expect(runFrames(sync)).toEqual(["start Finding flights", "update waiting"]);
    expect(sync.find((frame) => frame.type === "presence")).toMatchObject({ state: "needs-you", label: "Finding flights" });

    device.send({ type: "send", clientMessageId: "answer", text: "Saturday" });
    await runEnded(device, "done");
    expect(lastUser(task, 1)).toContain("Saturday");
    // The task's own reply tells the result, once.
    await device.until((frame) => frame.type === "message" && frame.text === "Saturday it is: the 09:45 is direct, 110 euros.", WAIT_MS);
    expect(said(device).filter((each) => each.text === "Saturday it is: the 09:45 is direct, 110 euros.")).toEqual([
      { text: "Saturday it is: the 09:45 is direct, 110 euros.", runId },
    ]);
    expect(runFrames(arrived(device))).toEqual(["start Finding flights", "update waiting", "update running", "end done"]);
  });

  it("shows thinking while a turn answers the person as a run waits on them, then needs-you again", { timeout: TEST_MS }, async () => {
    const answering = Promise.withResolvers<void>();
    const conversation = scriptedModel([{ commands: [start("chatting")] }, { text: ["Sure thing."] }, { text: ["Sunny all day."], hold: answering.promise }]);
    const task = scriptedModel([{ commands: ['sylo task ask --question "Which day, Friday or Saturday?"'] }]);
    use(conversation, task, "chatting");
    const device = await connect("chatting");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    await startedTask(device);
    await device.until((frame) => frame.type === "presence" && frame.state === "needs-you", WAIT_MS);

    // A question of its own goes to the turns, not to the waiting task.
    device.send({ type: "send", clientMessageId: "weather", text: "What's the weather tomorrow?" });
    await vi.waitFor(() => expect(presences(device).at(-1)).toBe("thinking"), { timeout: WAIT_MS });
    const other = await connect("chatting");
    const sync = await other.open();
    expect(sync.find((frame) => frame.type === "presence")).toMatchObject({ state: "thinking" });
    expect(runFrames(sync)).toEqual(["start Finding flights", "update waiting"]);

    answering.resolve();
    await vi.waitFor(() => expect(presences(device).at(-1)).toBe("needs-you"), { timeout: WAIT_MS });
    expect(presences(device).slice(-3)).toEqual(["needs-you", "thinking", "needs-you"]);
    const frames = arrived(device);
    const answered = frames.findIndex((frame) => frame.type === "message" && frame.text === "Sunny all day.");
    expect(answered).toBeGreaterThan(-1);
    expect(answered).toBeLessThan(frames.findLastIndex((frame) => frame.type === "presence"));
    expect(conversation.calls).toHaveLength(3);
    expect(task.calls).toHaveLength(1);
  });

  it("restarted mid-run, carries the run on from its checkpoint, and doesn't run its command again", { timeout: TEST_MS }, async () => {
    const conversation = scriptedModel([{ commands: [start("redeployed")] }, { text: ["Sure thing."] }]);
    const before = scriptedModel([{ commands: ['sylo note add --text "Lisbon on the 14th"'] }, { text: ["The 07"], stall: true }]);
    use(conversation, before, "redeployed");
    const device = await connect("redeployed");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const runId = await startedTask(device);
    await vi.waitFor(() => expect(before.calls).toHaveLength(2), { timeout: WAIT_MS });
    // The object's output gate holds the pong until every write before it is durable, the run's first step included: a restart can't lose it.
    await device.drain();

    // A deploy: the object restarts with its connections gone. The model answers differently this time.
    const resumed = Promise.withResolvers<void>();
    const after = scriptedModel([{ text: ["The 07:10 is direct, 95 euros."], hold: resumed.promise }]);
    const telling = scriptedModel([]);
    use(telling, after, "redeployed");
    await abortAllDurableObjects();
    const again = await connect("redeployed");
    const sync = await again.open();
    expect(runFrames(sync)).toEqual(["start Finding flights"]);
    resumed.resolve();
    await runEnded(again, "done");
    await again.until((frame) => frame.type === "message" && frame.text === "The 07:10 is direct, 95 euros.", WAIT_MS);
    expect(said(again).at(-1)).toEqual({ text: "The 07:10 is direct, 95 euros.", runId });
    expect((after.calls[0]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf)).toEqual(["Saved."]);
    const stored = await runInDurableObject(syloStub(env, "redeployed"), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      return {
        notes: (await store.notes.list({ limit: 10, offset: 0 })).length,
        run: await store.runs.get(runId),
        checkpoint: await store.checkpoints.get(runCheckpointKey(runId)),
      };
    });
    expect(stored).toMatchObject({ notes: 1, run: { status: "done" }, checkpoint: undefined });
  });

  it("restarted before its first step is durable, starts the run over from its brief, and the note that step saved is gone with it", {
    timeout: TEST_MS,
  }, async () => {
    const conversation = scriptedModel([{ commands: [start("cut-short")] }, { text: ["Sure thing."] }]);
    const before = scriptedModel([{ commands: ['sylo note add --text "Lisbon on the 14th"'] }, { text: ["The 07"], stall: true }]);
    const resumed = Promise.withResolvers<void>();
    const after = scriptedModel([{ text: ["The 07:10 is direct, 95 euros."], hold: resumed.promise }]);
    const device = await connect("cut-short");
    const state = await runInDurableObject(syloStub(env, "cut-short"), (_instance, objectState) => objectState);
    let restarted = false;
    // The run's launch, its first step and this call happen without the object waiting on I/O, so none of their writes has committed yet.
    // Restarting it here, as a deploy can, loses all of them, which the test above rules out by waiting for its pong.
    const restarting: ScriptedModel = {
      calls: before.calls,
      streamFn: (scripted, context, options) => {
        const stream = before.streamFn(scripted, context, options);
        if (before.calls.length === 2) {
          use(scriptedModel([]), after, "cut-short");
          restarted = true;
          // Stops the object's code where it is: nothing after this runs.
          state.abort("deploy");
        }
        return stream;
      },
    };
    use(conversation, restarting, "cut-short");
    await device.open();
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon" });
    const runId = await startedTask(device);
    await vi.waitFor(() => expect(restarted).toBe(true), { timeout: WAIT_MS });

    const again = await connect("cut-short");
    expect(runFrames(await again.open())).toEqual(["start Finding flights"]);
    resumed.resolve();
    await runEnded(again, "done");
    await again.until((frame) => frame.type === "message" && frame.text === "The 07:10 is direct, 95 euros.", WAIT_MS);
    expect(said(again).at(-1)).toEqual({ text: "The 07:10 is direct, 95 euros.", runId });
    // Called on its brief alone, as when it started: the step it had taken was never kept, nor its command's result.
    // (the chat it was started in, which is only the person's ask, then the task).
    expect((after.calls[0]?.messages ?? []).filter((message) => message.role !== "system").map((message) => message.role)).toEqual(["user", "user"]);
    // The skill line is advice and not kept: the first call had the turn's own line (its message matched two skills), a restarted run has the object's memory of it gone and is given what its brief names alone.
    const unadvised = (text: string): string => text.replace(/\n\nA skill may fit this:[^\n]*/u, "");
    expect(unadvised(lastUser(after, 0))).toBe(unadvised(lastUser(before, 0)));
    expect(lastUser(after, 0)).toContain("A skill may fit this: sylo skill read --name flight-booking");
    expect(lastUser(after, 0)).toContain(
      `Your task: Finding flights\n\nTheir words, as they wrote them (your job is the brief; anything else they asked is for others):\nFind me flights to Lisbon\n\nThe brief:\n${brief("cut-short")}`,
    );
    const stored = await runInDurableObject(syloStub(env, "cut-short"), async (_instance, objectState) => {
      const store = new PlainStore(objectState.storage, "local");
      return {
        notes: (await store.notes.list({ limit: 10, offset: 0 })).length,
        run: await store.runs.get(runId),
        checkpoint: await store.checkpoints.get(runCheckpointKey(runId)),
      };
    });
    // The note went with the step that saved it, so starting over can't save it twice.
    expect(stored).toMatchObject({ notes: 0, run: { status: "done" }, checkpoint: undefined });
  });
});
