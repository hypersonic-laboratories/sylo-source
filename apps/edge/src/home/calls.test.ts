// Phone calls for a Sylo on the person's computer, end to end in workerd: a runtime on the tunnel asks the person's relay for a call's policy
// and lookup and places it with the device's approval or the person's envelope, the relay runs the call against the fake line with the
// scripted call model exactly as a Sylo in the cloud does, books it in the account's own ledger, and hands the computer the call's frames and,
// at its end, its sealed record, holding it while the computer is away. A device stops a call itself with a request proof while the computer
// is asleep. Nothing of a call's words is kept in the relay's storage in the clear, and none of them at all once the computer took the call.
// A relay whose computer just took a move's tail runs calls as any other, before it ever starts again.

import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeServerFrame } from "@sylo/protocol/client/codec";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "../approvals.ts";
import { atCallingHours, BELLA, calling, dumpOf, fetchVia, later, readAnswer, scriptedCall, turnRequest, variablesOf } from "../call-testing.ts";
import { ErrorReports } from "../errors.ts";
import type { EdgeEnv } from "../main.ts";
import worker from "../main.ts";
import { FakeTelnyx } from "../phone/fake-telnyx.ts";
import { phoneRoute } from "../phone/routes.ts";
import { syloPhoneDesk } from "../phone-desk.ts";
import { syloStub } from "../sylo.ts";
import type { SyloEnv } from "../sylo-env.ts";
import { TestBackend } from "../test-backend.ts";
import { restart } from "../test-package.ts";
import type { CallModel } from "../turn-host.ts";
import { DATA_CALL, type ToHomeFrame } from "./frames.ts";
import { HomePerson, openTunnel, type Runtime, seedRelay } from "./test-home.ts";
import { leavesTail } from "./test-move.ts";

