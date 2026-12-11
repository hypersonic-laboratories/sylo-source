// Reactions your Sylo answers, end to end in workerd with a scripted model (client protocol, rules 125 to 130): a dev user's Sylo reads the
// person's reactions, starts a reaction turn a few seconds after one on its own recent message, says nothing, speaks, reacts back or hands
// on to the work, and shows nothing of a turn that said nothing. One test waits the real 4 seconds on the object's own alarm; the others move
// the clock past them and fire the alarm, which returns once the turns it started have ended.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { withoutKept } from "@sylo/loop/on-file";
import { isIntakeCall, type Scripted, type ScriptedModel, scriptedModel, textOf, withoutState } from "@sylo/loop/testing";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const OFFER = "Want me to look that up?";
const SILENT: Scripted = { text: [] };
const MINUTE = 60_000;

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/** A frame as a line of a turn's shape: its type, and for presence and steps their state. */
function shape(frame: ServerFrame): string {
  return frame.type === "presence" || frame.type === "step" ? `${frame.type} ${frame.state}` : frame.type;
}

function presences(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "presence" ? [frame.state] : []));
}

/** What the model read as the person's side in call `call`: their messages, and the notes. */
function personTexts(scripted: ScriptedModel, call: number): string[] {
  // Each message's first paragraph: the loop adds its own blocks after the person's words.
  return (scripted.calls[call]?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => withoutKept(textOf(message)).split("\n\n")[0] ?? "");
}

