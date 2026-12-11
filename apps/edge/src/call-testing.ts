// The tests' way to place a real call through a person's Sylo, end to end in workerd, against the fake line (phone/fake-telnyx.ts): a person
// whose Sylo places calls (vitest.main.ts, `CallsSylo`), their device, the line's routes in front of it, its webhooks and its turns as the line's
// assistant would send them, and a scripted model for the call's turns. Test-only: nothing in the Worker imports it.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { newModelEventStream } from "@sylo/loop/agent-run";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { CallFrame, CallLineFrame } from "@sylo/protocol/client/call";
import type { ApprovalCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { expect, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import type { AssistantMessage, AssistantMessageEvent, Message } from "./model/contract.ts";
import { FAKE_LLM_SECRET, FakeTelnyx } from "./phone/fake-telnyx.ts";
import { phoneRoute } from "./phone/routes.ts";
import { TELNYX_API } from "./phone/telnyx.ts";
import { syloPhoneDesk } from "./phone-desk.ts";
import { syloStub } from "./sylo.ts";
import type { SyloEnv } from "./sylo-env.ts";
import { TEST_BACKEND_URL, type TestBackend, type TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import type { CallModel } from "./turn-host.ts";

/** The tests' Sylos that place calls: the `SYLO_CALLS` namespace as their own `SYLO`, as `CallsSylo` takes it. */
export const calling = Object.freeze({ ...env, SYLO: (env as unknown as { SYLO_CALLS: typeof env.SYLO }).SYLO_CALLS, SYLO_ENV: "local" }) as unknown as SyloEnv;

/** The business the tests call: a fixed line the fake's lookup knows, in Los Angeles. */
export const BELLA = Object.freeze({ to: "+1 415 200 0100", e164: "+14152000100", name: "Bella Pasta" });

/** Another business, in Chicago: a fixed line the fake's lookup knows too. */
export const ACME = Object.freeze({ to: "+1 312 200 0142", e164: "+13122000142", name: "Acme Power" });

/**
 * A time the tests run at, in calling hours where the business is (noon in Los Angeles) and days after the real clock, so the alarms the Sylo
 * asks for never come due by themselves: each test drives the alarm when it means to. Date alone is faked, and moves on with the real clock.
 */
export function atCallingHours(): void {
  const day = 24 * 60 * 60_000;
  const ahead = Math.floor(Date.now() / day + 3) * day + 19 * 60 * 60_000;
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(ahead);
}

/** Moves the faked clock on by `ms`. */
export function later(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

/** A reply of the call's model: words streamed one delta per event, then the tools it calls; or a stall or a failure. */
export interface CallReply {
  readonly text?: readonly string[];
  readonly tools?: readonly { readonly name: string; readonly arguments?: Record<string, unknown> }[];
  /** Waits for this before its first word. */
  readonly hold?: Promise<void>;
  /** Streams `text`, then says nothing more until the call is aborted. */
  readonly stall?: true;
  /** Streams `text`, then fails. */
  readonly fail?: true;
}

export interface ScriptedCall {
  readonly fn: CallModel;
  /** The transcripts each call got, oldest first. */
  readonly calls: (readonly Message[])[];
}

/** The call's model, answering each turn with the next reply in `replies`, or a short line once they run out. */
export function scriptedCall(replies: readonly CallReply[]): ScriptedCall {
  const calls: (readonly Message[])[] = [];
  const fn: CallModel = (messages, { signal }) => {
    calls.push(messages);
    const stream = newModelEventStream();
    void playCall(stream, replies[calls.length - 1] ?? { text: ["Okay."] }, signal);
    return stream as unknown as ReturnType<CallModel>;
  };
  return { fn, calls };
}

async function playCall(stream: ReturnType<typeof newModelEventStream>, reply: CallReply, signal: AbortSignal): Promise<void> {
  const message: AssistantMessage = {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "scripted",
    model: "scripted",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: (reply.tools ?? []).length > 0 ? "toolUse" : "stop",
    timestamp: Date.now(),
  };
  const push = (event: AssistantMessageEvent): void => (stream as unknown as { push(event: AssistantMessageEvent): void }).push(event);
  const aborted = (): void => {
    push({ type: "error", reason: "aborted", error: { ...message, stopReason: "aborted", errorMessage: "aborted" } });
    stream.end();
  };
  await reply.hold;
  if (signal.aborted) {
    aborted();
    return;
  }
  push({ type: "start", partial: message });
  let text = "";
  for (const delta of reply.text ?? []) {
    text += delta;
    message.content = [{ type: "text", text }];
    push({ type: "text_delta", contentIndex: 0, delta, partial: message });
    await Promise.resolve();
  }
  if (reply.stall === true) {
    await new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
      }
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    aborted();
    return;
  }
  if (reply.fail === true) {
    push({ type: "error", reason: "error", error: { ...message, stopReason: "error", errorMessage: "scripted failure" } });
    stream.end();
    return;
  }
  for (const [index, tool] of (reply.tools ?? []).entries()) {
    const toolCall = { type: "toolCall" as const, id: `tool-${index}`, name: tool.name, arguments: (tool.arguments ?? {}) as never };
    message.content = [...message.content, toolCall];
    push({ type: "toolcall_end", contentIndex: message.content.length - 1, toolCall, partial: message });
  }
  push({ type: "done", reason: (reply.tools ?? []).length > 0 ? "toolUse" : "stop", message });
  stream.end();
}

/** A person whose Sylo places calls, their device holding a session, the fake line, and the line's routes in front of their Sylo. */
export interface Caller {
  readonly person: TestPerson;
  readonly device: Device;
  readonly fake: FakeTelnyx;
  readonly backend: TestBackend;
  /** Sends a request to the edge's phone routes, as the line does. */
  phone(request: Request): Promise<Response>;
}

/** The fetch of every test Sylo: the tests' backend, the fake line, else `real`, the Worker's own (each test file puts it in place). */
export function fetchVia(backend: TestBackend, fake: FakeTelnyx, real: typeof fetch): typeof fetch {
  return (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TELNYX_API}/`)) {
      return fake.fetch(url, init ?? {});
    }
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  };
}

/** The person's autonomy level, set from their device as their own setting (a call opens its card only at Conservative). */
export async function setLevel(device: Device, level: "conservative" | "proactive" | "transcendence"): Promise<void> {
  const autonomy = device.arrivals.map(({ frame }) => frame).findLast((frame) => frame.type === "autonomy");
  if (autonomy?.type !== "autonomy") {
    throw new Error("no autonomy in the sync");
  }
  const opId = `level-${level}`;
  device.send({ type: "autonomy_set", opId, level, version: autonomy.version, store: autonomy.store });
  await device.until((frame) => frame.type === "autonomy_result" && frame.opId === opId, 8000);
}

/**
 * A person, their Sylo begun long enough ago for approvals, and a device of `minor` holding a session for it, with `fetchVia` in place.
 * With `level` the person's autonomy level is set first; left out, it is the default (Proactive).
 */
export async function caller(options: {
  readonly person: TestPerson;
  readonly fake: FakeTelnyx;
  readonly backend: TestBackend;
  readonly minor?: number;
  readonly level?: "conservative" | "proactive" | "transcendence";
}): Promise<Caller> {
  const { person, fake, backend } = options;
  fake.lookups.set(BELLA.e164, { lineType: "fixed line" });
  fake.lookups.set(ACME.e164, { lineType: "fixed line" });
  const device = await connect(person.name, calling);
  const frames = await device.open(0, options.minor ?? 74);
  const activationKey = activationKeyOf(frames);
  await runInDurableObject(syloStub(calling, person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
  });
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  if (options.level !== undefined) {
    await setLevel(device, options.level);
  }
  const routes = { ...calling, ...fake.env() } as SyloEnv;
  return { person, device, fake, backend, phone: (request) => phoneRoute(request, routes, syloPhoneDesk(calling)) };
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** The `sylo call start` a turn runs, to the test business by default. */
export function callStart(
  flags: { readonly to?: string; readonly name?: string; readonly topic?: string; readonly minutes?: number; readonly share?: string } = {},
): string {
  const to = flags.to ?? BELLA.to;
  const topic = flags.topic ?? "Table for 4";
  return `sylo call start --to "${to}" --name "${flags.name ?? BELLA.name}" --topic "${topic}" --purpose "Book a table for 4 on Friday at 7pm; 6 to 8 is fine."${
    flags.minutes === undefined ? "" : ` --minutes ${flags.minutes}`
  }${flags.share === undefined ? "" : ` --share "${flags.share}"`}`;
}

/** Every `call` frame a device got, in order. */
export function callFrames(device: Device): CallFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "call" ? [frame] : []));
}

/** Every `call_line` frame a device got, in order. */
export function lineFrames(device: Device): CallLineFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "call_line" ? [frame] : []));
}

/** Waits for a `call` frame that `matches`. */
export async function callFrame(device: Device, matches: (frame: CallFrame) => boolean, timeout = 8000): Promise<CallFrame> {
  const { frame } = await device.until((each) => each.type === "call" && matches(each), timeout);
  if (frame.type !== "call") {
    throw new Error("not a call frame");
  }
  return frame;
}

/** Waits for an approval card that is open and still waits: none of its later frames moved it on. */
export async function callCard(device: Device): Promise<ApprovalCardFrame> {
  const waiting = (): ApprovalCardFrame | undefined => {
    const cards = device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "approval" ? [frame] : []));
    const latest = new Map(cards.map((each) => [each.cardId, each]));
    return [...latest.values()].find((each) => each.state === "open");
  };
  await device.until(() => waiting() !== undefined, 8000);
  const found = waiting();
  if (found === undefined) {
    throw new Error("no open card");
  }
  return found;
}

/** The fake line's dial of the call, its routing tag and its call control id. */
export function dialled(fake: FakeTelnyx, index = 0): { readonly clientState: string; readonly controlId: string; readonly body: Record<string, unknown> } {
  const dials = fake.sent.filter((sent) => sent.method === "POST" && sent.path === "/calls");
  const body = dials[index]?.body as Record<string, unknown> | undefined;
  const controlId = [...fake.calls.keys()][index];
  if (body === undefined || controlId === undefined) {
    throw new Error("no dial");
  }
  return { clientState: String(body.client_state), controlId, body };
}

/** The variables the call's assistant was started with: the call's id, its token and its key, as every turn carries them back. */
export function variablesOf(fake: FakeTelnyx, controlId: string): { readonly sylo_call: string; readonly sylo_token: string; readonly sylo_k: string } {
  const started = fake.sent.find((sent) => sent.path === `/calls/${encodeURIComponent(controlId)}/actions/ai_assistant_start`);
  const assistant = (started?.body as { assistant?: { dynamic_variables?: Partial<Record<string, string>> } } | undefined)?.assistant;
  const variables = assistant?.dynamic_variables;
  if (variables?.sylo_call === undefined || variables.sylo_token === undefined || variables.sylo_k === undefined) {
    throw new Error("no assistant started");
  }
  return { sylo_call: variables.sylo_call, sylo_token: variables.sylo_token, sylo_k: variables.sylo_k };
}

/** A turn as the line's assistant posts it: the history so far, the call's variables forwarded, streamed unless said otherwise. */
export function turnRequest(
  variables: Readonly<Record<string, string>>,
  history: readonly { readonly role: "assistant" | "user" | "developer"; readonly content: string }[],
  options: { readonly fallback?: boolean; readonly stream?: boolean } = {},
): Request {
  const body = {
    model: "sylo-call",
    ...(options.stream === false ? { stream: false } : { stream: true }),
    messages: [{ role: "system", content: "Every turn is answered by the custom model." }, ...history],
    extra_metadata: { ...variables, telnyx_agent_target: "+14155550100", telnyx_end_user_target: BELLA.e164 },
  };
  return FakeTelnyx.turn({ bearer: FAKE_LLM_SECRET, ...(options.fallback === true ? { fallback: true } : {}), body: JSON.stringify(body) });
}

/** An SSE answer read whole: the words said, and the tools the line is told to run. */
export async function readAnswer(response: Response): Promise<{ readonly text: string; readonly tools: readonly string[]; readonly done: boolean }> {
  expect(response.status).toBe(200);
  const raw = await response.text();
  let text = "";
  const tools: string[] = [];
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data: ") || line === "data: [DONE]") {
      continue;
    }
    const chunk = JSON.parse(line.slice("data: ".length)) as { choices: { delta: { content?: string; tool_calls?: { function: { name: string } }[] } }[] };
    const delta = chunk.choices[0]?.delta;
    text += delta?.content ?? "";
    tools.push(...(delta?.tool_calls ?? []).map((call) => call.function.name));
  }
  return { text, tools, done: raw.endsWith("data: [DONE]\n\n") };
}

/** Everything a person's Sylo keeps, as a dump of its storage would show it, for a check that no word of a call is in the clear. */
export function dumpOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(calling, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    return [...values, ...[...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`)].join("\n");
  });
}

