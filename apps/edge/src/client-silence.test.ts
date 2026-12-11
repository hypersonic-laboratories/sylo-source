// A client connection that died with no close (a phone that walked out of Wi-Fi and was locked, its goodbye lost on the dead network), in an account's Sylo in
// workerd: once nothing has been heard on it for 75 s, not even a keepalive, it is no one watching, so the reply's notification is asked for, and a device's
// next sync lets go of it as a computer's silent connection is let go of.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { PING_WIRE, type ServerFrame } from "@sylo/protocol/client/frames";
import { noticeContext, noticeSchema } from "@sylo/protocol/client/notice";
import { VISIBILITY_MINOR } from "@sylo/protocol/client/visibility";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_SILENT_MS } from "./clients-heard.ts";
import { HOST_SILENT_MS } from "./hosts.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The tests' bindings count no connection silent (`CLIENT_SILENCE`); these objects do, as every deployment does (vitest.main.ts).
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

beforeEach(() => {
  (globalThis as { clientSilence?: true | undefined }).clientSilence = true;
});

afterEach(() => {
  (globalThis as { clientSilence?: true | undefined }).clientSilence = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const WAIT_MS = 8_000;
/** A keepalive older than the limit: two missed pings of every 30 s and the margin a computer's connection is given. */
const LONG_SILENT_MS = HOST_SILENT_MS + 1_000;

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** A person, their backend, and a device holding a session for their Sylo. */
async function setUp(): Promise<{ readonly person: TestPerson; readonly backend: TestBackend; readonly device: Device }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  const device = await connect(person.name, modes);
  const { id: _, ...session } = person.session(activationKeyOf(await device.open()));
  device.send(session);
  await device.drain();
  return { person, backend, device };
}

/** The edge's clock moved on by `ms` from now, with nothing heard from the device meanwhile; timers still run on the real clock. */
function clockOn(ms: number): void {
  const now = Date.now();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now + ms);
}

const messageAsks = (backend: TestBackend): unknown[] => backend.notified.filter((each) => JSON.stringify(each.body).includes('"kind":"message"'));

