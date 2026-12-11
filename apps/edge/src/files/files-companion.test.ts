// The person's Files read in a browser, end to end in workerd (client protocol, rules 253, 771 and 777 to 780): a browser under a grant that names
// `files` lists the person's files, fetches their bytes and reads their storage with no full device connected, is told of each file kept and
// deleted, may not delete one, and is held to the same 30 reads a minute as a device; the bytes come off the backend under the grant's own intent.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Files } from "@sylo/cli/context";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { FILES_MINOR, type FileRef } from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_VERSION, syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "../test-backend.ts";
import { connect, connectCompanion, type Device } from "../test-device.ts";
import type { FilesDesk } from "./files-desk.ts";

// The Sylo keeps its Files desk to itself, so the test takes the one it makes to keep a file there as a device's save would.
const desks = vi.hoisted(() => ({ made: [] as unknown[] }));
vi.mock("./files-desk.ts", async (original) => {
  const real = await original<typeof import("./files-desk.ts")>();
  return {
    ...real,
    // biome-ignore lint/style/useNamingConvention: the module's export is named so.
    FilesDesk: class extends real.FilesDesk {
      constructor(host: ConstructorParameters<typeof real.FilesDesk>[0]) {
        super(host);
        desks.made.push(this);
      }
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 8_000;
/** A grant redeemed at the key-release Worker and a file sealed and stored take a moment in workerd. */
const TEST_MS = 20_000;
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const SCOPES = ["connectors", "conversation", "core", "files"] as const;
const encoder = new TextEncoder();

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface World {
  readonly backend: TestBackend;
  readonly person: TestPerson;
  readonly browser: TestBrowser;
  readonly grant: ReturnType<TestPerson["grant"]>;
}

/** A person whose account lists `files`, and a browser holding the grant a device signed for it, naming `scopes`. */
async function world(scopes: readonly string[] = SCOPES): Promise<World> {
  const person = new TestPerson([...SCOPES]);
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = person.grant(browser.publicKey, { scopes });
  backend.putDeposit(person, grant);
  return { backend, person, browser, grant };
}

/** The browser's connection, opened at the Files minor and proved: no full device has been connected. */
async function openBrowser(w: World): Promise<Device> {
  const device = await connectCompanion(w.person.name, encodeBase64url(w.grant.id));
  const welcome = (await device.open(0, FILES_MINOR)).find((frame) => frame.type === "welcome");
  if (welcome?.type !== "welcome") {
    throw new Error("no welcome");
  }
  const proof = await w.browser.proof({
    account: w.person.account,
    grant: w.grant.id,
    activationKey: welcome.activationKey ?? "",
    challenge: welcome.challenge ?? "",
  });
  device.send({ type: "companion", grant: w.grant.intent, proof });
  await device.answered();
  return device;
}

/** Keeps `bytes` as a file of the person's own, under whatever key the object holds, and returns its id once the backend has it. */
async function keep(w: World, name: string, bytes: Uint8Array): Promise<string> {
  const desk = desks.made.at(-1) as FilesDesk;
  const inside = <T>(run: (files: Files) => Promise<T>): Promise<T> =>
    runInDurableObject(syloStub(env, w.person.name), () => run(desk.filesFor({ key: "test", owners: () => true })));
  const saved = await inside((files) => files.save({ bytes, name, media: "text/csv", source: { kind: "device" } }));
  if (!saved.ok) {
    throw new Error(`the file was not kept: ${saved.why}`);
  }
  await vi.waitFor(async () => expect((await inside((files) => files.info(saved.entry.id)))?.waiting).toBe(false), { timeout: WAIT_MS });
  return saved.entry.id;
}

const CSV = encoder.encode("name,total\nzanzibar,412\n");

function fileFrames(device: Device): FileRef[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "file" ? [frame.file] : []));
}

/** The answer to `requestId`, or the refusal that came instead: a frame the server will not take is an `error`, and says so at once. */
async function answer<T extends ServerFrame["type"]>(device: Device, type: T, requestId: string, since = 0): Promise<Extract<ServerFrame, { type: T }>> {
  const found = await vi.waitFor(
    () => {
      const arrival = device.arrivals
        .slice(since)
        .find(({ frame }) => frame.type === "error" || (frame.type === type && "requestId" in frame && frame.requestId === requestId));
      if (arrival === undefined) {
        throw new Error("not arrived yet");
      }
      return arrival.frame;
    },
    { timeout: WAIT_MS },
  );
  if (found.type === "error") {
    throw new Error(`refused ${found.code}`);
  }
  return found as Extract<ServerFrame, { type: T }>;
}

describe("the person's Files in a browser under a grant that names files", { timeout: TEST_MS }, () => {
  it("lists a file, fetches its bytes and reads the storage with no full device connected", async () => {
    const w = await world();
    const browser = await openBrowser(w);
    const id = await keep(w, "totals.csv", CSV);

    browser.send({ type: "files_list", requestId: "l-1" }, { type: "usage_get", requestId: "u-1" }, { type: "file_get", requestId: "g-1", id });
    const page = await answer(browser, "files_page", "l-1");
    expect(page.code).toBeUndefined();
    expect(page.files.map((file) => file.name)).toEqual(["totals.csv"]);
    const usage = await answer(browser, "usage", "u-1");
    expect(usage.code).toBeUndefined();
    expect(usage.used).toBeGreaterThanOrEqual(CSV.length);
    const parts = await browser.until((frame) => frame.type === "file_body" && frame.requestId === "g-1" && frame.part === frame.parts, WAIT_MS);
    const body = browser.arrivals.flatMap(({ frame }) => (frame.type === "file_body" && frame.requestId === "g-1" ? [frame] : []));
    expect(parts.frame).toMatchObject({ type: "file_body", id });
    expect(body.every((part) => part.code === undefined)).toBe(true);
    const held = body.map((part) => decodeBase64url(part.data ?? "") ?? new Uint8Array());
    expect(new TextDecoder().decode(new Uint8Array(held.flatMap((chunk) => [...chunk])))).toBe(new TextDecoder().decode(CSV));
  });

  it("is told of each file kept and of each file deleted from a device, and may not delete one itself", async () => {
    const w = await world();
    const browser = await openBrowser(w);
    const id = await keep(w, "totals.csv", CSV);
    await vi.waitFor(() => expect(fileFrames(browser).map((file) => file.id)).toContain(id), { timeout: WAIT_MS });

    browser.send({ type: "file_delete", opId: "d-1", id });
    const errors = (await browser.drain()).filter((frame) => frame.type === "error" || frame.type === "files_result");
    expect(errors).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
    const since = browser.arrivals.length;
    browser.send({ type: "files_list", requestId: "l-1" });
    expect((await answer(browser, "files_page", "l-1", since)).files.map((file) => file.id)).toEqual([id]);

    // a full device deletes it: the browser hears it gone, and no longer lists it
    const phone = await connect(w.person.name);
    await phone.open(0, FILES_MINOR);
    phone.send({ type: "file_delete", opId: "d-2", id });
    expect((await phone.until((frame) => frame.type === "files_result" && frame.opId === "d-2", WAIT_MS)).frame).toMatchObject({ outcome: "done" });
    await browser.until((frame) => frame.type === "file_gone" && frame.id === id, WAIT_MS);
    browser.send({ type: "files_list", requestId: "l-2" });
    expect((await answer(browser, "files_page", "l-2", since)).files).toEqual([]);
  });

  it("is never answered busy for a count of reads: far past the old 30 a minute, the last list answers", async () => {
    const w = await world();
    const browser = await openBrowser(w);
    for (let n = 0; n < 100; n++) {
      browser.send({ type: "files_list", requestId: `l-${n}` });
    }
    expect((await answer(browser, "files_page", "l-99")).code).toBeUndefined();
    expect((await answer(browser, "files_page", "l-0")).code).toBeUndefined();
  });

  it("is told no_keys at once under a grant that names no files, and never asks a device for the key", async () => {
    const w = await world(["connectors", "conversation", "core"]);
    const phone = await connect(w.person.name);
    await phone.open(0, FILES_MINOR);
    const browser = await openBrowser(w);
    const since = browser.arrivals.length;
    const id = `f${"A".repeat(21)}`;
    browser.send({ type: "files_list", requestId: "l-1" }, { type: "usage_get", requestId: "u-1" }, { type: "file_get", requestId: "g-1", id });
    expect((await answer(browser, "files_page", "l-1", since)).code).toBe("no_keys");
    expect((await answer(browser, "usage", "u-1", since)).code).toBe("no_keys");
    expect((await answer(browser, "file_body", "g-1", since)).code).toBe("no_keys");
    expect((await phone.drain()).filter((frame) => frame.type === "intent_request")).toEqual([]);
  });

  it("is not given the files of a key some other grant holds: a grant that names no files reads none and hears of none", async () => {
    // one browser under a grant that names files, so the object holds the key; another under a grant that does not
    const w = await world();
    const full = await openBrowser(w);
    const id = await keep(w, "totals.csv", CSV);
    const other = await TestBrowser.create();
    const bare = w.person.grant(other.publicKey, { scopes: ["connectors", "conversation", "core"] });
    w.backend.putDeposit(w.person, bare);
    const second = { ...w, browser: other, grant: bare };
    const narrow = await openBrowser(second);

    narrow.send({ type: "files_list", requestId: "l-1" }, { type: "usage_get", requestId: "u-1" }, { type: "file_get", requestId: "g-1", id });
    expect((await answer(narrow, "files_page", "l-1")).code).toBe("no_keys");
    expect((await answer(narrow, "usage", "u-1")).code).toBe("no_keys");
    expect((await answer(narrow, "file_body", "g-1")).code).toBe("no_keys");
    // the browser whose grant names files still reads, and only it is told of the next file kept or the one gone
    full.send({ type: "files_list", requestId: "l-f" });
    expect((await answer(full, "files_page", "l-f")).files.map((file) => file.id)).toEqual([id]);
    const before = narrow.arrivals.length;
    const secondId = await keep(w, "more.csv", CSV);
    await vi.waitFor(() => expect(fileFrames(full).map((file) => file.id)).toContain(secondId), { timeout: WAIT_MS });
    expect(fileFrames(narrow).filter((file) => file.id === secondId)).toEqual([]);
    expect(narrow.arrivals.slice(before).filter(({ frame }) => frame.type === "file" || frame.type === "file_gone")).toEqual([]);
  });
});