function toolResults(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

function promptOf(scripted: ScriptedModel, call: number): string {
  return textOf(scripted.calls[call]?.messages.find((message) => message.role === "system"));
}

/**
 * A conversation where the person asked and your Sylo offered (messages 1 and 2), on a connection of minor 5, with the turn over and its
 * frames taken. `scripted` answers the first turn with the offer, then with `replies`.
 */
async function offered(userId: string, script: readonly Scripted[], fallback: Scripted = { text: ["UNSCRIPTED"] }) {
  const scripted = use(scriptedModel([{ text: [OFFER] }, ...script], fallback));
  const device = await connect(userId);
  await device.open(0, 5);
  device.send({ type: "send", clientMessageId: "ask", text: "When does the Lisbon train leave?" });
  await device.until((frame) => frame.type === "presence" && frame.state === "idle" && replies(device).length === 1);
  await device.drain();
  return { scripted, device };
}

/** The 4 seconds pass, and a minute more: the clock moves on and the alarm fires, returning once every turn it started has ended. */
async function quiet(userId: string, ms = MINUTE): Promise<void> {
  vi.setSystemTime(Date.now() + ms);
  await runInDurableObject(syloStub(env, userId), async (instance) => {
    await instance.alarm();
  });
  vi.useRealTimers();
}

function kept(userId: string, key: string): Promise<unknown> {
  return runInDurableObject(syloStub(env, userId), (_instance, state) => state.storage.kv.get(key));
}

/** Everything your Sylo logged while `work` ran, one line each. */
async function logged(work: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  await work();
  spy.mockRestore();
  return lines;
}

describe("a reaction your Sylo answers, on the object's own alarm", () => {
  it("leads a thumbs-up on an offer straight to the work, 4 seconds on, showing nothing until the work starts", { timeout: 20_000 }, async () => {
    const { scripted, device } = await offered("reaction-to-work", [
      { commands: ["sylo chat act"] },
      { commands: ['sylo note add --text "Lisbon train: 9:05 from Oriente"'] },
      { text: ["The 9:05 from Oriente. I noted it down."] },
    ]);
    const reactedAt = performance.now();
    device.send({ type: "reaction", seq: 2, emoji: "👍" });
    // Nothing but the reaction shown back for the first three seconds: no presence, no word.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await device.drain()).toEqual([{ type: "reaction", seq: 2, at: expect.any(Number), emoji: "👍" }]);
    await vi.waitFor(() => expect(replies(device)).toHaveLength(2), { timeout: 12_000 });
    await vi.waitFor(() => expect(presences(device).at(-1)).toBe("idle"));
    const frames = await device.drain();
    const thinking = device.arrivals.findLast(({ frame }) => frame.type === "presence" && frame.state === "thinking");
    expect((thinking?.at ?? 0) - reactedAt).toBeGreaterThanOrEqual(3900);
    // Nothing of the reaction turn was sent: the next frame after the reaction is the work's own presence.
    expect(frames.map(shape)).toEqual(["presence thinking", "step running", "step done", "delta", "message", "presence idle"]);
    expect(replies(device)).toEqual([OFFER, "The 9:05 from Oriente. I noted it down."]);
    // A thumbs-up on an offer of work is a plain yes: one turn, with no reaction turn before it, whose first message says what they reacted to and that it is their yes.
    // The turn's three calls (the act, the note, the reply) all read it.
    expect(scripted.calls).toHaveLength(4);
    const yes = [
      "When does the Lisbon train leave?",
      "(They reacted 👍 to your message above.)",
      expect.stringContaining(`(They reacted 👍 to your message: "${OFFER}"`),
    ];
    expect(personTexts(scripted, 1)).toEqual(yes);
    expect(personTexts(scripted, 2)).toEqual(yes);
    expect(personTexts(scripted, 1)[2]).toContain("You took that as their yes to the one thing you offered there.");
    // The turn is the conversation's own, with the conversation's prompt (the calls are built seconds apart, so the minute in "Today is" may differ).
    const dated = (text: string) => text.replace(/Today is [^\n]*/, "Today is");
    expect(dated(promptOf(scripted, 1))).toBe(dated(promptOf(scripted, 0)));
    expect(dated(promptOf(scripted, 2))).toBe(dated(promptOf(scripted, 0)));
    const notes = await runInDurableObject(syloStub(env, "reaction-to-work"), (_instance, state) =>
      new PlainStore(state.storage, "local").notes.list({ limit: 5, offset: 0 }),
    );
    // a time the turn found is no fact of theirs, so the one writer keeps no note of it
    expect(notes.map((note) => note.text)).toEqual([]);
    // Nothing waits.
    expect(await kept("reaction-to-work", "reactionsWaiting")).toEqual([]);
  });
});

describe("a reaction turn's silence", () => {
  it("sends nothing at all when your Sylo has nothing to say: no presence, no message, no step, on a connection of any minor", async () => {
    const { scripted, device } = await offered("reaction-silent", [SILENT]);
    const older = await connect("reaction-silent");
    await older.open(2, 0);
    const lines = await logged(async () => {
      device.send({ type: "reaction", seq: 2, emoji: "😂" });
      await device.until((frame) => frame.type === "reaction");
      await quiet("reaction-silent");
    });
    expect(await device.drain()).toEqual([{ type: "reaction", seq: 2, at: expect.any(Number), emoji: "😂" }]);
    expect(await older.drain()).toEqual([{ type: "reaction", seq: 2, at: expect.any(Number), emoji: "😂" }]);
    expect(scripted.calls).toHaveLength(2);
    expect(presences(device)).toEqual(["idle", "thinking", "idle"]);
    expect(replies(device)).toEqual([OFFER]);
    // It ran, and the log says so without a word of the conversation or the emoji.
    const ended = lines.filter((line) => line.includes('"turn.end"'));
    expect(ended).toHaveLength(1);
    expect(ended[0]).toContain('"started":"reaction"');
    expect(ended[0]).toContain('"messages":0');
    expect(lines.join("\n")).not.toMatch(/😂|Lisbon|look that up/u);
    // A later sync holds nothing of it either: the transcript is what it was.
    const later = await connect("reaction-silent");
    expect((await later.open(0, 5)).map((frame) => frame.type)).toEqual(["welcome", "message", "message", "reaction", "presence", "hosts"]);
  });

  it.for<[string, string[]]>([
    ["full-stop", ["."]],
    ["bracketed", ["(no", " reply)"]],
    ["thumbs-up", ["👍"]],
  ])("a reaction turn's reply of %s is the model's own and is delivered as written, never read for its words", async ([name, text]) => {
    const { scripted, device } = await offered(`reaction-filler-${name}`, [{ text }]);
    device.send({ type: "reaction", seq: 2, emoji: "😂" });
    await device.until((frame) => frame.type === "reaction");
    await quiet(`reaction-filler-${name}`);
    await device.drain();
    expect(scripted.calls).toHaveLength(2);
    expect(replies(device)).toEqual([OFFER, text.join("")]);
  });

  it("shows thinking only from its first word when it does speak, and rests again after its last", async () => {
    const { device } = await offered("reaction-speaks", [{ text: ["Ha, ", "right?"] }]);
    device.send({ type: "reaction", seq: 2, emoji: "😂" });
    await device.until((frame) => frame.type === "reaction");
    await quiet("reaction-speaks");
    const frames = await device.drain();
    expect(frames.map(shape)).toEqual(["reaction", "presence thinking", "delta", "message", "presence idle"]);
    expect(replies(device)).toEqual([OFFER, "Ha, right?"]);
  });

  it("is as silent when it fails: no line saying it lost its thread", async () => {
    const { scripted, device } = await offered("reaction-fails", [{ fail: true }], { fail: true });
    // (a thumbs-up on an offer of work is a yes and starts the person's turn, which says when it fails: the reaction turn is the one for any other emoji)
    device.send({ type: "reaction", seq: 2, emoji: "😂" });
    await device.until((frame) => frame.type === "reaction");
    await quiet("reaction-fails");
    expect(await device.drain()).toEqual([expect.objectContaining({ type: "reaction" })]);
    // the loop asks again after a failed call, and the model fails every time here
    expect(scripted.calls.length).toBeGreaterThanOrEqual(2);
    expect(replies(device)).toEqual([OFFER]);
  });
});

describe("your Sylo's own reaction, end to end", () => {
  it("answers a reaction with one on the person's latest message, sent to connections of minor 5 alone, and nothing else", async () => {
    const { scripted, device } = await offered("reaction-back", [{ commands: ["sylo chat react --emoji ❤️"] }], { text: ["A call too many."] });
    const older = await connect("reaction-back");
    await older.open(2, 4);
    device.send({ type: "reaction", seq: 2, emoji: "❤️" });
    await device.until((frame) => frame.type === "reaction");
    await quiet("reaction-back");
    expect(await device.drain()).toEqual([
      { type: "reaction", seq: 2, at: expect.any(Number), emoji: "❤️" },
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: "❤️", from: "sylo" },
    ]);
    expect(await older.drain()).toEqual([{ type: "reaction", seq: 2, at: expect.any(Number), emoji: "❤️" }]);
    // Reacting was all it had to do: one call, and presence never moved.
    expect(scripted.calls).toHaveLength(2);
    expect(presences(device)).toEqual(["idle", "thinking", "idle"]);
    // The next turn reads both: the person's, and what your Sylo already did.
    use(scriptedModel([{ text: ["Tomorrow at nine."] }]));
    const next = model.streamFn;
    const calls: string[][] = [];
    model.streamFn = (given, context, options) => {
      if (isIntakeCall(context.messages)) {
        return next?.(given, context, options) as ReturnType<StreamFn>;
      }
      calls.push(
        withoutState(context.messages)
          .filter((message) => message.role === "user")
          .map((message) => withoutKept(textOf(message)).split("\n\n")[0] ?? ""),
      );
      if (next === undefined) {
        throw new Error("no model");
      }
      return next(given, context, options);
    };
    device.send({ type: "send", clientMessageId: "more", text: "And tomorrow?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Tomorrow at nine.");
    expect(calls[0]).toEqual([
      "When does the Lisbon train leave?",
      '(They reacted ❤️ to your message above.)\n(You reacted ❤️ to their earlier message: "When does the Lisbon train leave?")',
      "And tomorrow?",
    ]);
  });

  it("reacts instead of replying in a turn the person's message started, and that turn ends without a word or a notice", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo chat react --emoji 👍", "sylo chat react --emoji 🎉"] }, SILENT]));
    const device = await connect("react-instead");
    await device.open(0, 5);
    device.send({ type: "send", clientMessageId: "thanks", text: "ok thanks" });
    await device.until((frame) => frame.type === "presence" && frame.state === "idle" && presences(device).includes("thinking"));
    const frames = await device.drain();
    // A second reaction in a turn replaces the first: there is no cap of one a turn.
    expect(frames.filter((frame) => frame.type === "reaction")).toEqual([
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: "👍", from: "sylo" },
      { type: "reaction", seq: 1, at: expect.any(Number), emoji: "🎉", from: "sylo" },
    ]);
    expect(replies(device)).toEqual([]);
    expect(toolResults(scripted, 1)).toEqual([
      "Reacted: it shows on their message. Add words only if they asked or you have more to say; never mention the reaction.",
      "Reacted: it shows on their message. Add words only if they asked or you have more to say; never mention the reaction.",
    ]);
  });
});

