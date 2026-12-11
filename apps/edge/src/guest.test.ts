// A guest login (capability `guest_view`, change `changes/guest_view.md`) in workerd: a browser login its owner's device marked is a full client and companion that is also told `guest_view`,
// and an unmarked browser is a full companion as before. Production refuses the whole in code.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPANION_TAG } from "./companions.ts";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { GUEST_TAG, GuestMarks, guestLabelOf, guestsMarkable, readGuestMark } from "./guest.ts";
import { CLIENT_TAG } from "./hosts.ts";
import { CODE_OPS, FakeCodeHost } from "./remote-fake-host.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "./test-backend.ts";
import { connectCompanion, type Device } from "./test-device.ts";

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const MINE = "0a1b2c3d-0000-4000-8000-000000000001";

const OTHER = "0a1b2c3d-0000-4000-8000-000000000002";
const FOLDER = "~/Developer/app";

afterEach(() => {
  vi.restoreAllMocks();
  (globalThis as { guestMarks?: string | undefined }).guestMarks = undefined;
});

function memory(): { get(key: string): unknown; put(key: string, value: unknown): void } {
  const map = new Map<string, unknown>();
  return { get: (key) => map.get(key), put: (key, value) => void map.set(key, value) };
}

describe("which logins are guests", () => {
  it("names a label only for a grant the person's device marked, and never in production or a home", () => {
    const marks = new GuestMarks(memory());
    marks.mark("acc-grant-id-0123456789", "Dana");
    const on = { GUEST_MARKS: "on" };
    // (`acc-grant-id-0123456789` is a grant's id here)
    expect(guestLabelOf({ SYLO_ENV: "staging", ...on }, marks, "acc-grant-id-0123456789")).toBe("Dana");
    expect(guestLabelOf({ SYLO_ENV: "local", ...on }, marks, "acc-grant-id-0123456789")).toBe("Dana");
    expect(guestLabelOf({ SYLO_ENV: "staging", ...on }, marks, "other")).toBeUndefined();
    // a mark stored where marks are not taken makes no guest
    expect(guestLabelOf({ SYLO_ENV: "staging" }, marks, "acc-grant-id-0123456789")).toBeUndefined();
    expect(guestLabelOf({ SYLO_ENV: "production", ...on }, marks, "acc-grant-id-0123456789")).toBeUndefined();
    expect(guestLabelOf({ SYLO_ENV: "home", ...on }, marks, "acc-grant-id-0123456789")).toBeUndefined();
    expect(guestLabelOf(on, marks, "acc-grant-id-0123456789")).toBeUndefined();
    expect(guestLabelOf({ SYLO_ENV: "staging", ...on }, marks, undefined)).toBeUndefined();
  });

  it("takes a mark only on the deployment that says it marks, and only a well-formed one", () => {
    expect(guestsMarkable({ SYLO_ENV: "staging", GUEST_MARKS: "on" })).toBe(true);
    expect(guestsMarkable({ SYLO_ENV: "staging" })).toBe(false);
    expect(guestsMarkable({ SYLO_ENV: "production", GUEST_MARKS: "on" })).toBe(false);
    expect(guestsMarkable({ SYLO_ENV: "home", GUEST_MARKS: "on" })).toBe(false);
    expect(readGuestMark(JSON.stringify({ grant: "acc-grant-id-0123456789", label: "Dana" }))).toEqual({ grant: "acc-grant-id-0123456789", label: "Dana" });
    expect(readGuestMark(JSON.stringify({ grant: "short", label: "Dana" }))).toBeUndefined();
    expect(readGuestMark(JSON.stringify({ grant: "acc-grant-id-0123456789", label: "bad<label>" }))).toBeUndefined();
    expect(readGuestMark("not json")).toBeUndefined();
  });

  it("keeps a mark per grant, and a mark made again replaces its label", () => {
    const marks = new GuestMarks(memory());
    marks.mark("grant-id-number-0001", "G");
    marks.mark("grant-id-number-0001", "H");
    expect(marks.labelOf("grant-id-number-0001")).toBe("H");
    expect(marks.labelOf("grant-id-number-0002")).toBeUndefined();
  });
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly browser: TestBrowser;
  readonly grant: SignedRoutine;
}

async function world(label: string | undefined): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = person.grant(browser.publicKey, {});
  backend.putDeposit(person, grant);
  // the person's device marks one login, by its grant's id, before the browser connects: no other login of the account is a guest
  (globalThis as { guestMarks?: string | undefined }).guestMarks = "on";
  if (label !== undefined) {
    expect(await syloStub(modes, person.name).guestMark(person.name, { grant: encodeBase64url(grant.id), label })).toBe("marked");
  }
  return { person, backend, browser, grant };
}