describe("a client connection nothing has been heard on", { timeout: 20_000 }, () => {
  // Breaks if a connection that went silent with no close still counts as someone watching: the reply would arrive with no notification.
  it("is no one watching once 75 s pass with nothing heard on it: the reply that comes then is notified", async () => {
    const { backend, device } = await setUp();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const scripted = scriptedModel([{ text: ["Your dentist moved to Thursday."], hold: held }]);
    model.streamFn = scripted.streamFn;
    device.send({ type: "send", clientMessageId: "walked-out", text: "When is the dentist?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: WAIT_MS });
    // The phone walked out of Wi-Fi and was locked: its pings stop, its goodbye never arrives.
    clockOn(LONG_SILENT_MS);
    answer();
    await vi.waitFor(() => expect(messageAsks(backend)).toHaveLength(1), { timeout: WAIT_MS });
  });

  it("is someone watching while it is heard: the reply that comes then is not notified", async () => {
    const { backend, device } = await setUp();
    model.streamFn = scriptedModel([{ text: ["Your dentist moved to Thursday."] }]).streamFn;
    device.send({ type: "send", clientMessageId: "in-front", text: "When is the dentist?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    // the window the reply would have opened has ended
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(messageAsks(backend)).toEqual([]);
  });

  // Breaks if the edge keeps a dead client connection open for as long as the network layer does: its views and its place among the devices stay held.
  it("is let go of when a device next syncs, as a silent computer's connection is, and one heard within the limit is not", async () => {
    const { person, device: gone } = await setUp();
    const kept = await connect(person.name, modes);
    await kept.open();
    clockOn(LONG_SILENT_MS);
    // the one still heard: a frame within the limit
    await kept.drain();
    const back = await connect(person.name, modes);
    await back.open();
    const closed = await Promise.race([gone.closed, new Promise<undefined>((resolve) => setTimeout(resolve, WAIT_MS))]);
    expect(closed?.code).toBe(1001);
    const still = await Promise.race([kept.closed, new Promise<"open">((resolve) => setTimeout(() => resolve("open"), 500))]);
    expect(still).toBe("open");
  });
});

/** A reply that comes at once, read on the device, and the window it opened ended: nothing asked while the connection is still heard. */
async function repliedWhileHeard(device: Device, backend: TestBackend, id: string): Promise<void> {
  model.streamFn = scriptedModel([{ text: ["Your dentist moved to Thursday."] }]).streamFn;
  device.send({ type: "send", clientMessageId: id, text: "When is the dentist?" });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
  await new Promise((resolve) => setTimeout(resolve, 2_500));
  expect(messageAsks(backend)).toEqual([]);
}

/** The edge's clock at `ms` past `start`, set however far it was moved before. */
function clockAt(start: number, ms: number): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start + ms);
}

/** The object's alarm run now, if one is set, and the window it may open ended. */
async function alarmRuns(name: string): Promise<void> {
  await runDurableObjectAlarm(syloStub(modes, name));
  await new Promise((resolve) => setTimeout(resolve, 2_500));
}

const alarmOf = (name: string): Promise<number | null> => runInDurableObject(syloStub(modes, name), (_instance, state) => state.storage.getAlarm());

describe("a reply that lands while a connection that then dies still counts as watching", { timeout: 30_000 }, () => {
  // Breaks if nothing looks again once the connection's silence reaches the limit: the reply was held back as watched, and the person is never told.
  it("is notified once that connection's silence reaches 75 s, at the alarm set for then, and once", async () => {
    const { person, backend, device } = await setUp();
    const sentAt = Date.now();
    await repliedWhileHeard(device, backend, "dies-after");
    // The phone walked out of Wi-Fi right after the send: the object wakes when its silence reaches the limit, not minutes later.
    const alarm = await alarmOf(person.name);
    expect(alarm).not.toBeNull();
    expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(sentAt + CLIENT_SILENT_MS + 1_000);
    clockOn(LONG_SILENT_MS);
    await runDurableObjectAlarm(syloStub(modes, person.name));
    await vi.waitFor(() => expect(messageAsks(backend)).toHaveLength(1), { timeout: WAIT_MS });
    // and not twice: a later alarm asks nothing more
    await alarmRuns(person.name);
    expect(messageAsks(backend)).toHaveLength(1);
  });

  // Breaks if a held reply is pushed although the app was heard after it landed: it was alive and in front, and drew the reply itself.
  it("is not notified when the app was heard after the reply, whatever the connection does later", async () => {
    const { person, backend, device } = await setUp();
    const start = Date.now();
    await repliedWhileHeard(device, backend, "heard-after");
    clockAt(start, 40_000);
    device.send({ type: "typing" });
    await device.drain();
    clockAt(start, LONG_SILENT_MS + 30_000);
    await alarmRuns(person.name);
    clockAt(start, 4 * CLIENT_SILENT_MS);
    await alarmRuns(person.name);
    expect(messageAsks(backend)).toEqual([]);
  });

  // Breaks if a held reply is pushed after the app came back on a new connection, read it in its sync and left (its old connection still dead).
  it("is not notified when the app came back on a new connection and read it, even once that one closes", async () => {
    const { person, backend, device: dead } = await setUp();
    const start = Date.now();
    await repliedWhileHeard(dead, backend, "came-back");
    clockAt(start, 20_000);
    const back = await connect(person.name, modes);
    await back.open();
    back.close(1000);
    await back.closed;
    clockAt(start, LONG_SILENT_MS + 20_000);
    await alarmRuns(person.name);
    expect(messageAsks(backend)).toEqual([]);
  });
});

/** The exact keepalive, which the runtime answers without waking the object, and when its answer came. */
async function pinged(device: Device): Promise<number> {
  const pongs = device.arrivals.filter(({ frame }) => frame.type === "pong").length;
  device.sendText(PING_WIRE);
  await vi.waitFor(() => expect(device.arrivals.filter(({ frame }) => frame.type === "pong").length).toBe(pongs + 1), { timeout: WAIT_MS });
  return Date.now();
}

describe("a held reply and the connections heard after it", { timeout: 40_000 }, () => {
  // Breaks if a keepalive the runtime answered after the reply is not read as the app having it: the reply would be pushed once that connection dies.
  it("is not notified when the app's keepalive was answered after the reply, though the connection is silent by the alarm", async () => {
    const { person, backend, device } = await setUp();
    const start = Date.now();
    await repliedWhileHeard(device, backend, "pinged-after");
    const pingAt = await pinged(device);
    clockAt(pingAt, CLIENT_SILENT_MS + 5_000);
    await alarmRuns(person.name);
    clockAt(start, 5 * CLIENT_SILENT_MS);
    await alarmRuns(person.name);
    expect(messageAsks(backend)).toEqual([]);
  });

  // Breaks if one dead phone's silence pushes a reply that another device in front still shows.
  it("is not notified while another device in front lives, when the phone that asked dies", async () => {
    const { person, backend, device: phone } = await setUp();
    const laptop = await connect(person.name, modes);
    await laptop.open();
    const start = Date.now();
    await repliedWhileHeard(phone, backend, "two-devices");
    // the laptop stays in front and pings; the phone is silent from the send
    const pingAt = await pinged(laptop);
    clockAt(start, CLIENT_SILENT_MS + 1_000);
    expect(pingAt + CLIENT_SILENT_MS).toBeGreaterThan(Date.now());
    await alarmRuns(person.name);
    expect(messageAsks(backend)).toEqual([]);
    clockAt(start, 5 * CLIENT_SILENT_MS);
    await alarmRuns(person.name);
    expect(messageAsks(backend)).toEqual([]);
  });

  // Breaks if a later reply's push takes the held one without the look at the keepalive answered since: the app had shown it, and it is pushed all the same.
  it("is not notified with a later reply that goes out before the alarm looks, when the app's keepalive was answered after it", async () => {
    const { person, backend, device: phone } = await setUp();
    // the laptop is open but out of sight: no one watching, and its frames say nothing of what the phone showed
    const laptop = await connect(person.name, modes);
    await laptop.open(0, VISIBILITY_MINOR);
    laptop.send({ type: "visibility", hidden: true });
    await laptop.drain();
    await repliedWhileHeard(phone, backend, "pinged-then-later");
    // a second question from the laptop, its answer slow: the alarm driving its turn has looked at the connections before the phone's keepalive
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const slow = scriptedModel([{ text: ["And the car is booked."], hold: held }]);
    model.streamFn = slow.streamFn;
    const logged = vi.spyOn(console, "log");
    laptop.send({ type: "send", clientMessageId: "later", text: "And the car?" });
    await vi.waitFor(() => expect(slow.calls).toHaveLength(1), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(logged.mock.calls.some((args) => String(args[0]).includes('"step":"vault"'))).toBe(true), { timeout: WAIT_MS });
    const pingAt = await pinged(phone);
    // the phone died after its keepalive; the alarm set for its silence has not come, as one still drives the laptop's turn
    clockAt(pingAt, CLIENT_SILENT_MS + 5_000);
    answer();
    await vi.waitFor(() => expect(messageAsks(backend)).toHaveLength(1), { timeout: WAIT_MS });
    const { body } = messageAsks(backend)[0] as { readonly body: { readonly notice?: { readonly id: string; readonly envelope: string } } };
    const sealed = decodeBase64url(body.notice?.envelope ?? "") ?? new Uint8Array();
    const notice = noticeSchema.parse(JSON.parse(person.open("conversation", noticeContext(body.notice?.id ?? "", "conversation"), sealed)));
    expect(notice.kind === "message" ? notice.items.map((item) => item.text) : []).toEqual(["And the car is booked."]);
  });

  // Breaks if a clean close of the app in front is read as a death: the app was there to the end and showed the reply.
  it("is not notified when the app in front closed its connection cleanly after the reply", async () => {
    const { person, backend, device } = await setUp();
    const start = Date.now();
    await repliedWhileHeard(device, backend, "closed-clean");
    device.close(1000);
    await Promise.race([device.closed, new Promise((resolve) => setTimeout(resolve, WAIT_MS))]);
    clockAt(start, LONG_SILENT_MS);
    await alarmRuns(person.name);
    expect(messageAsks(backend)).toEqual([]);
  });
});
