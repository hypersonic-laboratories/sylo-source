// Asking the person mid-call, end to end in workerd against the fake line: the call's model asks with `ask_person`, the question reaches the
// thread as your Sylo's message on the call's run with a choice card, and the call is `asking`; the answer, a quick reply or the person's own
// words in the call's thread, goes into the call at once through the line's assistant; the person's ask wait ends it with the follow-up line,
// and an answer after that is recorded as late and never spoken.

import { followUpLine, triggerMessage } from "@sylo/call/lines";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { type CallFrame, DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import type { CardFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  alarmOf,
  answeredCall,
  atCallingHours,
  type Caller,
  caller,
  callFrame,
  calling,
  dialled,
  fetchVia,
  later,
  proposing,
  readAnswer,
  scriptedCall,
  turnRequest,
} from "./call-testing.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import type { Device } from "./test-device.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setUp(person = new TestPerson()): Promise<Caller> {
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  return caller({ person, fake, backend, level: "conservative" });
}

const FLOW_MS = 30_000;
const GREETING = "Hi, this is Sylo, an AI calling for someone. This call is recorded and transcribed.";
const QUESTION = "They have Thursday at 9 or Friday at 2. Which works?";
const OPTIONS = ["Thursday at 9", "Friday at 2"];
const ASKING = { text: ["One moment, let me check."], tools: [{ name: "ask_person", arguments: { question: QUESTION, options: OPTIONS } }] };

/** The reasons of the turns the line was told to take, by their markers. */
function triggers(fake: FakeTelnyx): string[] {
  return fake.sent.flatMap((sent) =>
    sent.path.endsWith("/actions/ai_assistant_add_messages")
      ? (sent.body as { messages: { content: string }[] }).messages.map((message) => message.content.slice("[sylo:".length, message.content.indexOf("]")))
      : [],
  );
}

function cards(device: Device): CardFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "choice" ? [frame] : []));
}

/** The call answered, then the business's question, which the call's model meets by asking the person: answers the asking call's frame. */
async function asked(call: Caller): Promise<{ readonly frame: CallFrame; readonly variables: Readonly<Record<string, string>>; readonly said: string }> {
  const { variables } = await answeredCall(call);
  const answer = await readAnswer(
    await call.phone(
      turnRequest(variables, [
        { role: "assistant", content: GREETING },
        { role: "user", content: "We have Thursday at 9 or Friday at 2." },
      ]),
    ),
  );
  const frame = await callFrame(call.device, (each) => each.state === "asking");
  return { frame, variables, said: answer.text };
}

async function setAskWait(call: Caller, minutes: number): Promise<void> {
  call.device.send({ type: "call_settings_set", opId: "wait", version: 0, settings: { ...DEFAULT_CALL_SETTINGS, askWait: minutes } });
  const { frame } = await call.device.until((each) => each.type === "call_settings_result" && each.opId === "wait", 8000);
  expect(frame).toMatchObject({ outcome: "done" });
}

async function hangUp(call: Caller): Promise<CallFrame> {
  const dial = dialled(call.fake);
  await call.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: "normal_clearing" })));
  return callFrame(call.device, (frame) => frame.state === "ended");
}