/** Runs the Sylo's alarm now, as the runtime would when it comes due. */
export function alarmOf(name: string): Promise<void> {
  return runInDurableObject(syloStub(calling, name), (instance) => instance.alarm());
}

/** The action object a call's card carries, decoded by the person's own core. */
export function actionOf(person: TestPerson, card: ApprovalCardFrame): Record<string, unknown> {
  const decoded = person.crypto.decodeObject("action", decodeBase64url(card.action) ?? new Uint8Array());
  if (!decoded.ok) {
    throw new Error("not an action object");
  }
  return decoded.object as Record<string, unknown>;
}

/** The main model's replies that propose one call and wait: the manual, the command, a line. */
export function proposing(flags: Parameters<typeof callStart>[0] = {}): { readonly commands?: readonly string[]; readonly text?: readonly string[] }[] {
  return [{ commands: ["sylo help call start"] }, { commands: [callStart(flags)] }, { text: ["Waiting for your tap."] }, { text: ["Calling now."] }];
}

/**
 * Takes a call from the person's message to the line's answer: the turn that proposes it (the main model scripted with `proposing`), the
 * approval from the device, the dial (the fake line's `index`-th, counting every person's), and the answer's webhook. Answers what the later
 * steps need: the call, its run, the dial and the variables.
 */
