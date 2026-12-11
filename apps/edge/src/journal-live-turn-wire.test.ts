// A conversation is "Working now" on today's Journal only while a turn works in it, end to end in a sealed Sylo (the defect measured on web 2026-11-09: a chat turn that
// ended with the tab closed stayed `Chat · Working now`, and "1 going", for the whole day). The turn ends; the conversation is a line that says it is over (capability
// `journal_today`) and a device that did not say the capability is sent no line; the devices were told twice.
// A reaction turn that has written nothing yet is not going, in the Journal as in presence (client protocol, rule 128): "Working now" comes with its first word.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { UNIT_INSTRUCTION } from "@sylo/loop/journal-items";
import { scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { JOURNAL_ITEMS_MINOR, type LiveLine } from "@sylo/protocol/client/journal-items";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// A background model must be configured for the desk to keep a conversation at all; it is never asked here.
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: (_env: unknown, _log: unknown, purpose: string = "turn") =>
    purpose === "background"
      ? async (request: { readonly system: string }) => ({ text: request.system === UNIT_INSTRUCTION ? "{}" : "", costUsd: 0 })
      : undefined,
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

// A device that says `journal_today` when `caps` names it, and one of the Journal's own minor and nothing else when it does not.
async function setUp(caps: readonly string[] = []): Promise<{ readonly device: Device; readonly today: string; readonly name: string }> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  device.send(
    caps.length === 0
      ? { type: "hello", minor: JOURNAL_ITEMS_MINOR, afterSeq: 0, client: "test/1.0" }
      : { type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: caps as never },
  );
  const opening = await device.drain();
  const found = opening.find((each) => each.type === "welcome" || each.type === "rekey");
  const activationKey = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...frame } = person.session(activationKey);
  device.send(frame);
  const synced = await device.drain();
  const journal = synced.find((each) => each.type === "journal");
  if (journal?.type !== "journal") {
    throw new Error("no journal in the sync");
  }
  return { device, today: journal.today, name: person.name };
}

async function liveOf(device: Device, day: string): Promise<readonly LiveLine[]> {
  const opId = `read-${crypto.randomUUID()}`;
  device.send({ type: "journal_items_get", opId, day });
  const { frame } = await device.until((candidate: ServerFrame) => "opId" in candidate && candidate.opId === opId, WAIT_MS);
  return frame.type === "journal_items" ? (frame.live ?? []) : [];
}

// What each line says and whether it is over: "going" or "over".
async function liveLines(device: Device, day: string): Promise<readonly string[]> {
  return (await liveOf(device, day)).map((line) => `${line.over === true ? "over" : "going"}: ${line.line}`);
}

describe("a conversation is going only while a turn works", () => {
  it("is an over line when its turn has ended, none for a device that did not say journal_today, and tells the devices when the turn began and when it ended", {
    timeout: 60_000,
  }, async () => {
    const { device, today, name } = await setUp(["journal_today"]);
    model.streamFn = scriptedModel([{ text: ["All saved."] }]).streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "I moved to Spokane last spring" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
    // the conversation is kept (so the line below is absent because its turn ended, not because nothing was kept)
    const units = await runInDurableObject(syloStub(env, name), (_instance, state) => state.storage.kv.get("journal.items.units"));
    expect(Object.keys(units as object)).toEqual(["chat:main"]);
    // the turn is over: the conversation is a line of today that says so, for this read or any later one, and none is going
    // (once the turn has ended the line is made in your Sylo's words by one background call, and the devices read Today again then)
    await vi.waitFor(async () => expect(await liveLines(device, today)).toEqual(["over: I moved to Spokane last spring"]), { timeout: WAIT_MS });
    expect((await liveOf(device, today))[0]).toMatchObject({ group: "chat", over: true });
    const moves = device.arrivals.filter((each) => each.frame.type === "journal_changed" && each.frame.days.includes(today));
    expect(moves.length).toBeGreaterThanOrEqual(2);
  });

  it("sends a device that did not say journal_today no line for a conversation whose turn has ended, and one going while it works", {
    timeout: 60_000,
  }, async () => {
    const { device, today } = await setUp();
    model.streamFn = scriptedModel([{ text: ["All saved."] }]).streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "I moved to Spokane last spring" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
    // an older app would draw any line as "Working now", so the finished conversation is not sent to it
    expect(await liveLines(device, today)).toEqual([]);
  });

  it("is going while a reaction turn works, from its start, and over when it ends", { timeout: 60_000 }, async () => {
    const { device, today } = await setUp(["journal_today"]);
    const [held, speaking] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const scripted = scriptedModel([
      { text: ["Want me to look that up?"] },
      // the reaction turn: a step first (nothing written), then words, and each held open for the read
      { commands: ["sylo help"], hold: held.promise },
      // a reply of 400 characters or fewer is held whole until it ends (one turn, one reply), so the first word is shown live only past that
      { text: [`${PAST_HOLD}Ha, `, "right?"], hold: speaking.promise },
    ]);
    model.streamFn = scripted.streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "When does the Lisbon train leave?" });
    const offer = await device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
    expect(offer.frame.type === "message" ? offer.frame.text : "").toBe("Want me to look that up?");
    const seq = offer.frame.type === "message" ? offer.frame.seq : 0;
    await vi.waitFor(async () => expect(await liveLines(device, today)).toEqual(["over: When does the Lisbon train leave?"]), { timeout: WAIT_MS });
    // the reaction starts a turn on the object's own alarm, which has asked the model and is held there, having written nothing: the conversation is going from the turn's start
    const reactedAt = device.arrivals.length;
    device.send({ type: "reaction", seq, emoji: "👍" });
    await vi.waitFor(() => expect(scripted.calls.length).toBe(2), { timeout: 15_000 });
    await vi.waitFor(async () => expect(await liveLines(device, today)).toEqual(["going: When does the Lisbon train leave?"]), { timeout: 15_000 });
    expect(device.arrivals.slice(reactedAt).filter((each) => each.frame.type === "presence" && each.frame.state === "thinking")).toHaveLength(1);
    // it goes on to its next step: the conversation is still going (a reaction turn's words are shown when its reply ends, so no word is waited for here)
    held.resolve();
    await vi.waitFor(() => expect(scripted.calls.length).toBe(3), { timeout: 15_000 });
    await vi.waitFor(async () => expect(await liveLines(device, today)).toEqual(["going: When does the Lisbon train leave?"]), { timeout: 15_000 });
    expect(device.arrivals.slice(reactedAt).some((each) => each.frame.type === "journal_changed" && each.frame.days.includes(today))).toBe(true);
    speaking.resolve();
    await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
    await vi.waitFor(async () => expect(await liveLines(device, today)).toEqual(["over: When does the Lisbon train leave?"]), { timeout: WAIT_MS });
  });
});
