// Diagnostic traces in the per-person object (client protocol, rules 649 to 654), in workerd: a turn's trace is sealed to the team trace key alone and
// kept; a sensitive fact never reaches it; whatever takes words away deletes the traces that may quote them; off deletes them all; and a
// device's audit event is the person's, under the device the connection proved. The object is `DebugSylo` (vitest.main.ts), which has a team
// trace key where the global test bindings have none.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto, type TraceKey } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { AUDIT_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const team: TraceKey = core.createTraceKey();
// vitest.main.ts's DebugSylo reads this as it starts.
(globalThis as { debugTeamRecipient?: string }).debugTeamRecipient = encodeBase64url(team.public);
// ... and keeps traces for the accounts listed here, which are the names the tests open (a trace's account is the object's name).
const listedAccount = encodeBase64url(new Uint8Array(32).fill(7));
const unlistedAccount = encodeBase64url(new Uint8Array(32).fill(8));
const coldUnlistedAccount = encodeBase64url(new Uint8Array(32).fill(9));
(globalThis as { debugAccounts?: string }).debugAccounts =
  `${listedAccount},dbg-app-add,dbg-audit,dbg-edit-words,dbg-forget,dbg-marked-later,dbg-marked-skeleton,dbg-quoted,dbg-quoted-fact,dbg-seal,dbg-sensitive,dbg-steps,dbg-task-quoted,dbg-waiting,dbg-why-deleted,dbg-written`;
const debugging = { ...env, SYLO: (env as unknown as { SYLO_DEBUG: typeof env.SYLO }).SYLO_DEBUG };
const stubOf = (name: string): DurableObjectStub<Sylo> => debugging.SYLO.get(debugging.SYLO.idFromName(name));

function use(scripted: ScriptedModel): void {
  model.streamFn = scripted.streamFn;
}

async function open(
  name: string,
  minor = SERVER_MINOR,
): Promise<{ readonly device: Device; readonly debug: { readonly account: string }; readonly store: string }> {
  const device = await connect(name, debugging);
  const sync = await device.open(0, minor);
  const sources = sync.find((frame) => frame.type === "sources");
  return { device, debug: { account: name }, store: sources?.type === "sources" ? sources.store : "" };
}

