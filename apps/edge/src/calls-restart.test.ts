// A call's turns across a restart and between two people, end to end in workerd: a deploy that cuts a turn mid-way leaves the line holding the
// call, and its retry reaches a new object, which takes the call's key from the turn's variables, opens its checkpoint and answers the turn
// once. A token for someone else's call, or for another call of the same person, reaches nothing; two people's calls never meet.

import { abortAllDurableObjects } from "cloudflare:test";
import { slotOfSylo } from "@sylo/call/contract";
import { mintCallToken } from "@sylo/call/token";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACME,
  answeredCall,
  atCallingHours,
  BELLA,
  type Caller,
  caller,
  callFrame,
  callFrames,
  calling,
  dumpOf,
  fetchVia,
  lineFrames,
  proposing,
  readAnswer,
  scriptedCall,
  turnRequest,
} from "./call-testing.ts";
import { FakeTelnyx, fakeTokenKey } from "./phone/fake-telnyx.ts";
import { syloStub } from "./sylo.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import { restart } from "./test-package.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, callFn: undefined as CallModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));

/** The people of the running test. The scripted model is shared, so a Sylo still at work after its test would take the next test's replies. */
const people = new Set<string>();

function someone(): TestPerson {
  const person = new TestPerson();
  people.add(person.name);
  return person;
}