function welcomeOf(frames: readonly ServerFrame[]): Extract<ServerFrame, { type: "welcome" }> {
  const welcome = frames.find((frame) => frame.type === "welcome");
  if (welcome?.type !== "welcome") {
    throw new Error("no welcome");
  }
  return welcome;
}

const GUEST_CAPS = ["guest_view", "data_plane", "remote_any_client", "remote_session_attach", "code_session_first"];

/** A browser's connection to the object that reads the guest list, proved with its grant; the frames its proof was answered with. */
async function login(w: World, caps: readonly string[]) {
  const device = await connectCompanion(w.person.name, encodeBase64url(w.grant.id), undefined, modes);
  device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: [...caps] } as never);
  const welcome = welcomeOf(await device.drain());
  const proof = await w.browser.proof({
    account: w.person.account,
    grant: w.grant.id,
    activationKey: welcome.activationKey ?? "",
    challenge: welcome.challenge ?? "",
  });
  device.send({ type: "companion", grant: w.grant.intent, proof });
  return { device, first: welcome };
}

/** The person's computer, linked and connected under the same object, with a scripted code host that lists `sessions`. */
async function mac(person: TestPerson) {
  const response = await syloStub(modes, person.name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const socket = response.webSocket;
  const fake = new FakeCodeHost({
    hostId: "mac-a",
    secret: "s".repeat(43),
    script: [],
    first: {},
    sessions: [
      { session: OTHER, folder: FOLDER, first: "The owner's own work", state: "waiting", minutes: 3 },
      { session: MINE, folder: FOLDER, first: "Add a README", state: "waiting", minutes: 1 },
    ],
    ops: [...CODE_OPS, "code_session_first", "code_session_name", "code_session_title", "code_peer_allow"],
  });
  let answering = Promise.resolve();
  socket.addEventListener("message", (event) => {
    const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
    if (decoded.ok && decoded.frame.type === "host_call") {
      const call = decoded.frame;
      answering = answering.then(async () => {
        const { result, reports } = await fake.receive(call);
        for (const frame of [result, ...reports]) {
          socket.send(encodeHostFrame(frame));
        }
      });
    }
  });
  socket.accept();
  for (const frame of fake.hello()) {
    socket.send(encodeHostFrame(frame));
  }
  return fake;
}

const answerOf = async (device: Device, requestId: string) =>
  (await device.until((frame) => "requestId" in frame && frame.requestId === requestId, WAIT_MS)).frame;

describe("a guest login", () => {
  it("is a full client and companion that also carries the guest tag, is told guest_view, and hears what every client hears", async () => {
    const w = await world("Dana");
    const { device, first } = await login(w, GUEST_CAPS);
    expect(first.caps).toContain("guest_view");
    await device.until((frame) => frame.type === "welcome" && frame.latestSeq !== undefined, WAIT_MS);
    await mac(w.person);
    await vi.waitFor(async () => {
      const tags = await runInDurableObject(syloStub(modes, w.person.name), (_i, state) => ({
        guest: state.getWebSockets(GUEST_TAG).length,
        client: state.getWebSockets(CLIENT_TAG).length,
        companion: state.getWebSockets(COMPANION_TAG).length,
      }));
      expect(tags).toEqual({ guest: 1, client: 1, companion: 1 });
    });
    // a computer connecting is a broadcast: a guest hears it as any client does, with nothing of its own to receive it
    const told = await device.until((frame) => frame.type === "hosts" && frame.hosts.some((host) => host.hostId === "mac-a"), WAIT_MS);
    expect(told.frame.type).toBe("hosts");
  }, 90_000);

  it("is not a guest on another login of the same account: it is a full companion with the grant's name unlisted", async () => {
    const w = await world("Dana");
    const other = await TestBrowser.create();
    const grant = w.person.grant(other.publicKey, {});
    w.backend.putDeposit(w.person, grant);
    const { device, first } = await login({ ...w, browser: other, grant }, GUEST_CAPS);
    expect(first.caps ?? []).not.toContain("guest_view");
    await mac(w.person);
    expect((await device.until((frame) => frame.type === "hosts", WAIT_MS)).frame.type).toBe("hosts");
    const tags = await runInDurableObject(syloStub(modes, w.person.name), (_i, state) => ({
      guest: state.getWebSockets(GUEST_TAG).length,
      client: state.getWebSockets(CLIENT_TAG).length,
    }));
    expect(tags).toEqual({ guest: 0, client: 1 });
  }, 90_000);

  it("is closed refused when its hello did not name guest_view", async () => {
    const w = await world("Dana");
    const device = await connectCompanion(w.person.name, encodeBase64url(w.grant.id), undefined, modes);
    device.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0", caps: ["data_plane"] } as never);
    const closed = await Promise.race([device.closed, new Promise<undefined>((resolve) => setTimeout(resolve, WAIT_MS))]);
    expect(closed).toBeDefined();
  }, 60_000);

  it("refuses a mark where the deployment does not mark, and the login stays a full companion", async () => {
    const w = await world(undefined);
    (globalThis as { guestMarks?: string | undefined }).guestMarks = undefined;
    const other = new TestPerson();
    expect(await syloStub(modes, other.name).guestMark(other.name, { grant: encodeBase64url(w.grant.id), label: "Dana" })).toBe("refused");
  });

  it("is a full companion as before for a login nothing marked, and never told guest_view, even asking for it", async () => {
    const w = await world(undefined);
    const { device, first } = await login(w, GUEST_CAPS);
    expect(first.caps ?? []).not.toContain("guest_view");
    await mac(w.person);
    const hosts = await device.until((frame) => frame.type === "hosts", WAIT_MS);
    expect(hosts.frame.type).toBe("hosts");
    const tags = await runInDurableObject(syloStub(modes, w.person.name), (_i, state) => ({
      guest: state.getWebSockets(GUEST_TAG).length,
      client: state.getWebSockets(CLIENT_TAG).length,
    }));
    expect(tags).toEqual({ guest: 0, client: 1 });
  }, 90_000);

  it("takes the frames any login takes: its own start reaches the computer once, and its list is the computer's whole, the owner's sessions with it", async () => {
    const w = await world("Dana");
    const host = await mac(w.person);
    const { device } = await login(w, GUEST_CAPS);
    await device.until((frame) => frame.type === "welcome" && frame.latestSeq !== undefined, WAIT_MS);
    device.send({ type: "remote_start", requestId: "st-1", hostId: "mac-a", folder: FOLDER, text: "Add a README", session: MINE } as ClientFrame);
    expect(await answerOf(device, "st-1")).toMatchObject({ type: "remote_result", outcome: "ok" });
    expect(host.startedSessions.filter((started) => started.session === MINE)).toHaveLength(1);
    device.send({ type: "remote_list", requestId: "l-1" } as ClientFrame);
    const listed = await answerOf(device, "l-1");
    expect((listed as Extract<ServerFrame, { type: "remote_sessions" }>).sessions.map((each) => each.session)).toEqual(expect.arrayContaining([MINE, OTHER]));
  }, 120_000);
});