export async function answeredCall(
  call: Caller,
  index = 0,
  asks = true,
): Promise<{
  readonly callId: string;
  readonly runId: string;
  readonly dial: ReturnType<typeof dialled>;
  readonly variables: ReturnType<typeof variablesOf>;
}> {
  const { device, person, fake, phone } = call;
  const id = `ask-${index}`;
  const rang = new Set(callFrames(device).flatMap((frame) => (frame.state === "ringing" ? [frame.callId] : [])));
  device.send({ type: "send", clientMessageId: id, text: "Call them for me" });
  await device.until((frame) => frame.type === "ack" && frame.clientMessageId === id, 8000);
  await alarmOf(person.name);
  // `asks` false: the person's level is not Conservative, and the call is placed with no card.
  if (asks) {
    const card = await callCard(device);
    device.send({ type: "approve", cardId: card.cardId, approval: person.approval(card.action) });
  }
  const ringing = await callFrame(device, (frame) => frame.state === "ringing" && !rang.has(frame.callId));
  await alarmOf(person.name);
  const dial = dialled(fake, index);
  expect((await phone(await fake.webhook(FakeTelnyx.event("call.answered", dial.controlId, dial.clientState)))).status).toBe(200);
  await callFrame(device, (frame) => frame.callId === ringing.callId && frame.state === "live");
  return { callId: ringing.callId, runId: ringing.runId ?? "", dial, variables: variablesOf(fake, dial.controlId) };
}