afterEach(async () => {
  for (const name of people) {
    await restart(syloStub(calling, name));
  }
  people.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A person whose Sylo places calls, the fake line, and the tests' backend, both answering their Sylo's fetch. */
async function setUp(person = someone()): Promise<Caller> {
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  // The call's own object reaches the person's Sylo through the namespace the calls' Sylos are bound under (vitest.main.ts, `TestCall`).
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  return caller({ person, fake, backend, level: "conservative" });
}

const FLOW_MS = 30_000;
const GREETING = "Hi, this is Sylo, an AI calling for someone. This call is recorded and transcribed.";

describe("a deploy mid-turn", { timeout: FLOW_MS }, () => {
  it("is rebuilt from the turn's variables by the new object, which answers the turn once, and the call goes on", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const turns = scriptedCall([{ text: ["Hello, I'd "], stall: true }, { text: ["Hello! A table for four on Friday, please."] }]);
    model.callFn = turns.fn;
    const call = await setUp();
    const { callId, dial, variables } = await answeredCall(call);
    const history = [
      { role: "assistant" as const, content: GREETING },
      { role: "user" as const, content: "Bella Pasta, good evening." },
    ];

    // The turn starts streaming, and the object restarts under it: the line is left with a cut answer, and retries.
    const cut = await call.phone(turnRequest(variables, history));
    const reader = cut.body?.getReader();
    await reader?.read();
    await vi.waitFor(() => expect(turns.calls).toHaveLength(1));
    await abortAllDurableObjects();
    await reader?.read().catch(() => undefined);

    const retried = await readAnswer(await call.phone(turnRequest(variables, history, { fallback: true })));
    expect(retried.text).toBe("Hello! A table for four on Friday, please.");
    expect(turns.calls).toHaveLength(2);
    // The new object read the call's transcript back from the checkpoint: the opening and the business's words, in order.
    const rebuilt = JSON.stringify(turns.calls[1]);
    expect(rebuilt).toContain("Bella Pasta, good evening.");
    expect(rebuilt).toContain("What to get done: Book a table for 4 on Friday at 7pm");
    // The line asks once more: the same words, and no third call of the model.
    expect(await readAnswer(await call.phone(turnRequest(variables, history)))).toEqual(retried);
    expect(turns.calls).toHaveLength(2);

    // A key that isn't the call's opens nothing: the turn is refused, and nothing is answered.
    const wrongKey = { ...variables, sylo_k: encodeBase64url(new Uint8Array(36).fill(1)) };
    await abortAllDurableObjects();
    const refused = await call.phone(turnRequest(wrongKey, [...history, { role: "assistant", content: retried.text }, { role: "user", content: "Sure." }]));
    expect([refused.status, await refused.text()]).toEqual([401, "Unauthorized\n"]);

    // The person comes back: the call is there, live, and its end is kept as any call's is.
    const back = await caller({ person: call.person, fake: call.fake, backend: call.backend });
    await callFrame(back.device, (frame) => frame.callId === callId && frame.state === "live");
    await back.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", dial.controlId, dial.clientState, { hangup_cause: "normal_clearing" })));
    const ended = await callFrame(back.device, (frame) => frame.callId === callId && frame.state === "ended");
    expect(ended.outcome).toBe("done");
    expect(call.fake.violations).toEqual([]);
  });
});

describe("two people's calls", { timeout: FLOW_MS }, () => {
  it("never meet: each person's events, turns, frames and storage are their own, and a token reaches only its own call", async () => {
    atCallingHours();
    const fake = await FakeTelnyx.create();
    const ana = someone();
    const ben = someone();
    const backend = new TestBackend(ana, ben);
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
    (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
    model.streamFn = scriptedModel([...proposing(), ...proposing({ to: ACME.to, name: ACME.name, topic: "October bill" })]).streamFn;
    model.callFn = scriptedCall([{ text: ["For Ana: a table, please."] }, { text: ["For Ben: about the bill."] }]).fn;
    const first = await caller({ person: ana, fake, backend, level: "conservative" });
    const anaCall = await answeredCall(first, 0);
    const second = await caller({ person: ben, fake, backend, level: "conservative" });
    const benCall = await answeredCall(second, 1);
    expect(anaCall.callId).not.toBe(benCall.callId);

    const anaTurn = await readAnswer(
      await first.phone(
        turnRequest(anaCall.variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Bella Pasta here." },
        ]),
      ),
    );
    expect(anaTurn.text).toBe("For Ana: a table, please.");
    const benTurn = await readAnswer(
      await second.phone(
        turnRequest(benCall.variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Acme Power billing." },
        ]),
      ),
    );
    expect(benTurn.text).toBe("For Ben: about the bill.");

    // Ben's token for Ana's call, Ana's call under Ben's account, Ben's call with Ana's key: all refused, plainly.
    const now = Date.now();
    const anaSlot = slotOfSylo(ana.name);
    const benSlot = slotOfSylo(ben.name);
    const forged = [
      { ...benCall.variables, sylo_call: anaCall.callId },
      { ...anaCall.variables, sylo_token: await mintCallToken(fakeTokenKey(), anaCall.callId, benSlot, now) },
      { ...benCall.variables, sylo_token: await mintCallToken(fakeTokenKey(), benCall.callId, anaSlot, now), sylo_call: benCall.callId },
    ];
    for (const variables of forged) {
      const answer = await first.phone(turnRequest(variables, [{ role: "user", content: "Hello?" }]));
      expect([answer.status, await answer.text()]).toEqual([401, "Unauthorized\n"]);
    }

    // Ana's hang-up ends Ana's call alone.
    await first.phone(
      await fake.webhook(FakeTelnyx.event("call.hangup", anaCall.dial.controlId, anaCall.dial.clientState, { hangup_cause: "normal_clearing" })),
    );
    await callFrame(first.device, (frame) => frame.callId === anaCall.callId && frame.state === "ended");
    expect(callFrames(second.device).find((frame) => frame.callId === benCall.callId && frame.state === "ended")).toBeUndefined();

    // Neither device heard a word of the other's call, and neither's storage holds any.
    expect(new Set([...callFrames(first.device), ...lineFrames(first.device)].map((frame) => frame.callId))).toEqual(new Set([anaCall.callId]));
    expect(new Set([...callFrames(second.device), ...lineFrames(second.device)].map((frame) => frame.callId))).toEqual(new Set([benCall.callId]));
    const benDump = await dumpOf(ben.name);
    for (const word of [anaCall.callId, BELLA.name, "Bella Pasta here."]) {
      expect(benDump).not.toContain(word);
    }
    const anaDump = await dumpOf(ana.name);
    for (const word of [benCall.callId, ACME.name, "Acme Power billing."]) {
      expect(anaDump).not.toContain(word);
    }
    expect(fake.violations).toEqual([]);
  });
});