const model = vi.hoisted(() => ({ callFn: undefined as CallModel | undefined }));
// The call's turns call a scripted model instead of the network.
vi.mock("../turn-host.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("../turn-host.ts")>()), callModel: () => model.callFn }));

const woken = new Set<string>();

afterEach(async () => {
  for (const name of woken) {
    await runInDurableObject(syloStub(calling, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const FLOW_MS = 30_000;
const TOPIC = "Table for 4";
const PURPOSE = "Book a table for 4 on Friday at 7pm; 6 to 8 is fine.";
const GREETING = "Hi, this is Sylo, an AI calling for Sam. This call is recorded and transcribed.";

interface Relayed {
  readonly person: HomePerson;
  readonly fake: FakeTelnyx;
  readonly phone: (request: Request) => Promise<Response>;
  readonly via: EdgeEnv;
}

/** A person whose Sylo lives on their computer, its relay a Sylo that places calls, the fake line and the line's routes in front of it. */
async function relayed(person = new HomePerson()): Promise<Relayed> {
  atCallingHours();
  const fake = await FakeTelnyx.create();
  fake.lookups.set(BELLA.e164, { lineType: "fixed line" });
  const backend = new TestBackend(person);
  (globalThis as { phoneCallEnv?: unknown }).phoneCallEnv = { ...fake.env(), SYLO: calling.SYLO, SYLO_ENV: "local" };
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchVia(backend, fake, globalThis.fetch));
  woken.add(person.name);
  await seedRelay(person, calling);
  await runInDurableObject(syloStub(calling, person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
  });
  const routes = { ...calling, ...fake.env() } as SyloEnv;
  return { person, fake, phone: (request) => phoneRoute(request, routes, syloPhoneDesk(calling)), via: calling as unknown as EdgeEnv };
}

/** The runtime's tunnel at this spec's minor, its welcome read. */
async function tunnel(call: Relayed): Promise<{ readonly runtime: Runtime; readonly welcome: Extract<ToHomeFrame, { type: "relay_welcome" }> }> {
  const runtime = await openTunnel(call.person, call.via);
  await runtime.hello(call.person, { minor: 9 });
  return { runtime, welcome: await runtime.next("relay_welcome") };
}

/** The action object of a call to the test business, as a home's gate encodes it, and its id. */
function callAction(person: HomePerson, callId: string, extra: TapeMap = {}): string {
  const members: TapeMap = {
    to: BELLA.e164,
    name: BELLA.name,
    topic: TOPIC,
    purpose: PURPOSE,
    for: "Sam",
    line: "fixed",
    voice: "aster",
    voicemail: "standard",
    minutes: 10,
    hold: 5,
    record: true,
    ...extra,
    kind: "call",
    account: person.account,
    run: "turn-1",
    idem: crypto.getRandomValues(new Uint8Array(16)),
    connection: callId,
  };
  const encoded = person.crypto.encodeObject("action", members);
  if (!encoded.ok) {
    throw new Error(`no action: ${encoded.code}`);
  }
  return encodeBase64url(encoded.bytes);
}

/** A call prepared at the relay: its id. */
async function prepared(runtime: Runtime, id = 1): Promise<string> {
  runtime.send({ type: "call_prepare", id, to: BELLA.to, name: BELLA.name, allowed: false });
  const answer = await runtime.next("call_prepared");
  expect(answer).toMatchObject({ id, to: BELLA.e164, line: "fixed" });
  return answer.call ?? "";
}

/** The `call` frames the runtime was handed, decoded. */
function callFramesOf(runtime: Runtime): { readonly state: string; readonly callId: string; readonly runId?: string; readonly name?: string }[] {
  return runtime.frames.flatMap((frame) => {
    if (frame.type !== "call_frame") {
      return [];
    }
    const decoded = decodeServerFrame(frame.frame);
    return decoded.ok && decoded.frame.type === "call" ? [decoded.frame] : [];
  });
}

/** A call placed with the device's approval, dialled, and answered by the business: the dial and the call's variables. */
async function liveCall(
  call: Relayed,
  runtime: Runtime,
): Promise<{ readonly callId: string; readonly controlId: string; readonly variables: ReturnType<typeof variablesOf> }> {
  const callId = await prepared(runtime);
  const action = callAction(call.person, callId);
  runtime.send({ type: "call_place", id: 2, call: callId, origin: "turn", action, approval: call.person.approval(action), askWait: 2 });
  expect(await runtime.next("call_placed")).toMatchObject({ id: 2, outcome: "dialled", run: expect.any(String) });
  const dial = call.fake.sent.findLast((sent) => sent.method === "POST" && sent.path === "/calls")?.body as Record<string, unknown>;
  const controlId = [...call.fake.calls.keys()].at(-1) ?? "";
  expect((await call.phone(await call.fake.webhook(FakeTelnyx.event("call.answered", controlId, String(dial.client_state))))).status).toBe(200);
  await vi.waitFor(() => expect(callFramesOf(runtime).some((frame) => frame.state === "live")).toBe(true));
  return { callId, controlId, variables: variablesOf(call.fake, controlId) };
}

/** The business hangs up on the newest call, as the line tells it. */
async function hungUp(call: Relayed, controlId: string): Promise<void> {
  const dial = call.fake.sent.findLast((sent) => sent.method === "POST" && sent.path === "/calls")?.body as Record<string, unknown>;
  await call.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", controlId, String(dial.client_state), { hangup_cause: "normal_clearing" })));
}

/** The relay's booked spend: the day's dollars and calls, and the week's Sparks by category, as a cloud Sylo keeps them. */
function booked(person: HomePerson): Promise<{ readonly day: { readonly usd: number } | undefined; readonly calls: number | undefined }> {
  return runInDurableObject(syloStub(calling, person.name), async (_instance, state) => {
    const week = state.storage.kv.get<{ usd: number; by?: Record<string, number> }>("sparks.week");
    return { day: state.storage.kv.get<{ usd: number }>("account.day"), calls: week?.by?.calls };
  });
}

/** A request proof for the stop route of `callId`, as a device signs one for `POST` with no body (crypto objects rule 94). */
function stopProof(
  person: HomePerson,
  callId: string,
  options: { readonly at?: number; readonly by?: HomePerson["other"] } = {},
): { readonly target: string; readonly proof: string } {
  const target = `/home/${encodeBase64url(person.account)}/calls/${callId}/end`;
  const request = person.crypto.requestDigest({ method: "POST", target, body: new Uint8Array() });
  const members: TapeMap = {
    account: person.account,
    bundle: person.chain.last().head,
    request,
    at: options.at ?? Date.now(),
    nonce: crypto.getRandomValues(new Uint8Array(16)),
  };
  const signed = (options.by ?? person.device).sign("request-proof", members, "background");
  if (!signed.ok) {
    throw new Error(`no proof: ${signed.code}`);
  }
  return { target, proof: encodeBase64url(signed.signed) };
}

function stop(call: Relayed, target: string, proof: string | undefined): Promise<Response> {
  return worker.fetch(
    new Request(`https://edge.example.com${target}`, { method: "POST", headers: proof === undefined ? {} : { "sylo-proof": proof } }),
    call.via,
  );
}

describe("a call a home Sylo places", { timeout: FLOW_MS }, () => {
  it("is checked, dialled, talked through and ended at the relay, booked in the account's ledger, and its sealed record handed to the computer", async () => {
    model.callFn = scriptedCall([
      { text: ["Hello! I'd like to book a table for 4 on Friday at 7pm."] },
      {
        text: ["Wonderful, thank you. Goodbye!"],
        tools: [{ name: "end_call", arguments: { outcome: "booked", summary: "Table for 4 booked Friday at 7pm.", facts: ["Booked under Sam"] } }],
      },
    ]).fn;
    const call = await relayed();
    const { runtime, welcome } = await tunnel(call);
    expect(welcome.calls).toBe(true);
    const before = await booked(call.person);
    const { callId, controlId, variables } = await liveCall(call, runtime);
    // The lookup was paid once, and booked; the dial went out from the pool with no recording asked of the line.
    expect(call.fake.sent.filter((sent) => sent.path.startsWith("/number_lookup/"))).toHaveLength(1);
    const started = call.fake.sent.find((sent) => sent.path.endsWith("/actions/ai_assistant_start"))?.body as Record<string, unknown>;
    expect(started).toMatchObject({ greeting: GREETING });
    const frames = callFramesOf(runtime);
    expect(frames.map((frame) => frame.state)).toEqual(expect.arrayContaining(["starting", "ringing", "live"]));
    expect(frames.find((frame) => frame.state === "live")).toMatchObject({ callId, name: BELLA.name, runId: expect.any(String) });

    const first = await readAnswer(
      await call.phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Bella Pasta, how can I help?" },
        ]),
      ),
    );
    expect(first.text).toContain("book a table for 4");
    // While the call lasts, the relay keeps none of its words in the clear: the brief and transcript are in memory and sealed to the call's key.
    const during = await dumpOf(call.person.name);
    for (const word of [BELLA.name, BELLA.e164, TOPIC, PURPOSE, "how can I help"]) {
      expect(during).not.toContain(word);
    }
    const second = await readAnswer(
      await call.phone(
        turnRequest(variables, [
          { role: "assistant", content: GREETING },
          { role: "user", content: "Bella Pasta, how can I help?" },
          { role: "assistant", content: first.text },
          { role: "user", content: "Done, you're booked under Sam." },
        ]),
      ),
    );
    expect(second.tools).toContain("hangup");
    const dial = call.fake.sent.find((sent) => sent.path === "/calls")?.body as Record<string, unknown>;
    await call.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", controlId, String(dial.client_state), { hangup_cause: "normal_clearing" })));

    const ended = await runtime.next("call_ended");
    expect(ended).toMatchObject({ call: callId, outcome: "booked", placed: "approval", parts: expect.any(Number) });
    expect(ended.record).toBeGreaterThan(0);
    // The record comes a piece at a time, sealed: the relay can't read it, and the computer's keys open it.
    runtime.send({ type: "call_get", id: 7, call: callId, piece: 0, offset: 0 });
    expect(await runtime.next("call_piece")).toMatchObject({ id: 7, size: ended.record });
    const piece = await runtime.nextData();
    expect(piece).toMatchObject({ kind: DATA_CALL, number: 7 });
    expect(piece.payload.length).toBe(ended.record);
    // Sealed with no secret to the person's own public key: no word of it in the clear, here or on the way.
    const text = new TextDecoder().decode(piece.payload);
    const words = new TextDecoder().decode(decodeBase64url(ended.words) ?? new Uint8Array());
    for (const word of [BELLA.name, TOPIC, "Table for 4 booked"]) {
      expect(text).not.toContain(word);
      expect(words).not.toContain(word);
    }

    // The line's time, the lookup and the call's turns are the account's, booked here as for a Sylo in the cloud.
    const after = await booked(call.person);
    expect(after.day?.usd ?? 0).toBeGreaterThan(before.day?.usd ?? 0);
    expect(after.calls ?? 0).toBeGreaterThan(0);

    runtime.send({ type: "call_ack", call: callId });
    await vi.waitFor(async () => {
      const kept = await runInDurableObject(syloStub(calling, call.person.name), async (_instance, state) => ({
        endings: state.storage.sql.exec("SELECT count(*) AS n FROM relay_call_endings").one().n,
        records: state.storage.sql.exec("SELECT count(*) AS n FROM call_records").one().n,
        checkpoints: state.storage.sql.exec("SELECT count(*) AS n FROM call_checkpoints").one().n,
        asks: state.storage.sql.exec("SELECT count(*) AS n FROM call_asks").one().n,
        words: state.storage.sql.exec("SELECT length(sealed) AS n FROM calls WHERE call_id = ?", callId).one().n,
        dialled: state.storage.sql.exec("SELECT dialed_at FROM calls WHERE call_id = ?", callId).one().dialed_at,
      }));
      // Once the computer took it, nothing of the call's words is left, sealed or not; what stays is what the person's limits count.
      expect(kept).toEqual({ endings: 0, records: 0, checkpoints: 0, asks: 0, words: 0, dialled: expect.any(Number) });
    });
    const gone = await dumpOf(call.person.name);
    for (const word of [BELLA.name, BELLA.e164, TOPIC, PURPOSE, "Booked under Sam"]) {
      expect(gone).not.toContain(word);
    }
    runtime.close();
  });

  it("is refused, with nothing dialled, without a device's approval of exactly that call", async () => {
    const call = await relayed();
    const { runtime } = await tunnel(call);
    const callId = await prepared(runtime);
    const action = callAction(call.person, callId);
    // Another call's approval, an approval of another object, and an approval signed by no device of the account.
    const other = callAction(call.person, "another-call");
    runtime.send({ type: "call_place", id: 2, call: callId, origin: "turn", action, approval: call.person.approval(other), askWait: 2 });
    expect(await runtime.next("call_placed")).toMatchObject({ id: 2, outcome: "not_approved" });
    const stranger = new HomePerson();
    runtime.send({ type: "call_place", id: 3, call: callId, origin: "turn", action, approval: stranger.approval(action), askWait: 2 });
    expect(await runtime.next("call_placed")).toMatchObject({ id: 3, outcome: "not_approved" });
    runtime.send({ type: "call_place", id: 4, call: "another-call", origin: "turn", action, approval: call.person.approval(action), askWait: 2 });
    expect(await runtime.next("call_placed")).toMatchObject({ id: 4, outcome: "not_approved", code: "wrong_call" });
    expect(call.fake.sent.filter((sent) => sent.path === "/calls")).toHaveLength(0);
    runtime.close();
  });

  it("goes out under the person's envelope, its use counted by the relay, and the same call is never placed twice", async () => {
    model.callFn = scriptedCall([]).fn;
    const call = await relayed();
    const { runtime } = await tunnel(call);
    const callId = await prepared(runtime);
    const action = callAction(call.person, callId);
    const envelope = call.person.envelope({ perDay: 1 });
    runtime.send({ type: "call_place", id: 2, call: callId, origin: "turn", action, envelope, askWait: 2 });
    expect(await runtime.next("call_placed")).toMatchObject({ outcome: "dialled" });
    await vi.waitFor(() => expect(callFramesOf(runtime).some((frame) => frame.state === "ringing")).toBe(true));
    // Placed again, under the device's approval this time: never dialled twice.
    runtime.send({ type: "call_place", id: 3, call: callId, origin: "turn", action, approval: call.person.approval(action), askWait: 2 });
    expect(await runtime.next("call_placed")).toMatchObject({ id: 3, outcome: "interrupted" });
    // Its day's one use is taken: another call under it would need the person's approval, and nothing is dialled.
    runtime.send({ type: "call_place", id: 5, call: "next-call", origin: "turn", action: callAction(call.person, "next-call"), envelope, askWait: 2 });
    expect(await runtime.next("call_placed")).toMatchObject({ id: 5, outcome: "not_approved", code: "envelope_per_day" });
    expect(call.fake.sent.filter((sent) => sent.path === "/calls")).toHaveLength(1);
    runtime.close();
  });

  it("ends while the computer is away, and its ending waits at the relay for the next tunnel", async () => {
    model.callFn = scriptedCall([]).fn;
    const call = await relayed();
    const first = await tunnel(call);
    const { callId, controlId } = await liveCall(call, first.runtime);
    first.runtime.close();
    await first.runtime.closed;
    const dial = call.fake.sent.find((sent) => sent.path === "/calls")?.body as Record<string, unknown>;
    await call.phone(await call.fake.webhook(FakeTelnyx.event("call.hangup", controlId, String(dial.client_state), { hangup_cause: "normal_clearing" })));
    await vi.waitFor(async () => {
      const held = await runInDurableObject(
        syloStub(calling, call.person.name),
        async (_instance, state) => state.storage.sql.exec("SELECT count(*) AS n FROM relay_call_endings").one().n,
      );
      expect(held).toBe(1);
    });
    const second = await tunnel(call);
    expect(await second.runtime.next("call_ended")).toMatchObject({ call: callId, outcome: expect.any(String) });
    second.runtime.close();
  });
});

describe("a device's stop", { timeout: FLOW_MS }, () => {
  it("ends a live call while the computer is away, once per proof, and only from a device the newest head lists", async () => {
    model.callFn = scriptedCall([]).fn;
    // A device of the account removed before the Sylo moved to the computer: the newest head doesn't list it.
    const person = new HomePerson({ inCloud: true });
    const removed = person.other;
    person.remove(removed);
    person.homeOn(person.device);
    const call = await relayed(person);
    const { runtime } = await tunnel(call);
    const { callId } = await liveCall(call, runtime);
    runtime.close();
    await runtime.closed;

    // No proof, a proof for another call, and one from a device of another account: refused, the call left as it is.
    const { target, proof } = stopProof(call.person, callId);
    expect((await stop(call, target, undefined)).status).toBe(401);
    expect((await stop(call, target, stopProof(call.person, "another-call").proof)).status).toBe(401);
    const stranger = new HomePerson();
    expect((await stop(call, target, stopProof(stranger, callId).proof)).status).toBe(401);
    expect((await stop(call, target, stopProof(call.person, callId, { at: Date.now() - 10 * 60_000 }).proof)).status).toBe(401);
    expect(call.fake.sent.filter((sent) => sent.path.endsWith("/actions/ai_assistant_add_messages"))).toHaveLength(0);

    const stopped = await stop(call, target, proof);
    expect(stopped.status).toBe(200);
    expect(await stopped.json()).toEqual({ outcome: "done" });
    // The call says goodbye at once, and is hung up after it, as End does.
    expect(call.fake.sent.filter((sent) => sent.path.endsWith("/actions/ai_assistant_add_messages"))).toHaveLength(1);
    // The same proof again is refused.
    expect((await stop(call, target, proof)).status).toBe(409);

    // A device the newest head no longer lists is refused, whatever it signs.
    expect((await stop(call, target, stopProof(call.person, callId, { by: removed }).proof)).status).toBe(401);
  });
});

describe("the calls of a relay whose computer just took a move's tail", { timeout: FLOW_MS }, () => {
  it("run to their end at the object that goes on after the wipe, and again at the one that starts after it", async () => {
    model.callFn = scriptedCall([]).fn;
    const reported = vi.spyOn(ErrorReports.prototype, "report");
    const call = await relayed();
    const relay = syloStub(calling, call.person.name);
    const { runtime } = await tunnel(call);
    const taken = await runInDurableObject(relay, (_instance, state) => leavesTail(state.storage, call.person));
    runtime.send({ type: "move_ack", package: taken });
    await vi.waitFor(() => runInDurableObject(relay, (_instance, state) => expect(state.storage.kv.get("relay.tail")).toBeUndefined()));

    // The object that wiped has not started again: its part for calls is the one it held before. An approval counts from two minutes after the wipe,
    // which is the storage's start (the crypto objects spec, rules 78 and 79).
    later(3 * 60_000);
    const first = await liveCall(call, runtime);
    await runDurableObjectAlarm(relay);
    await hungUp(call, first.controlId);
    expect(await runtime.next("call_ended")).toMatchObject({ call: first.callId, outcome: expect.any(String), parts: expect.any(Number) });
    runtime.send({ type: "call_ack", call: first.callId });
    runtime.close();
    await runtime.closed;

    await restart(relay);
    const second = await tunnel(call);
    const next = await liveCall(call, second.runtime);
    expect(next.callId).not.toBe(first.callId);
    await hungUp(call, next.controlId);
    expect(await second.runtime.next("call_ended")).toMatchObject({ call: next.callId, outcome: expect.any(String) });
    expect(reported.mock.calls.map(([error]) => String(error))).toEqual([]);
    second.runtime.close();
  });

  it("still names a clone asked for whose answer never came, by our own name for it, and the purge deletes that one and no other", async () => {
    const call = await relayed();
    const relay = syloStub(calling, call.person.name);
    // The provider made it, and someone else's whose name only begins the same.
    for (const [id, name] of [
      ["00000000-0000-4000-8000-00000000000c", "sylo-asked"],
      ["00000000-0000-4000-8000-00000000000d", "sylo-asked-by-another"],
    ] as const) {
      call.fake.clones.set(id, { id, name, status: "pending" });
    }
    const { runtime } = await tunnel(call);
    const taken = await runInDurableObject(relay, (_instance, state) => {
      state.storage.sql.exec("INSERT INTO call_voice (slot, state, asked_at, clone_name) VALUES (1, 'making', ?, 'sylo-asked')", Date.now());
      return leavesTail(state.storage, call.person);
    });
    runtime.send({ type: "move_ack", package: taken });
    await vi.waitFor(() => runInDurableObject(relay, (_instance, state) => expect(state.storage.kv.get("relay.tail")).toBeUndefined()));
    call.fake.refuseNext(500, "10000");
    await expect(runInDurableObject(relay, (instance) => instance.purgeAccount().then(String, () => "failed"))).resolves.toBe("failed");
    await syloStub(calling, call.person.name).purgeAccount();
    expect([...call.fake.clones.values()].map((clone) => clone.name)).toEqual(["sylo-asked-by-another"]);
  });

  it("still names the person's voice clone, which the account's purge deletes at the line's provider, and nothing else of the voice", async () => {
    const call = await relayed();
    const relay = syloStub(calling, call.person.name);
    const [ready, deleted] = ["00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-00000000000b"];
    for (const id of [ready, deleted]) {
      call.fake.clones.set(id, { id, name: `sylo-${id}`, status: "active" });
    }
    const { runtime } = await tunnel(call);
    const taken = await runInDurableObject(relay, (_instance, state) => {
      const { sql } = state.storage;
      sql.exec("INSERT INTO call_voice (slot, state, made_at, clone_id, clone_name, voice) VALUES (1, 'ready', 1, ?, 'sylo-a', 'Telnyx.Ultra.a')", ready);
      sql.exec("INSERT INTO call_voice_take (idx, bytes) VALUES (0, ?)", new Uint8Array(8).buffer);
      sql.exec("INSERT INTO call_voice_gone (clone_id, at) VALUES (?, 1)", deleted);
      return leavesTail(state.storage, call.person);
    });
    runtime.send({ type: "move_ack", package: taken });
    await vi.waitFor(() => runInDurableObject(relay, (_instance, state) => expect(state.storage.kv.get("relay.tail")).toBeUndefined()));
    const left = await runInDurableObject(relay, (_instance, state) =>
      ["call_voice", "call_voice_take", "call_voice_consents", "call_voice_gone"].map(
        (table) => state.storage.sql.exec(`SELECT * FROM ${table}`).toArray().length,
      ),
    );
    expect(left).toEqual([0, 0, 0, 2]);
    // The relay's own alarm deletes none: the computer's Sylo holds the voice, and a move back takes it up again.
    await runDurableObjectAlarm(relay);
    expect([...call.fake.clones.keys()]).toEqual([ready, deleted]);
    // The line refuses at first: the purge fails, wipes nothing, and is asked again.
    call.fake.refuseNext(500, "10000");
    await expect(runInDurableObject(relay, (instance) => instance.purgeAccount().then(String, () => "failed"))).resolves.toBe("failed");
    await syloStub(calling, call.person.name).purgeAccount();
    expect([...call.fake.clones.keys()]).toEqual([]);
  });
});