describe("when a reaction starts no turn, end to end", () => {
  it("starts none past eight in the hour, silently, with the count read from storage, and the next turn still reads the reaction", async () => {
    const { scripted, device } = await offered("reaction-limit", [], { text: ["Looking now."] });
    await runInDurableObject(syloStub(env, "reaction-limit"), (_instance, state) => {
      state.storage.kv.put(
        "reactionTurnStarts",
        Array.from({ length: 8 }, (_, n) => Date.now() - n * MINUTE),
      );
    });
    const lines = await logged(async () => {
      device.send({ type: "reaction", seq: 2, emoji: "👍" });
      await device.until((frame) => frame.type === "reaction");
      await quiet("reaction-limit", 10_000);
    });
    expect(scripted.calls).toHaveLength(1);
    expect(await device.drain()).toEqual([expect.objectContaining({ type: "reaction" })]);
    expect(lines.filter((line) => line.includes('"reaction.no_turn"'))).toEqual([expect.stringContaining('"reason":"limit"')]);
    expect(await kept("reaction-limit", "reactionsWaiting")).toEqual([]);
    device.send({ type: "send", clientMessageId: "so", text: "So?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Looking now.");
    expect(personTexts(scripted, 1)).toEqual(["When does the Lisbon train leave?", "(They reacted 👍 to your message above.)", "So?"]);
  });

  it("starts none for a message more than a day old, a repeat of the same emoji, one taken back, or one on the person's own message", async () => {
    const { scripted, device } = await offered("reaction-none", [], SILENT);
    device.send({ type: "reaction", seq: 1, emoji: "😂" }, { type: "reaction", seq: 2 });
    await device.drain();
    expect(await kept("reaction-none", "reactionsWaiting")).toBeUndefined();
    device.send({ type: "reaction", seq: 2, emoji: "😂" });
    await device.drain();
    await quiet("reaction-none");
    expect(scripted.calls).toHaveLength(2);
    device.send({ type: "reaction", seq: 2, emoji: "😂" }, { type: "reaction", seq: 2, emoji: "😂" });
    await device.drain();
    expect(await kept("reaction-none", "reactionsWaiting")).toEqual([]);
    await quiet("reaction-none");
    expect(scripted.calls).toHaveLength(2);
    // A day later the message is old: a new emoji on it wakes the object once, which finds it stale and starts nothing.
    const lines = await logged(async () => {
      vi.setSystemTime(Date.now() + 25 * 60 * MINUTE);
      device.send({ type: "reaction", seq: 2, emoji: "🎉" });
      await device.until((frame) => frame.type === "reaction" && frame.emoji === "🎉");
      await quiet("reaction-none");
    });
    expect(scripted.calls).toHaveLength(2);
    expect(lines.filter((line) => line.includes('"reaction.no_turn"'))).toEqual([expect.stringContaining('"reason":"stale"')]);
    expect(replies(device)).toEqual([OFFER]);
  });

  it("waits while a turn runs, never steering it, and has its own turn once that one has ended", { timeout: 30_000 }, async () => {
    const holding = Promise.withResolvers<void>();
    const { scripted, device } = await offered("reaction-waits", [{ text: [`${PAST_HOLD}The one after is at 9:40.`], hold: holding.promise }, SILENT]);
    device.send({ type: "send", clientMessageId: "more", text: "And the one after?" });
    // the turn's call is open and held: its words are shown when its reply ends
    await vi.waitFor(() => expect(scripted.calls.length).toBe(2), { timeout: 15_000 });
    device.send({ type: "reaction", seq: 2, emoji: "👍" });
    await device.until((frame) => frame.type === "reaction");
    await device.drain();
    holding.resolve();
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.endsWith("The one after is at 9:40."));
    expect(scripted.calls).toHaveLength(2);
    expect(JSON.stringify(personTexts(scripted, 1))).not.toContain("reacted");
    await quiet("reaction-waits");
    expect(scripted.calls).toHaveLength(3);
    expect(personTexts(scripted, 2).at(-1)).toContain(`(They just reacted 👍 to your message: "${OFFER}"`);
    expect(replies(device)).toEqual([OFFER, `${PAST_HOLD}The one after is at 9:40.`]);
  });

  it("folds into the person's next message when they write first: one turn, which reads it, and no reaction turn after", async () => {
    const { scripted, device } = await offered("reaction-folds", [{ text: ["The 9:05."] }], { text: ["UNSCRIPTED"] });
    device.send({ type: "reaction", seq: 2, emoji: "👍" }, { type: "send", clientMessageId: "yes", text: "the morning one" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "The 9:05.");
    await quiet("reaction-folds");
    expect(scripted.calls).toHaveLength(2);
    expect(personTexts(scripted, 1)).toEqual(["When does the Lisbon train leave?", "(They reacted 👍 to your message above.)", "the morning one"]);
    expect(await kept("reaction-folds", "reactionTurnStarts")).toBeUndefined();
    expect(replies(device)).toEqual([OFFER, "The 9:05."]);
  });

  it("is not lost by a restart: the reaction waits in storage, as a seq and a time, and its turn follows", async () => {
    const { scripted, device } = await offered("reaction-restart", [{ text: ["Glad to."] }]);
    device.send({ type: "reaction", seq: 2, emoji: "👍" });
    await device.until((frame) => frame.type === "reaction");
    expect(await kept("reaction-restart", "reactionsWaiting")).toEqual([[2, expect.any(Number)]]);
    await runInDurableObject(syloStub(env, "reaction-restart"), (_instance, state) => state.abort("deploy")).catch(() => undefined);
    const again = await connect("reaction-restart");
    await again.open(2, 5);
    await quiet("reaction-restart");
    await again.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Glad to.");
    expect(scripted.calls).toHaveLength(2);
    expect(await kept("reaction-restart", "reactionsWaiting")).toEqual([]);
  });
});
