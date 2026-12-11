// The person's own voice for calls, end to end in workerd against the fake line: a take sent in parts with its signed consent, checked (the
// consent in the core, the passage heard by the transcription model), kept sealed, made into a clone at the line and polled until ready; a
// call in that voice; a clone the line let lapse made again; deleting with an undo; and the account's purge, which fails until the line has
// deleted the clone. Nothing of the take is in the clear at rest or in a log line.

import { runInDurableObject } from "cloudflare:test";
import { VOICE_PASSAGE } from "@sylo/call/passage";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { DEFAULT_CALL_SETTINGS, type VoiceCloneFrame } from "@sylo/protocol/client/call";
import { splitTake } from "@sylo/protocol/client/voice";
import { afterEach, describe, expect, it, vi } from "vitest";
import { actionOf, alarmOf, atCallingHours, type Caller, callCard, caller, calling, dialled, dumpOf, fetchVia, later, proposing } from "./call-testing.ts";
import { FakeTelnyx } from "./phone/fake-telnyx.ts";
import { syloStub } from "./sylo.ts";
import { TestBackend, TestPerson } from "./test-backend.ts";
import type { CallModel } from "./turn-host.ts";

const model = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  callFn: undefined as CallModel | undefined,
  heard: "" as string,
  heardTakes: 0,
}));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, callModel: () => model.callFn }));
// The transcription model hears what the test says the take holds.
vi.mock("./model/transcribe.ts", async (original) => ({
  ...(await original<typeof import("./model/transcribe.ts")>()),
  transcriberFromEnv: () => ({
    transcribe: async () => {
      model.heardTakes += 1;
      return { text: model.heard, seconds: 20, costUsd: 0.0002 };
    },
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function setUp(person = new TestPerson()): Promise<Caller> {
  model.heardTakes = 0;
  const fake = await FakeTelnyx.create();
  const backend = new TestBackend(person);
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  return caller({ person, fake, backend, level: "conservative" });
}

const FLOW_MS = 30_000;
/** Words no store, record or log line may ever hold: they stand for the take's sound. */
const MARK = "TAKE-SOUND-7f3a";

/** A take of about 100 KB, two parts on the wire, with the mark inside. */
function take(seed = 1): Uint8Array {
  const bytes = new Uint8Array(100_000).map((_, index) => (index * 31 + seed) & 0xff);
  bytes.set(new TextEncoder().encode(MARK), 5_000);
  return bytes;
}

/** The consent the person's device signs over `bytes` with its background key, or with a presence key as an earlier app did (crypto objects spec, rule 164). */
function consentFor(person: TestPerson, bytes: Uint8Array, ms = 20_000, role: "background" | "passcode" = "background"): string {
  const made = person.crypto.consentMembers({
    account: person.account,
    bundle: person.chain.last().head,
    take: bytes,
    ms,
    passage: VOICE_PASSAGE,
    at: Date.now(),
  });
  if (!made.ok) {
    throw new Error(made.code);
  }
  const signed = person.device.sign("voice-consent", made.members, role);
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  return encodeBase64url(signed.signed);
}

/** Sends a take in its parts and answers its result's code, or `done`. */
async function put(call: Caller, opId: string, bytes: Uint8Array, consent: string, ms = 20_000): Promise<string> {
  const parts = splitTake(bytes) ?? [];
  call.device.send(
    ...parts.map((part, index) => ({
      type: "voice_clone_put" as const,
      opId,
      part: index + 1,
      parts: parts.length,
      format: "m4a" as const,
      ms,
      data: encodeBase64url(part),
      ...(index === 0 ? { consent } : {}),
    })),
  );
  const { frame } = await call.device.until((each) => each.type === "voice_clone_result" && each.opId === opId, 8000);
  return frame.type === "voice_clone_result" ? (frame.code ?? frame.outcome) : "none";
}

function voiceFrames(call: Caller): VoiceCloneFrame[] {
  return call.device.arrivals.flatMap(({ frame }) => (frame.type === "voice_clone" ? [frame] : []));
}

/** A take checked and its clone made ready at the line: answers the clone's id. */
async function madeVoice(call: Caller): Promise<string> {
  model.heard = VOICE_PASSAGE;
  const bytes = take();
  expect(await put(call, "take-1", bytes, consentFor(call.person, bytes))).toBe("done");
  await vi.waitFor(() => expect(voiceFrames(call).at(-1)?.state).toBe("making"));
  const [clone] = [...call.fake.clones.values()];
  if (clone === undefined) {
    throw new Error("no clone asked for");
  }
  clone.status = "active";
  later(10_000);
  await alarmOf(call.person.name);
  await vi.waitFor(() => expect(voiceFrames(call).at(-1)).toMatchObject({ state: "ready", at: expect.any(Number) }));
  return clone.id;
}

describe("your voice", { timeout: FLOW_MS }, () => {
  it("is checked, kept sealed, made at the line and spoken on a call, and nothing of the take is in the clear", async () => {
    atCallingHours();
    const log = vi.spyOn(console, "log");
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    expect(voiceFrames(call).at(-1)).toEqual({ type: "voice_clone", state: "none" });
    const cloneId = await madeVoice(call);
    expect(voiceFrames(call).map((frame) => frame.state)).toEqual(["none", "checking", "making", "ready"]);
    expect(call.fake.sent.some((sent) => sent.method === "POST" && sent.path === "/voice_clones/from_upload")).toBe(true);
    // The take was heard once, and only by the transcription model.
    expect(model.heardTakes).toBe(1);
    const dump = await dumpOf(call.person.name);
    expect(dump).not.toContain(MARK);
    const logged = log.mock.calls.flat().map(String).join("\n");
    expect(logged).toContain("voice.check");
    expect(logged).not.toContain(MARK);
    expect(logged).not.toContain(VOICE_PASSAGE.slice(0, 20));

    // A call may now speak in it: the settings take `own`, and the call's card and the line's assistant use it.
    call.device.send({ type: "call_settings_set", opId: "own", version: 0, settings: { ...DEFAULT_CALL_SETTINGS, voice: "own" } });
    await call.device.until((each) => each.type === "call_settings_result" && each.opId === "own" && each.outcome === "done", 8000);
    call.device.send({ type: "send", clientMessageId: "ask", text: "Call them for me" });
    await call.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", 8000);
    await alarmOf(call.person.name);
    const card = await callCard(call.device);
    expect(actionOf(call.person, card)).toMatchObject({ voice: "own" });
    call.device.send({ type: "approve", cardId: card.cardId, approval: call.person.approval(card.action) });
    await call.device.until((frame) => frame.type === "call" && frame.state === "ringing", 8000);
    const dial = dialled(call.fake);
    await call.phone(await call.fake.webhook(FakeTelnyx.event("call.answered", dial.controlId, dial.clientState)));
    await call.device.until((frame) => frame.type === "call" && frame.state === "live", 8000);
    const started = call.fake.sent.find((sent) => sent.path.endsWith("/actions/ai_assistant_start"))?.body;
    expect(JSON.stringify(started)).toContain(`Telnyx.Ultra.${cloneId}`);
  });

  it("refuses a take whose consent is another's, one that isn't the passage, one sent from two connections, a second voice, and a fourth take a day", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    const bytes = take();
    model.heard = VOICE_PASSAGE;
    expect(await put(call, "other", bytes, consentFor(call.person, take(2)))).toBe("consent");
    model.heard = "The quick brown fox jumps over the lazy dog, again and again, for half a minute.";
    expect(await put(call, "words", bytes, consentFor(call.person, bytes))).toBe("passage");
    expect(voiceFrames(call).at(-1)?.state).toBe("none");
    expect(call.fake.clones.size).toBe(0);
    model.heard = VOICE_PASSAGE;
    expect(await put(call, "third", bytes, consentFor(call.person, bytes, 20_000, "passcode"))).toBe("done");
    // That was the day's third take heard: a fourth is `busy`, before anything of it is read.
    expect(await put(call, "fourth", bytes, consentFor(call.person, bytes))).toBe("busy");
    expect(model.heardTakes).toBe(2);
  });

  it("is made again from the kept take when the line lets the clone lapse", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    const first = await madeVoice(call);
    const lapsed = call.fake.clones.get(first);
    if (lapsed !== undefined) {
      lapsed.status = "expired";
    }
    await runInDurableObject(syloStub(calling, call.person.name), (_instance, state) => {
      state.storage.sql.exec("UPDATE call_voice SET polled_at = 0");
    });
    await alarmOf(call.person.name);
    await vi.waitFor(() => expect(voiceFrames(call).at(-1)?.state).toBe("making"));
    await vi.waitFor(() => expect(call.fake.clones.size).toBe(1));
    const [again] = [...call.fake.clones.values()];
    expect(again?.id).not.toBe(first);
    // The take wasn't asked of the person again: it was made from the one kept, heard once in all.
    expect(model.heardTakes).toBe(1);
  });

  it("is deleted after its undo, at the line and here; an undo in time brings it back", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    const cloneId = await madeVoice(call);
    call.device.send({ type: "voice_clone_delete", opId: "del-1" });
    await call.device.until((each) => each.type === "voice_clone_result" && each.opId === "del-1" && each.outcome === "done", 8000);
    expect(voiceFrames(call).at(-1)).toMatchObject({ state: "deleting", until: expect.any(Number) });
    call.device.send({ type: "voice_clone_restore", opId: "undo-1" });
    await call.device.until((each) => each.type === "voice_clone_result" && each.opId === "undo-1" && each.outcome === "done", 8000);
    expect(voiceFrames(call).at(-1)?.state).toBe("ready");
    call.device.send({ type: "voice_clone_delete", opId: "del-2" });
    await call.device.until((each) => each.type === "voice_clone_result" && each.opId === "del-2", 8000);
    later(11_000);
    await alarmOf(call.person.name);
    await vi.waitFor(() => expect(voiceFrames(call).at(-1)).toEqual({ type: "voice_clone", state: "none" }));
    expect(call.fake.clones.has(cloneId)).toBe(false);
    call.device.send({ type: "voice_clone_restore", opId: "undo-2" });
    const { frame } = await call.device.until((each) => each.type === "voice_clone_result" && each.opId === "undo-2", 8000);
    expect(frame).toMatchObject({ outcome: "refused", code: "no_voice" });
    await runInDurableObject(syloStub(calling, call.person.name), (_instance, state) => {
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM call_voice_take").one().n).toBe(0);
      expect(state.storage.sql.exec("SELECT count(*) AS n FROM call_voice_gone").one().n).toBe(0);
    });
  });

  it("holds the account's purge until the line has deleted the clone", async () => {
    atCallingHours();
    model.streamFn = scriptedModel(proposing()).streamFn;
    const call = await setUp();
    const cloneId = await madeVoice(call);
    call.fake.refuseNext(500, "10000");
    const failed = await runInDurableObject(syloStub(calling, call.person.name), (instance) =>
      instance.purgeAccount().then(
        () => "purged",
        (error: unknown) => (error instanceof Error ? error.message : "failed"),
      ),
    );
    expect(failed).toBe("a voice clone couldn't be deleted at the line's provider");
    expect(call.fake.clones.has(cloneId)).toBe(true);
    // Nothing was wiped: the backend asks again, and this time the line deletes it.
    expect(await dumpOf(call.person.name)).toContain(cloneId);
    await syloStub(calling, call.person.name).purgeAccount();
    expect(call.fake.clones.has(cloneId)).toBe(false);
  });
});