const isReply = (text: string) => (frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(text);

interface Opened {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
}

/** Every trace the team's read answers for `name`, opened with the team key, oldest first. */
async function traces(name: string, account: string): Promise<{ readonly opened: Opened[]; readonly raw: string[] }> {
  const read = await stubOf(name).debugTraces(name, 0);
  if (read === "refused") {
    throw new Error("the read was refused");
  }
  const opened = read.traces.map((each) => {
    const result = team.open({ account, id: each.id, envelope: decodeBase64url(each.sealed) ?? new Uint8Array() });
    if (!result.ok) {
      throw new Error(`a trace didn't open: ${result.code}`);
    }
    return { id: each.id, kind: each.kind, text: new TextDecoder().decode(result.plaintext) };
  });
  return { opened, raw: read.traces.map((each) => each.sealed) };
}

async function turn(device: Device, scripted: ScriptedModel, words: string, reply: string): Promise<void> {
  use(scripted);
  device.send({ type: "send", clientMessageId: `msg-${device.arrivals.length}-${words.length}`, text: words });
  await device.until(isReply(reply), WAIT_MS);
}

/** The turn traces kept for `name`, opened: a full one, or a skeleton (the name of each command and how it ended, no message) that work given a message which may quote a sensitive fact keeps. */
async function keptTurns(name: string, account: string): Promise<{ readonly full: Opened[]; readonly skeletons: Opened[]; readonly text: string }> {
  const turns = (await traces(name, account)).opened.filter((each) => each.kind === "turn");
  const isSkeleton = (each: Opened) => (JSON.parse(each.text) as { skeleton?: boolean }).skeleton === true;
  return { full: turns.filter((each) => !isSkeleton(each)), skeletons: turns.filter(isSkeleton), text: turns.map((each) => each.text).join("") };
}

async function keptCount(name: string): Promise<number> {
  return runInDurableObject(stubOf(name), (_instance, state) =>
    Number(state.storage.sql.exec("SELECT count(*) AS n FROM debug_traces WHERE kind <> 'event'").one().n),
  );
}

describe("debug mode in your Sylo", { timeout: 30_000 }, () => {
  it("seals each turn to the team key: only the team opens it, and the words are in no stored byte", async () => {
    const { device, debug } = await open("dbg-seal");
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note add --text "Soju is the plum kind"'] }, { text: ["Noted it."] }]),
      "I prefer soju, the plum kind",
      "Noted it.",
    );
    await vi.waitFor(async () => expect(await keptCount("dbg-seal")).toBe(1), { timeout: WAIT_MS });
    // The note the turn added is also an event of the audit trail (rule 654), kept beside the turn's trace: metadata only.
    const { opened: all } = await traces("dbg-seal", debug.account);
    const opened = all.filter((each) => each.kind !== "event");
    expect(opened).toHaveLength(1);
    expect(all.filter((each) => each.kind === "event").every((each) => !each.text.includes("soju"))).toBe(true);
    const [trace] = opened;
    expect(trace?.kind).toBe("turn");
    const text = JSON.parse(trace?.text ?? "{}") as { messages: unknown[]; commands: { action?: string }[] };
    expect(trace?.text).toContain("I prefer soju, the plum kind");
    expect(trace?.text).toContain("sylo note add");
    expect(text.commands.length).toBeGreaterThan(0);
    // What the object keeps is ciphertext: neither the person's words nor the command's are in any byte of the table.
    const stored = await runInDurableObject(stubOf("dbg-seal"), (_instance, state) =>
      state.storage.sql
        .exec<{ sealed: ArrayBuffer }>("SELECT sealed FROM debug_traces")
        .toArray()
        .map((row) => new TextDecoder("latin1").decode(new Uint8Array(row.sealed))),
    );
    expect(stored.join("")).not.toContain("soju");
    // Under another account's name it doesn't open: the trace is bound to whose it is.
    const read = await stubOf("dbg-seal").debugTraces("dbg-seal", 0);
    const first = read === "refused" ? undefined : read.traces[0];
    expect(team.open({ account: "someone-else", id: first?.id ?? "", envelope: decodeBase64url(first?.sealed ?? "") ?? new Uint8Array() }).ok).toBe(false);
  });

  it("keeps a sensitive fact out of the trace, from the result that read it", async () => {
    const { device, debug } = await open("dbg-sensitive");
    device.send({ type: "note_add", opId: "s-1", text: "Passport number is X1234567", sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "s-1", WAIT_MS);
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note search --query "passport"'] }, { text: ["Your passport number is X1234567."] }]),
      "What is my passport number?",
      "X1234567",
    );
    await vi.waitFor(async () => expect(await keptCount("dbg-sensitive")).toBe(1), { timeout: WAIT_MS });
    const { opened } = await traces("dbg-sensitive", debug.account);
    const text = opened[0]?.text ?? "";
    expect(text).toContain("What is my passport number?");
    expect(text).toContain("[sensitive fact, not kept]");
    expect(text).not.toContain("X1234567");
    // The conversation itself is untouched: the person still reads their answer.
    expect(device.arrivals.some(({ frame }) => isReply("X1234567")(frame))).toBe(true);
  });

  it("deletes the traces that may quote a note, a thread or a fact newly made sensitive when it goes", async () => {
    const { device, store } = await open("dbg-forget");
    const again = async (words: string): Promise<void> => {
      await turn(device, scriptedModel([{ text: [`Heard: ${words}.`] }]), words, `Heard: ${words}.`);
      await vi.waitFor(async () => expect(await keptCount("dbg-forget")).toBeGreaterThan(0), { timeout: WAIT_MS });
    };
    // A note removed.
    device.send({ type: "note_add", opId: "f-1", text: "Dentist on Friday" });
    await device.until((frame) => frame.type === "note" && frame.note === 1, WAIT_MS);
    await again("first words");
    device.send({ type: "notes_remove", opId: "f-2", store, notes: [{ note: 1, version: 1 }] });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "f-2", WAIT_MS);
    expect(await keptCount("dbg-forget")).toBe(0);
    // A thread erased.
    await again("second words");
    device.send({ type: "erase_thread", thread: "side-1" });
    await vi.waitFor(async () => expect(await keptCount("dbg-forget")).toBe(0), { timeout: WAIT_MS });
    // A fact newly marked sensitive.
    device.send({ type: "note_add", opId: "f-3", text: "Locker code is on the fridge" });
    await device.until((frame) => frame.type === "note" && frame.note === 2, WAIT_MS);
    await again("third words");
    device.send({ type: "note_edit", opId: "f-4", store, note: 2, version: 1, sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "f-4", WAIT_MS);
    expect(await keptCount("dbg-forget")).toBe(0);
  });

  it("logs content_deleted for a turn that was running when words went", async () => {
    const lines = vi.spyOn(console, "log");
    const { device, store } = await open("dbg-why-deleted");
    device.send({ type: "note_add", opId: "d-1", text: "Dentist on Friday" });
    await device.until((frame) => frame.type === "note" && frame.note === 1, WAIT_MS);
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The turn is held open at its end while the note it may quote is removed.
    use(scriptedModel([{ text: ["Held words."], hold }]));
    device.send({ type: "send", clientMessageId: "msg-held", text: "held words" });
    // Not before the turn has begun: its words must be removed while it runs.
    await device.until((frame) => frame.type === "presence" && frame.state === "thinking", WAIT_MS);
    device.send({ type: "notes_remove", opId: "d-2", store, notes: [{ note: 1, version: 1 }] });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "d-2", WAIT_MS);
    release();
    const dropped = (): { reason?: string }[] =>
      lines.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.includes('"event":"debug.dropped"'))
        .map((line) => JSON.parse(line) as { reason?: string });
    await vi.waitFor(() => expect(dropped().map((each) => each.reason)).toContain("content_deleted"), { timeout: WAIT_MS });
  });

  it("keeps no skeleton for work that touched a sensitive fact and began before a deletion: the deletion wins (rule 649)", async () => {
    const lines = vi.spyOn(console, "log");
    const { device, store } = await open("dbg-why-deleted");
    device.send({ type: "note_add", opId: "k-1", text: "Pharmacy on Monday" });
    const added = await device.until((frame) => frame.type === "note" && frame.text === "Pharmacy on Monday", WAIT_MS);
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    use(scriptedModel([{ commands: ['sylo note add --text "Safe combination is ibis-0417" --sensitive'] }, { text: ["Held words."], hold }]));
    device.send({ type: "send", clientMessageId: "msg-skeleton", text: "remember the safe combination is ibis-0417, keep it private" });
    await device.until((frame) => frame.type === "presence" && frame.state === "thinking", WAIT_MS);
    device.send({ type: "notes_remove", opId: "k-2", store, notes: [{ note: added.frame.type === "note" ? added.frame.note : 0, version: 1 }] });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "k-2", WAIT_MS);
    release();
    await device.until(isReply("Held words."), WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const events = (): string[] => lines.mock.calls.map((call) => String(call[0])).filter((line) => /"event":"debug\.(dropped|trace)"/u.test(line));
    await vi.waitFor(() => expect(events().some((line) => line.includes("debug.dropped"))).toBe(true), { timeout: WAIT_MS });
    expect(events().filter((line) => line.includes('"skeleton":true'))).toEqual([]);
    expect(await keptCount("dbg-why-deleted")).toBe(0);
  });

  it("keeps the command skeleton of a later turn in a conversation marked sensitive: the reason's code, and no words (rule 649)", async () => {
    const lines = vi.spyOn(console, "log");
    const { device, debug, store } = await open("dbg-marked-skeleton");
    device.send({ type: "note_add", opId: "ms-1", text: "Locker code is on the fridge" });
    await device.until((frame) => frame.type === "note" && frame.note === 1, WAIT_MS);
    await turn(device, scriptedModel([{ text: ["Heard: first words."] }]), "first words", "Heard: first words.");
    await vi.waitFor(async () => expect(await keptCount("dbg-marked-skeleton")).toBe(1), { timeout: WAIT_MS });
    // Marking the fact sensitive deletes the trace kept before and marks the conversation as it stands: the next turn is given words that may quote it.
    device.send({ type: "note_edit", opId: "ms-2", store, note: 1, version: 1, sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "ms-2", WAIT_MS);
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note add --text "Soju is the plum kind"'] }, { text: ["Noted the soju."] }]),
      "I like plum soju",
      "Noted the soju.",
    );
    const kept = async (): Promise<Opened[]> => (await traces("dbg-marked-skeleton", debug.account)).opened.filter((each) => each.kind !== "event");
    await vi.waitFor(async () => expect(await kept()).toHaveLength(1), { timeout: WAIT_MS });
    const [trace] = await kept();
    const skeleton = JSON.parse(trace?.text ?? "{}") as {
      skeleton?: boolean;
      reason?: string;
      notice?: string;
      messages: unknown[];
      stepLog: unknown[];
      commands: { action?: string; outcome: string }[];
    };
    expect(trace?.kind).toBe("turn");
    expect(skeleton.skeleton).toBe(true);
    // The loop reads the history floor a fact turned sensitive leaves as private work shown to the turn, so the reason is the work's own.
    expect(skeleton.reason).toBe("sensitive_work");
    expect(skeleton.commands.map((each) => `${each.action}:${each.outcome}`)).toEqual(["note add:ran"]);
    // No message, no line the model typed, no notice: nothing the person or the model said.
    expect(skeleton.messages).toEqual([]);
    expect(skeleton.stepLog).toEqual([]);
    expect(skeleton.notice).toBeUndefined();
    expect(trace?.text).not.toMatch(/soju|plum|first words|fridge|locker/iu);
    // Why the full trace was left out, for an owner who reads no turns: a code, never a word (rule 653).
    const dropped = lines.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"debug.dropped"'));
    expect(dropped.map((line) => JSON.parse(line))).toEqual([{ event: "debug.dropped", kind: "turn", reason: "sensitive_work" }]);
  });

  it("keeps the command skeleton of a turn whose own text quotes a sensitive fact: the reason's code, and no words (rule 649)", async () => {
    const lines = vi.spyOn(console, "log");
    const { device, debug } = await open("dbg-quoted-fact");
    // Kept sensitive before anything was said, so the conversation is not marked; the turn reads no note, and only the person's words quote the fact.
    device.send({ type: "note_add", opId: "qf-1", text: "Passport number is X1234567", sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "qf-1", WAIT_MS);
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note add --text "Soju is the plum kind"'] }, { text: ["Noted the soju."] }]),
      // Two sentences: the soju note rests on its own, so the writer's no-passport-number check does not refuse it and the turn ends with its one reply.
      "my passport is X1234567. I like plum soju",
      "Noted the soju.",
    );
    const kept = async (): Promise<Opened[]> => (await traces("dbg-quoted-fact", debug.account)).opened.filter((each) => each.kind !== "event");
    await vi.waitFor(async () => expect(await kept()).toHaveLength(1), { timeout: WAIT_MS });
    const [trace] = await kept();
    const skeleton = JSON.parse(trace?.text ?? "{}") as {
      skeleton?: boolean;
      reason?: string;
      notice?: string;
      messages: unknown[];
      stepLog: unknown[];
      commands: { action?: string; outcome: string }[];
    };
    expect(trace?.kind).toBe("turn");
    expect(skeleton.skeleton).toBe(true);
    expect(skeleton.reason).toBe("quotes_sensitive_fact");
    expect(skeleton.commands.map((each) => `${each.action}:${each.outcome}`)).toEqual(["note add:ran"]);
    expect(skeleton.messages).toEqual([]);
    expect(skeleton.stepLog).toEqual([]);
    expect(skeleton.notice).toBeUndefined();
    expect(trace?.text).not.toMatch(/X1234567|passport|soju|plum/iu);
    const dropped = lines.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"event":"debug.dropped"'));
    expect(dropped.map((line) => JSON.parse(line))).toEqual([{ event: "debug.dropped", kind: "turn", reason: "quotes_sensitive_fact" }]);
  });

  it("lists each model call with the line typed and the words a failure gave back", async () => {
    const { device, debug } = await open("dbg-steps");
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note add --text "Likes soju" --nope'] }, { text: ["That did not work."] }]),
      "remember I like soju",
      "That did not work.",
    );
    await vi.waitFor(async () => expect(await keptCount("dbg-steps")).toBe(1), { timeout: WAIT_MS });
    const { opened } = await traces("dbg-steps", debug.account);
    const trace = JSON.parse(opened[0]?.text ?? "{}") as { stepLog: { calls: { line: string; failed?: boolean; seen?: string }[] }[] };
    const [first] = trace.stepLog;
    expect(first?.calls[0]?.line).toContain("--nope");
    expect(first?.calls[0]?.failed).toBe(true);
    expect(first?.calls[0]?.seen?.length).toBeGreaterThan(0);
  });

  it("keeps no trace of a turn that wrote a sensitive fact, nor of a task a turn that read one started", async () => {
    const { device, debug } = await open("dbg-written");
    await turn(device, scriptedModel([{ text: ["Plain."] }]), "a plain hello", "Plain.");
    await vi.waitFor(async () => expect(await keptCount("dbg-written")).toBe(1), { timeout: WAIT_MS });
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note add --text "Safe combination is ibis-0417" --sensitive'] }, { text: ["Kept it private."] }]),
      "remember the safe combination is ibis-0417, keep it private",
      "Kept it private.",
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    await new Promise((resolve) => setTimeout(resolve, 500));
    // A fact newly marked sensitive deletes every trace kept before it, and this turn keeps only its command skeleton: the plain hello's trace is gone.
    const left = (await traces("dbg-written", debug.account)).opened;
    const [skeleton, ...rest] = left
      .filter((each) => each.kind !== "event")
      .map((each) => JSON.parse(each.text) as { skeleton?: boolean; messages: unknown[]; commands: { action?: string; outcome: string }[] });
    expect(rest).toEqual([]);
    // The skeleton is each command's name and how it ended, with no message of the turn at all.
    expect(skeleton?.skeleton).toBe(true);
    expect(skeleton?.messages).toEqual([]);
    expect(skeleton?.commands.map((each) => `${each.action}:${each.outcome}`)).toEqual(["note add:ran"]);
    expect(left.map((each) => each.text).join("")).not.toMatch(/Kept it private|safe combination/iu);
    expect(left.map((each) => each.text).join("")).not.toContain("ibis-0417");
    // A turn that read it and started a task: neither trace is kept, and nothing of the fact is in any.
    const conversation = scriptedModel([
      { commands: ['sylo note search --query "safe"', "sylo task start --title 'Safe' --brief 'Look up the safe'"] },
      { text: ["On it."] },
    ]);
    const task = scriptedModel([{ text: ["Done: noted."] }]);
    model.streamFn = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: "read-1", text: "what opens the safe? Start a task on it" });
    await device.until(isReply("On it."), WAIT_MS);
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = (await traces("dbg-written", debug.account)).opened;
    expect(all.map((each) => each.text).join("")).not.toContain("ibis-0417");
    expect(all.filter((each) => each.kind === "run").every((each) => JSON.parse(each.text).skeleton === true)).toBe(true);
    // The turn after the sensitive write is given its reply to read, so it keeps no more than its skeleton either.
    expect(all.filter((each) => each.kind === "turn").every((each) => JSON.parse(each.text).skeleton === true)).toBe(true);
  });

  it("keeps no trace of a later turn that is given a reply which may quote a sensitive fact", async () => {
    const { device, debug } = await open("dbg-quoted");
    device.send({ type: "note_add", opId: "q-1", text: "Passport number is X1234567", sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "q-1", WAIT_MS);
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note search --query "passport"'] }, { text: ["Your passport number is X1234567."] }]),
      "What is my passport number?",
      "X1234567",
    );
    // The next turn runs no command: its reply repeats what the earlier one said, which the model was given to read.
    await turn(device, scriptedModel([{ text: ["Again: it is X1234567."] }]), "say it again please", "Again: it is");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = (await traces("dbg-quoted", debug.account)).opened;
    expect(all.map((each) => each.text).join("")).not.toContain("X1234567");
    // The first turn is the one trace of a whole turn; the later one, shown a reply that may quote the fact, keeps no message at all: it is sensitive work and
    // leaves its skeleton.
    const turns = await keptTurns("dbg-quoted", debug.account);
    expect(turns.full).toHaveLength(1);
    expect(turns.skeletons).toHaveLength(1);
    expect(turns.skeletons.every((each) => (JSON.parse(each.text) as { messages: unknown[] }).messages.length === 0)).toBe(true);
    expect(turns.skeletons.map((each) => each.text).join("")).not.toMatch(/again please|Again: it is/iu);
    // The mark outlives the object's memory: it is in storage, as a number alone.
    const kept = await runInDurableObject(stubOf("dbg-quoted"), (_instance, state) => state.storage.kv.get("debug_mode.tainted"));
    // The later turn's reply is marked as well: that turn is sensitive work, which marks what it posts.
    expect(kept).toHaveLength(2);
    expect((kept as unknown[]).every((seq) => typeof seq === "number")).toBe(true);
  });

  it("keeps no trace of a turn given the question of a waiting task that read a sensitive fact, however long the task waits", async () => {
    const { device, debug } = await open("dbg-waiting");
    device.send({ type: "note_add", opId: "w-1", text: "Passport number is X1234567", sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "w-1", WAIT_MS);
    const conversation = scriptedModel([
      { commands: ["sylo task start --title 'Visa' --brief 'Do my visa form using my passport from my notes'"] },
      { text: ["On it."] },
    ]);
    const task = scriptedModel([
      { commands: ['sylo note search --query "passport"'] },
      { commands: ['sylo task ask --question "Is X1234567 still your current passport number?"'] },
      { text: ["Visa form done."] },
    ]);
    model.streamFn = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: "wait-1", text: "do my visa form" });
    await device.until(isReply("On it."), WAIT_MS);
    await device.until((frame) => frame.type === "presence" && frame.state === "needs-you", WAIT_MS);
    // A day and an hour pass while the task waits: the clock of its open mark moves back, as time passing would make it.
    await runInDurableObject(stubOf("dbg-waiting"), (_instance, state) => {
      const marks = state.storage.kv.get("debug_mode.open") as [string, number][];
      state.storage.kv.put(
        "debug_mode.open",
        marks.map(([id, at]) => [id, at - 25 * 60 * 60 * 1000]),
      );
    });
    model.streamFn = splitModel(
      scriptedModel([{ text: ["Morning! Your visa task still waits on whether X1234567 is current."] }]),
      scriptedModel([{ text: ["Visa form done."] }]),
    );
    device.send({ type: "send", clientMessageId: "wait-2", text: "what is the weather like today?" });
    await device.until(isReply("Morning!"), WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = (await traces("dbg-waiting", debug.account)).opened;
    expect(all.map((each) => each.text).join("")).not.toContain("X1234567");
  });

  it("keeps no trace of a turn that is given a reply quoting a fact the person marked sensitive afterwards", async () => {
    const { device, debug, store } = await open("dbg-marked-later");
    device.send({ type: "note_add", opId: "m-1", text: "Favourite colour is ZEBRAPLUM" });
    await device.until((frame) => frame.type === "note" && frame.note === 1, WAIT_MS);
    await turn(device, scriptedModel([{ text: ["Your favourite colour is ZEBRAPLUM."] }]), "what is my favourite colour?", "ZEBRAPLUM");
    device.send({ type: "note_edit", opId: "m-2", store, note: 1, version: 1, sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "m-2", WAIT_MS);
    await turn(device, scriptedModel([{ text: ["Earlier I said ZEBRAPLUM."] }]), "remind me what you said earlier", "Earlier I said");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = (await traces("dbg-marked-later", debug.account)).opened;
    expect(all.map((each) => each.text).join("")).not.toContain("ZEBRAPLUM");
  });

  it("deletes the traces kept before, and keeps none after, when the person adds a sensitive note on the app", async () => {
    const { device, debug } = await open("dbg-app-add");
    await turn(device, scriptedModel([{ text: ["Noted: passport X1234567."] }, { text: [] }]), "my passport is X1234567", "Noted: passport");
    await vi.waitFor(async () => expect(await keptCount("dbg-app-add")).toBe(1), { timeout: WAIT_MS });
    device.send({ type: "note_add", opId: "aa-1", text: "Passport number is X1234567", sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "aa-1", WAIT_MS);
    await turn(device, scriptedModel([{ text: ["It is X1234567."] }]), "what was it again?", "It is X1234567.");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = (await traces("dbg-app-add", debug.account)).opened;
    expect(all.map((each) => each.text).join("")).not.toContain("X1234567");
  });

  it("keeps no trace of a turn once a sensitive note's text is changed to words said in plain", async () => {
    const { device, debug, store } = await open("dbg-edit-words");
    device.send({ type: "note_add", opId: "ew-1", text: "Locker code is on the fridge", sensitive: true });
    await device.until((frame) => frame.type === "note" && frame.note === 1, WAIT_MS);
    await turn(device, scriptedModel([{ text: ["Noted: NEWCODE2222."] }, { text: [] }]), "the locker code is NEWCODE2222 now", "Noted: NEWCODE2222.");
    device.send({ type: "note_edit", opId: "ew-2", store, note: 1, version: 1, text: "Locker code is NEWCODE2222" });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "ew-2", WAIT_MS);
    await turn(device, scriptedModel([{ text: ["It is NEWCODE2222."] }]), "what is the locker code?", "It is NEWCODE2222.");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = (await traces("dbg-edit-words", debug.account)).opened;
    expect(all.map((each) => each.text).join("")).not.toContain("NEWCODE2222");
  });

  it("keeps no trace of a task started from a conversation that may quote a sensitive fact", async () => {
    const { device, debug } = await open("dbg-task-quoted");
    device.send({ type: "note_add", opId: "t-1", text: "Passport number is X1234567", sensitive: true });
    await device.until((frame) => frame.type === "note_result" && frame.opId === "t-1", WAIT_MS);
    await turn(
      device,
      scriptedModel([{ commands: ['sylo note search --query "passport"'] }, { text: ["Your passport number is X1234567."] }]),
      "What is my passport number?",
      "X1234567",
    );
    const conversation = scriptedModel([
      { commands: ["sylo task start --title 'Visa' --brief 'Fill the visa form with passport X1234567'"] },
      { text: ["Started."] },
    ]);
    const task = scriptedModel([{ text: ["Done: filled."] }]);
    model.streamFn = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: "visa-1", text: "fill the visa form with it" });
    await device.until(isReply("Started."), WAIT_MS);
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const all = (await traces("dbg-task-quoted", debug.account)).opened;
    expect(all.map((each) => each.text).join("")).not.toContain("X1234567");
    expect(all.filter((each) => each.kind === "run").every((each) => JSON.parse(each.text).skeleton === true)).toBe(true);
  });

  it("keeps a trace of a task, with its steps", async () => {
    // The object of the model-call test above: its turn kept a plain trace, so a task here is traced as on a fresh one (the list holds 16 accounts at most).
    const { device, debug } = await open("dbg-steps");
    const conversation = scriptedModel([{ commands: ["sylo task start --title 'Lunch' --brief 'Plan lunch'"] }, { text: ["On it."] }]);
    const task = scriptedModel([{ text: ["Lunch is planned."] }]);
    model.streamFn = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: "run-1", text: "plan lunch" });
    await device.until(isReply("On it."), WAIT_MS);
    await device.until((frame) => frame.type === "run_end", WAIT_MS);
    await vi.waitFor(async () => expect((await traces("dbg-steps", debug.account)).opened.some((each) => each.kind === "run")).toBe(true), {
      timeout: WAIT_MS,
    });
    const run = (await traces("dbg-steps", debug.account)).opened.find((each) => each.kind === "run");
    expect(run?.text).toContain("Plan lunch");
    expect(JSON.parse(run?.text ?? "{}").stepLog.length).toBeGreaterThan(0);
  });

  it("takes a device's audit event as the person's, whatever it says, under no device id of its own saying", async () => {
    const { device, debug } = await open("dbg-audit", AUDIT_MINOR);
    device.send({
      type: "audit_event",
      event: {
        at: Date.now(),
        actor: "sylo",
        action: "vault.add",
        kind: "login",
        item: "item-1",
        site: "example.com",
        device: "forged-device",
        outcome: "done",
      },
    });
    await vi.waitFor(
      async () => {
        const { opened } = await traces("dbg-audit", debug.account);
        expect(opened.filter((each) => each.kind === "event")).toHaveLength(1);
      },
      { timeout: WAIT_MS },
    );
    const { opened } = await traces("dbg-audit", debug.account);
    const event = (JSON.parse(opened[0]?.text ?? "{}") as { event: Record<string, unknown> }).event;
    expect(event).toMatchObject({ actor: "person", action: "vault.add" });
    // Which logins a person has is theirs: the team's copy of a vault event names no site.
    expect(event.site).toBeUndefined();
    expect(event.device).not.toBe("forged-device");
  });

  it("answers each routine's codes, counts and times beside the traces, with no word of the person's", async () => {
    // The listed account's own object, set up as the test below it does: an object that has been connected holds its name.
    const name = `${listedAccount}.main`;
    await runInDurableObject(stubOf(name), (_instance, state) => {
      state.storage.kv.put("userId", name);
      state.storage.kv.put("routine.unseen.r1", 3);
      // a routine with nothing recorded but a count against it is still told
      state.storage.kv.put("routine.unseen.r2", 4);
      state.storage.kv.put("routine.diag.r1", {
        outcomes: [
          { code: "ran", at: 100 },
          { code: "unseen", at: 200 },
        ],
        retry: { why: "unanswered", tries: 2, at: 150 },
        edgeFailures: 1,
      });
    });
    await abortAllDurableObjects();
    const { opened } = await traces(name, listedAccount);
    const routines = opened.find((each) => each.id === "routine-state");
    expect(routines?.kind).toBe("event");
    // What the next test expects of this object: nothing kept.
    await runInDurableObject(stubOf(name), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM debug_traces");
      for (const [key] of [...state.storage.kv.list({ prefix: "routine." })]) {
        state.storage.kv.delete(key);
      }
    });
    expect(JSON.parse(routines?.text ?? "{}")).toEqual({
      v: 1,
      kind: "routine_state",
      routines: [
        {
          routine: "r1",
          lastCode: "unseen",
          lastAt: 200,
          lastRetry: "unanswered",
          tries: 2,
          retryAt: 150,
          edgeFailures: 1,
          unseen: 3,
          outcomes: [
            { code: "ran", at: 100 },
            { code: "unseen", at: 200 },
          ],
        },
        { routine: "r2", edgeFailures: 0, unseen: 4, outcomes: [] },
      ],
    });
  });

  it("keeps traces for an account's Sylo, named <account>.main, by the account's id alone, and for no other account's", async () => {
    // An object that has been connected holds its name; the account it traces for is the id in it, which the core seals under (rule 145).
    for (const account of [listedAccount, unlistedAccount]) {
      await runInDurableObject(stubOf(`${account}.main`), (_instance, state) => {
        state.storage.kv.put("userId", `${account}.main`);
      });
    }
    await abortAllDurableObjects();
    const listed = await stubOf(`${listedAccount}.main`).debugTraces(`${listedAccount}.main`, 0);
    expect(listed).toEqual({ traces: [], more: false });
    expect(await stubOf(`${unlistedAccount}.main`).debugTraces(`${unlistedAccount}.main`, 0)).toBe("refused");
  });

  it("answers the first read of a listed account's Sylo that holds no name, and still refuses an unlisted one's", async () => {
    // The object holds no name (never connected, or its stored name is gone): the read takes the one that hashes to its own id, as a connection does.
    await runInDurableObject(stubOf(`${listedAccount}.main`), (_instance, state) => {
      state.storage.kv.delete("userId");
    });
    await abortAllDurableObjects();
    const listed = await stubOf(`${listedAccount}.main`).debugTraces(`${listedAccount}.main`, 0);
    expect(listed).not.toBe("refused");
    expect(listed).toMatchObject({ traces: expect.any(Array) });
    // A name that is not the object's own is refused, and never taken as the object's.
    expect(await stubOf(`${coldUnlistedAccount}.main`).debugTraces(`${listedAccount}.main`, 0)).toBe("refused");
    await runInDurableObject(stubOf(`${coldUnlistedAccount}.main`), (_instance, state) => {
      expect(state.storage.kv.get("userId")).toBeUndefined();
    });
    expect(await stubOf(`${coldUnlistedAccount}.main`).debugTraces(`${coldUnlistedAccount}.main`, 0)).toBe("refused");
  });

  it("refuses a payment frame naming a request it never held with invalid_frame (client protocol, rule 658)", async () => {
    const { device } = await open("dbg-pay-frame", AUDIT_MINOR);
    device.send({ type: "pay_decline", requestId: "pay-1" });
    const refused = await device.until((frame) => frame.type === "error" && frame.code === "invalid_frame", WAIT_MS);
    expect(refused.frame).toMatchObject({ type: "error", code: "invalid_frame" });
  });
});
