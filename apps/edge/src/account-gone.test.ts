// An account's Sylo in workerd once the backend holds no such account, as after the account's purge (client protocol, rules 262 to 264): a
// connection of minor 21 is told so, for its session and for each message, which goes unstored; an older one, or one whose backend can't be
// reached, is told nothing.
import { REPLY_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_VERSION } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Sends the Worker's requests for the backend's address to `backend`, and every other one on as before; undone after each test. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  if (found?.type !== "welcome" || found.activationKey === undefined) {
    throw new Error("no activation key");
  }
  return found.activationKey;
}

/** A device of `person` opening its Sylo as a client of `minor`, then sending a session for its activation, a message and a steer. */
async function sendAll(person: TestPerson, minor: number): Promise<{ readonly device: Device; readonly answered: ServerFrame[] }> {
  const device = await connect(person.name);
  const { id: _, ...session } = person.session(activationKeyOf(await device.open(0, minor)));
  device.send(
    session,
    { type: "send", clientMessageId: "msg-1", text: "Are you there?" },
    { type: "steer", clientMessageId: "msg-2", runId: "run-1", text: "Only Saturdays." },
  );
  return { device, answered: await device.answered() };
}

describe("an account the backend no longer holds", () => {
  it("is told to a connection of minor 21, for its session and each message, which is stored nowhere", async () => {
    const person = new TestPerson();
    serve(new TestBackend());
    const other = await connect(person.name);
    await other.open(0, 21);
    const { answered } = await sendAll(person, 21);
    expect(answered).toEqual([
      { type: "error", code: "unknown_account", version: SERVER_VERSION },
      { type: "error", code: "unknown_account", version: SERVER_VERSION, clientMessageId: "msg-1" },
      { type: "error", code: "unknown_account", version: SERVER_VERSION, clientMessageId: "msg-2" },
    ]);
    // Only the connection whose frames they answer hears it (rule 43), and no message reached anyone.
    expect(await other.drain()).toEqual([]);
  });

  it("is told for a reply that names its message too, which cannot be checked without keys and is stored nowhere", async () => {
    const person = new TestPerson();
    serve(new TestBackend());
    const device = await connect(person.name);
    const { id: _, ...session } = person.session(activationKeyOf(await device.open(0, REPLY_MINOR)));
    device.send(session, {
      type: "send",
      clientMessageId: "msg-1",
      text: "> Are you there?\n\nYes?",
      replyTo: { messageId: "earlier-1", quote: "Are you there?" },
    });
    expect(await device.answered()).toEqual([
      { type: "error", code: "unknown_account", version: SERVER_VERSION },
      { type: "error", code: "unknown_account", version: SERVER_VERSION, clientMessageId: "msg-1" },
    ]);
  });

  it("is told to no connection of minor 20, which gets neither an ack nor an error, as before", async () => {
    const person = new TestPerson();
    serve(new TestBackend());
    const { answered } = await sendAll(person, 20);
    expect(answered).toEqual([]);
  });

  it("isn't said when the backend can't be reached: the session is dropped and the messages wait for the next connection", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    backend.outage = "network";
    serve(backend);
    const { answered } = await sendAll(person, 21);
    expect(answered).toEqual([]);
  });
});