describe("asking the person mid-call", { timeout: FLOW_MS }, () => {
  it("asks in the thread with a choice card, and a quick reply goes into the call at once", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const turns = scriptedCall([ASKING, { text: ["Thursday at 9 works for us."] }]);
    model.callFn = turns.fn;
    const call = await setUp();
    const { frame, variables, said } = await asked(call);
    expect(said).toBe("One moment, let me check.");
    // The model was offered the tool, and told how many asks it has.
    expect(JSON.stringify(turns.calls[0])).toContain("ask_person");
    expect(frame.ask).toMatchObject({ id: 1, question: QUESTION, options: OPTIONS });
    expect((frame.ask?.until ?? 0) - Date.now()).toBeGreaterThan(110_000);
    const message = await call.device.until((each) => each.type === "message" && each.from === "sylo" && each.text === QUESTION, 8000);
    expect(message.frame).toMatchObject({ runId: frame.runId });
    const card = cards(call.device).at(-1);
    expect(card).toMatchObject({ cardId: frame.ask?.cardId, state: "open", title: QUESTION, runId: frame.runId, multiple: false });
    expect(card?.options.map((option) => option.label)).toEqual(OPTIONS);
    await call.device.until((each) => each.type === "run_update" && each.runId === frame.runId && each.state === "waiting", 8000);

    call.device.send({ type: "card_answer", clientMessageId: "reply-1", cardId: card?.cardId ?? "", chosen: ["o1"] });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "reply-1", 8000);
    const live = await callFrame(call.device, (each) => each.callId === frame.callId && each.state === "live");
    expect(live.ask).toBeUndefined();
    await vi.waitFor(() => expect(cards(call.device).at(-1)).toMatchObject({ state: "answered", chosen: ["o1"] }));
    expect(triggers(call.fake)).toEqual(["answer"]);
    // The line's assistant takes the turn the answer asked for: the call's prompt holds the answer, and the words go out at once.
    const spoken = await readAnswer(
      await call.phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "We have Thursday at 9 or Friday at 2." },
          { role: "assistant", content: said },
          { role: "developer", content: triggerMessage("answer") },
        ]),
      ),
    );
    expect(spoken.text).toBe("Thursday at 9 works for us.");
    expect(JSON.stringify(turns.calls[1])).toContain("answered: Thursday at 9");
    const ended = await hangUp(call);
    expect(ended.asks).toEqual([{ id: 1, question: QUESTION, status: "answered", answer: "Thursday at 9" }]);
  });

  it("takes the person's own words in the call's thread as the answer, and closes the card", async () => {
    atCallingHours();
    const main = scriptedModel(proposing());
    model.streamFn = main.streamFn;
    model.callFn = scriptedCall([ASKING, { text: ["Friday at 2, please."] }]).fn;
    const call = await setUp();
    const { frame } = await asked(call);
    call.device.send({ type: "send", clientMessageId: "words-1", text: "Friday is better" });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "words-1", 8000);
    await callFrame(call.device, (each) => each.callId === frame.callId && each.state === "live");
    await vi.waitFor(() => expect(cards(call.device).at(-1)).toMatchObject({ state: "closed" }));
    expect(triggers(call.fake)).toEqual(["answer"]);
    // The words went to the call, not to a turn of the conversation: no model call after the turns that placed it.
    const before = main.calls.length;
    await alarmOf(call.person.name);
    expect(main.calls.length).toBe(before);
    const ended = await hangUp(call);
    expect(ended.asks).toEqual([{ id: 1, question: QUESTION, status: "answered", answer: "Friday is better" }]);
  });

  it("takes the words of a reply aimed at the call's task as the answer, without the line that names the task", async () => {
    atCallingHours();
    const main = scriptedModel(proposing());
    model.streamFn = main.streamFn;
    model.callFn = scriptedCall([ASKING, { text: ["Friday at 2, please."] }]).fn;
    const call = await setUp();
    const { frame } = await asked(call);
    expect(frame.runId).toBeDefined();
    // Reply in chat on the task: a steer that opens with the line that says which task it is about, which is no part of what they said
    call.device.send({ type: "steer", clientMessageId: "aimed-1", runId: frame.runId ?? "", text: "> About this task: Call Mum\n\nFriday is better" });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "aimed-1", 8000);
    await callFrame(call.device, (each) => each.callId === frame.callId && each.state === "live");
    await vi.waitFor(() => expect(cards(call.device).at(-1)).toMatchObject({ state: "closed" }));
    const ended = await hangUp(call);
    expect(ended.asks).toEqual([{ id: 1, question: QUESTION, status: "answered", answer: "Friday is better" }]);
  });

  it("waits the person's ask wait, then says they'll follow up; a late answer is kept as late and never spoken", async () => {
    atCallingHours();
    model.streamFn = scriptedModel([...proposing(), { text: ["Noted."] }]).streamFn;
    model.callFn = scriptedCall([ASKING, { text: ["Shall we pencil in Thursday?"] }]).fn;
    const call = await setUp();
    await setAskWait(call, 1);
    const { frame, variables, said } = await asked(call);
    expect((frame.ask?.until ?? 0) - Date.now()).toBeLessThanOrEqual(60_000);
    later(50_000);
    await alarmOf(call.person.name);
    expect(triggers(call.fake)).toEqual([]);
    later(11_000);
    await alarmOf(call.person.name);
    expect(triggers(call.fake)).toEqual(["no-answer"]);
    await callFrame(call.device, (each) => each.callId === frame.callId && each.state === "live");
    await vi.waitFor(() => expect(cards(call.device).at(-1)).toMatchObject({ state: "closed" }));
    // The turn the wait's end asked for leads with the fixed follow-up line, then the model's own words.
    const followed = await readAnswer(
      await call.phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "We have Thursday at 9 or Friday at 2." },
          { role: "assistant", content: said },
          { role: "developer", content: triggerMessage("no-answer") },
        ]),
      ),
    );
    expect(followed.text).toBe(`${followUpLine("someone")} Shall we pencil in Thursday?`);
    // The person answers now: a message like any other, never said on the call.
    call.device.send({ type: "send", clientMessageId: "late-1", text: "Thursday" });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "late-1", 8000);
    // A quick reply on the closed card is taken as a message too, and the card is sent back as it is.
    call.device.send({ type: "card_answer", clientMessageId: "late-2", cardId: frame.ask?.cardId ?? "", chosen: ["o1"] });
    await call.device.until((each) => each.type === "ack" && each.clientMessageId === "late-2", 8000);
    expect(triggers(call.fake)).toEqual(["no-answer"]);
    const ended = await hangUp(call);
    expect(ended.asks).toEqual([{ id: 1, question: QUESTION, status: "timed_out", late: true }]);
  });

  it("refuses an answer to a card it never sent", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    call.device.send({ type: "card_answer", clientMessageId: "nope", cardId: "not-a-card", chosen: ["o1"] });
    const { frame } = await call.device.until((each) => each.type === "error", 8000);
    expect(frame).toMatchObject({ code: "invalid_frame", clientMessageId: "nope" });
  });
});
