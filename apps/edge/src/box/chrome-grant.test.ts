// A paired Chrome extension's admission, in workerd and through the object's real connection route: the edge welcomes a connection with a
// challenge, and the extension is let in only by a hands proof its session key signed over it, under a grant a device signed. A wrong proof, a
// proof for another connection, a grant of another kind, a host id that is not the grant's, a grant that ran out and one that was cancelled are
// refused, a grant that ends closes the connection at once, and no secret ever passes for a proven host.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GRANT_HEADER, ROLE_HEADER, USER_ID_HEADER } from "../connect.ts";
import worker from "../main.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../test-backend.ts";
import { connect } from "../test-device.ts";
import { ChromeGrants, offersSignedKey } from "./chrome-grant.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const WAIT_MS = 10_000;
const HOUR = 3_600_000;

afterEach(() => {
  vi.restoreAllMocks();
});

/** Sends the Workers' requests for the backend's address to `backend`; undone after each test. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

/** The extension's session key: ECDSA P-256, not extractable, as WebCrypto makes it. */
class Extension {
  readonly publicKey: Uint8Array;
  readonly #privateKey: CryptoKey;

  private constructor(publicKey: Uint8Array, privateKey: CryptoKey) {
    this.publicKey = publicKey;
    this.#privateKey = privateKey;
  }

  static async create(): Promise<Extension> {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair;
    return new Extension(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), pair.privateKey);
  }

  /** The hands proof for a welcome (crypto objects spec, rule 201), made as the extension makes it. */
  async proof(person: TestPerson, grantId: Uint8Array, welcome: { readonly activation: string; readonly challenge: string }): Promise<string> {
    const activation = person.crypto.decodeObject("activation-key", decodeBase64url(welcome.activation) ?? new Uint8Array());
    if (!activation.ok) {
      throw new Error(activation.code);
    }
    const prepared = person.crypto.prepareHands({
      account: person.account,
      grant: grantId,
      browser: this.publicKey,
      aud: activation.id,
      challenge: decodeBase64url(welcome.challenge) ?? new Uint8Array(),
    });
    if (!prepared.ok) {
      throw new Error(prepared.code);
    }
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.#privateKey, prepared.message.slice());
    const finished = person.crypto.finishHands({ body: prepared.body, browser: this.publicKey, signature: new Uint8Array(signature) });
    if (!finished.ok) {
      throw new Error(finished.code);
    }
    return encodeBase64url(finished.proof);
  }
}

interface Granted {
  readonly bytes: Uint8Array;
  readonly id: Uint8Array;
  readonly text: string;
}

/** The grant the approving phone signs (kind hands, no scopes, the extension's key, the name of the computer), 7 days unless `exp` says. */
function handsGrant(
  person: TestPerson,
  browser: Uint8Array,
  options: { readonly label?: string; readonly exp?: number; readonly kind?: "hands" | "web" } = {},
): Granted {
  const now = Date.now();
  const hands = options.kind !== "web";
  const members = {
    kind: options.kind ?? "hands",
    account: person.account,
    bundle: person.chain.last().head,
    scopes: hands
      ? []
      : [
          { scope: "conversation", epoch: 1 },
          { scope: "core", epoch: 1 },
        ],
    nbf: now - 1000,
    exp: options.exp ?? now - 1000 + 7 * 24 * HOUR,
    ...(hands ? { ext: { label: options.label ?? "Work Mac" } } : { reads: 1000, releases: 100 }),
    browser,
  };
  const signed = person.device.sign("intent", members, "passcode");
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  const decoded = person.crypto.decodeObject("intent", signed.signed);
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  return { bytes: signed.signed, id: decoded.id, text: encodeBase64url(signed.signed) };
}

/** The extension's end of its connection: every text frame it got, and how it was closed. */
class Link {
  readonly frames: Record<string, unknown>[] = [];
  readonly closed: Promise<CloseEvent>;
  readonly #socket: WebSocket;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => void this.frames.push(JSON.parse(String(event.data)) as Record<string, unknown>));
    this.closed = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    socket.accept();
  }

  send(frame: unknown): void {
    this.#socket.send(JSON.stringify(frame));
  }

  close(): void {
    this.#socket.close(1000, "test");
  }

  async welcome(): Promise<{ readonly activation: string; readonly challenge: string }> {
    await vi.waitFor(() => expect(this.frames.length).toBeGreaterThan(0), { timeout: WAIT_MS });
    const first = this.frames[0];
    if (first?.type !== "box_welcome" || typeof first.activation !== "string" || typeof first.challenge !== "string") {
      throw new Error("the first frame was no welcome");
    }
    return { activation: first.activation, challenge: first.challenge };
  }

  types(): unknown[] {
    return this.frames.map((frame) => frame.type);
  }
}

/** `tokenGrant` is the grant a paired extension's token names, which the edge Worker passes on. */
async function connectLink(name: string, tokenGrant?: string): Promise<Link> {
  const response = await syloStub(env, name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: name, [ROLE_HEADER]: "box", ...(tokenGrant === undefined ? {} : { [GRANT_HEADER]: tokenGrant }) },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  return new Link(response.webSocket);
}

interface World {
  readonly person: TestPerson;
  readonly extension: Extension;
  readonly grant: Granted;
}

async function world(options: Parameters<typeof handsGrant>[2] = {}): Promise<World> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const extension = await Extension.create();
  return { person, extension, grant: handsGrant(person, extension.publicKey, options) };
}

/** Connects, reads the welcome, and answers it as the extension does (`as` changes what it answers with). */
async function admit(
  w: World,
  as: {
    readonly proofFor?: Uint8Array;
    readonly proofBy?: Extension;
    readonly hostId?: string;
    readonly grant?: Granted;
    readonly other?: Link;
    readonly tokenGrant?: string;
    readonly machine?: string;
    readonly start?: string;
  } = {},
): Promise<Link> {
  const link = await connectLink(w.person.name, as.tokenGrant);
  const welcome = await (as.other ?? link).welcome();
  const grant = as.grant ?? w.grant;
  const proof = await (as.proofBy ?? w.extension).proof(w.person, as.proofFor ?? grant.id, welcome);
  link.send({
    v: 1,
    type: "box_admit",
    hostId: as.hostId ?? encodeBase64url(grant.id),
    grant: grant.text,
    proof,
    start: as.start ?? START,
    ...(as.machine === undefined ? {} : { machine: as.machine }),
  });
  return link;
}

/** The hosts the object linked, and the grants it holds, as its storage keeps them. */
function stored(name: string): Promise<{
  readonly hosts: readonly { hostId: string; platform: string; secretHash: string; machine?: string }[];
  readonly grants: Record<string, unknown>[];
}> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => ({
    hosts: (state.storage.kv.get("hosts") ?? []) as { hostId: string; platform: string; secretHash: string; machine?: string }[],
    grants: state.storage.sql.exec("SELECT grant_id, device, exp, label, ended_at, reason FROM chrome_grants").toArray(),
  }));
}

async function edgeCancel(person: TestPerson, cancel: Uint8Array | { readonly head: Uint8Array }): Promise<Response> {
  const body = cancel instanceof Uint8Array ? { cancel: encodeBase64url(cancel) } : { head: encodeBase64url(cancel.head) };
  const request = new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(person.account)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return worker.fetch(request, env as unknown as Parameters<typeof worker.fetch>[1]);
}

describe("a paired Chrome extension's admission", () => {
  it("welcomes a connection with the activation key and a challenge, and lets in a proof that verifies: the host is the grant's id, a Chrome host", async () => {
    const w = await world({ label: "Work Mac" });
    const link = await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    const { hosts, grants } = await stored(w.person.name);
    expect(hosts[0]).toMatchObject({ hostId: encodeBase64url(w.grant.id), platform: "chrome", secretHash: "proven" });
    await vi.waitFor(() => expect(link.types()).toEqual(["box_welcome", "box_admitted"]), { timeout: WAIT_MS });
    expect(grants).toMatchObject([{ grant_id: encodeBase64url(w.grant.id), label: "Work Mac", ended_at: null }]);
    // Still open: nothing closed it.
    await expect(Promise.race([link.closed, new Promise((resolve) => setTimeout(() => resolve("open"), 300))])).resolves.toBe("open");
  });

  it("says in its welcome that it reads the windows an admission lists and the note that a view ended in the browser (`sync`), beside `views` and `machine`", async () => {
    const w = await world({ label: "Work Mac" });
    const link = await connectLink(w.person.name);
    await link.welcome();
    expect(link.frames[0]).toMatchObject({ type: "box_welcome", machine: true, views: true, sync: true, resumes: true });
  });

  it("keeps the signed grant a proven Chrome admitted under and gives it back while the grant lives, for a viewer to check (client protocol rule 766)", async () => {
    const w = await world({ label: "Work Mac" });
    await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    const id = encodeBase64url(w.grant.id);
    const read = await runInDurableObject(syloStub(env, w.person.name), (_instance, state) => {
      const grants = new ChromeGrants({
        storage: state.storage,
        now: () => Date.now(),
        cancelled: () => [],
        verify: async () => ({ ok: false, code: "unused" }),
        signed: async () => ({ ok: true }),
        activationKey: () => new Uint8Array(32),
        link: () => true,
        forgotten: () => false,
        over: () => undefined,
        unlink: () => undefined,
        randomBytes: (count) => new Uint8Array(count),
        log: () => undefined,
      });
      const live = grants.grantOf(id);
      const unknown = grants.grantOf("a-grant-this-edge-never-saw");
      grants.end(id, "ended");
      return { live: live === undefined ? undefined : encodeBase64url(live), unknown, ended: grants.grantOf(id) };
    });
    // the very bytes the extension proved: the edge reads and rewrites none of them
    expect(read).toEqual({ live: w.grant.text, unknown: undefined, ended: undefined });
  });

  it("says in its welcome that it reads a machine, and keeps the one a proven browser reports with its link", { timeout: 20_000 }, async () => {
    const w = await world({ label: "Work Mac" });
    const link = await admit(w, { machine: "machine-1" });
    await vi.waitFor(() => expect(link.types()).toEqual(["box_welcome", "box_admitted"]), { timeout: WAIT_MS });
    expect(link.frames[0]).toMatchObject({ type: "box_welcome", machine: true });
    await vi.waitFor(
      async () =>
        expect((await stored(w.person.name)).hosts[0]).toMatchObject({ hostId: encodeBase64url(w.grant.id), platform: "chrome", machine: "machine-1" }),
      {
        timeout: WAIT_MS,
      },
    );
  });

  it("admits a proven browser whose machine is no id, without it, rather than refusing it", { timeout: 20_000 }, async () => {
    const w = await world({ label: "Work Mac" });
    const link = await admit(w, { machine: "not an id!" });
    await vi.waitFor(() => expect(link.types()).toEqual(["box_welcome", "box_admitted"]), { timeout: WAIT_MS });
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    expect((await stored(w.person.name)).hosts[0]).not.toHaveProperty("machine");
    await expect(Promise.race([link.closed, new Promise((resolve) => setTimeout(() => resolve("open"), 300))])).resolves.toBe("open");
  });

  it("lists the host online once it is admitted, offline when its connection drops, and online again when it connects again", async () => {
    // A development link in a Sylo with no backend: the same admission hook, with no grant and so no label.
    const name = "chrome-host-listed";
    const device = await connect(name);
    expect(await device.open(0, 1)).toContainEqual({ type: "hosts", hosts: [] });
    const secret = "s".repeat(43);
    const first = await connectLink(name);
    first.send({ v: 1, type: "box_admit", hostId: "dev-chrome", secret, start: START });
    const online = await device.until((each) => each.type === "hosts" && each.hosts[0]?.state === "ready", WAIT_MS);
    expect(online.frame).toEqual({
      type: "hosts",
      hosts: [{ hostId: "dev-chrome", platform: "chrome", state: "ready", since: expect.any(Number), linkedAt: expect.any(Number) }],
    });
    first.close();
    await device.until((each) => each.type === "hosts" && each.hosts[0]?.state === "offline", WAIT_MS);
    const second = await connectLink(name);
    second.send({ v: 1, type: "box_admit", hostId: "dev-chrome", secret, start: START });
    await vi.waitFor(() => expect(device.arrivals.filter((each) => each.frame.type === "hosts" && each.frame.hosts[0]?.state === "ready")).toHaveLength(2), {
      timeout: WAIT_MS,
    });
  }, 30_000);

  it("refuses a proof another session key signed, with 1008, and links nothing", async () => {
    const w = await world();
    const link = await admit(w, { proofBy: await Extension.create() });
    expect((await link.closed).code).toBe(1008);
    expect((await stored(w.person.name)).hosts).toEqual([]);
  });

  it("refuses a proof made for another connection's challenge", async () => {
    const w = await world();
    const earlier = await connectLink(w.person.name);
    const link = await admit(w, { other: earlier });
    expect((await link.closed).code).toBe(1008);
    expect((await stored(w.person.name)).hosts).toEqual([]);
  });

  it("refuses a host id that is not the grant's, and a proof naming another grant", async () => {
    const w = await world();
    const wrongHost = await admit(w, { hostId: encodeBase64url(new Uint8Array(32).fill(7)) });
    expect((await wrongHost.closed).code).toBe(1008);
    const wrongGrant = await admit(w, { proofFor: new Uint8Array(32).fill(7) });
    expect((await wrongGrant.closed).code).toBe(1008);
    expect((await stored(w.person.name)).hosts).toEqual([]);
  });

  it("lets in a connection whose token names the same grant, and refuses one whose token names another grant or that comes with a secret", async () => {
    const w = await world();
    const named = encodeBase64url(w.grant.id);
    const good = await admit(w, { tokenGrant: named });
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    await expect(Promise.race([good.closed, new Promise((resolve) => setTimeout(() => resolve("open"), 300))])).resolves.toBe("open");
    const other = await admit(w, { tokenGrant: encodeBase64url(new Uint8Array(32).fill(9)) });
    expect((await other.closed).code).toBe(1008);
    const secret = await connectLink(w.person.name, named);
    await secret.welcome();
    secret.send({ v: 1, type: "box_admit", hostId: named, secret: "a-secret-of-some-length-0123456789", start: START });
    expect((await secret.closed).code).toBe(1008);
  }, 20_000);

  it("ends the grant as lost when its own connection says the key is gone, and says so until a Chrome is paired again; a frame for another grant, or from a connection whose token names none, changes nothing", async () => {
    const w = await world({ label: "Work Mac" });
    const named = encodeBase64url(w.grant.id);
    const first = await admit(w, { tokenGrant: named });
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    first.close();
    const lostLabel = () =>
      runInDurableObject(syloStub(env, w.person.name), (_instance, state) =>
        new ChromeGrants({
          storage: state.storage,
          now: () => Date.now(),
          cancelled: () => [],
          verify: async () => ({ ok: false, code: "unused" }),
          signed: async () => ({ ok: true }),
          activationKey: () => new Uint8Array(32),
          link: () => true,
          forgotten: () => false,
          over: () => undefined,
          unlink: () => undefined,
          randomBytes: (count) => new Uint8Array(count),
          log: () => undefined,
        }).lostLabel(),
      );
    // Not from a connection whose token names no grant, nor for another grant than the token's.
    const unnamed = await connectLink(w.person.name);
    await unnamed.welcome();
    unnamed.send({ v: 1, type: "box_lost", hostId: named, reason: "key_gone" });
    expect((await unnamed.closed).code).toBe(1008);
    const another = await connectLink(w.person.name, encodeBase64url(new Uint8Array(32).fill(9)));
    await another.welcome();
    another.send({ v: 1, type: "box_lost", hostId: named, reason: "key_gone" });
    expect((await another.closed).code).toBe(1008);
    expect((await stored(w.person.name)).grants).toMatchObject([{ ended_at: null }]);
    expect(await lostLabel()).toBeUndefined();
    // From the connection the grant's token opened, in place of the answer to the welcome.
    const link = await connectLink(w.person.name, named);
    await link.welcome();
    link.send({ v: 1, type: "box_lost", hostId: named, reason: "key_gone" });
    expect((await link.closed).code).toBe(1000);
    await vi.waitFor(async () => expect((await stored(w.person.name)).grants).toMatchObject([{ reason: "lost" }]), { timeout: WAIT_MS });
    expect((await stored(w.person.name)).grants[0]?.ended_at).not.toBeNull();
    expect(await lostLabel()).toBe("Work Mac");
  }, 30_000);

  it("closes with a code to try again on, never 1008, when the person's chain can't be had now, and links nothing; the same proof is let in when it can", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const extension = await Extension.create();
    const w: World = { person, extension, grant: handsGrant(person, extension.publicKey) };
    backend.outage = "unavailable";
    const down = await admit(w);
    const closed = await down.closed;
    expect(closed.code).toBe(1013);
    expect(down.frames.filter((frame) => frame.type === "box_end")).toEqual([]);
    expect((await stored(person.name)).hosts).toEqual([]);
    backend.outage = undefined;
    const back = await admit(w);
    await vi.waitFor(() => expect(back.types()).toContain("box_admitted"), { timeout: WAIT_MS });
    back.close();
  }, 20_000);

  it("refuses a web grant, which is not a hands grant", async () => {
    const w = await world({ kind: "web" });
    const link = await admit(w);
    expect((await link.closed).code).toBe(1008);
    expect((await stored(w.person.name)).hosts).toEqual([]);
  });

  it("answers a grant that ran out with box_end expired, and closes", async () => {
    const w = await world({ exp: Date.now() - 500 });
    const link = await admit(w);
    expect((await link.closed).code).toBe(1008);
    expect(link.frames.filter((frame) => frame.type === "box_end")).toEqual([{ v: 1, type: "box_end", reason: "expired" }]);
  });

  it("closes a live connection at once when a device cancels the grant, tells it why, and refuses it after", async () => {
    const w = await world();
    const link = await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    const answered = await edgeCancel(w.person, w.person.cancel({ intent: w.grant.id }));
    expect(answered.status).toBe(200);
    expect((await link.closed).code).toBe(1008);
    expect(link.frames.filter((frame) => frame.type === "box_end")).toEqual([{ v: 1, type: "box_end", reason: "ended" }]);
    const { hosts, grants } = await stored(w.person.name);
    expect(hosts).toEqual([]);
    expect(grants).toMatchObject([{ reason: "ended" }]);
    const again = await admit(w);
    expect((await again.closed).code).toBe(1008);
    expect(again.frames.filter((frame) => frame.type === "box_end")).toEqual([{ v: 1, type: "box_end", reason: "ended" }]);
  });

  it("cuts a live connection off when a new head lists its signer's device under other keys, though the device is not removed; one whose key stands is left", async () => {
    const w = await world();
    const link = await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    // A head that lists the same device with the same keys, a new epoch only, ends nothing.
    expect(await edgeCancel(w.person, { head: w.person.addEpoch("conversation", 2) })).toHaveProperty("status", 200);
    await expect(Promise.race([link.closed, new Promise((resolve) => setTimeout(() => resolve("open"), 500))])).resolves.toBe("open");
    expect((await stored(w.person.name)).grants).toMatchObject([{ ended_at: null }]);
    // The next head replaces the device's keys: the grant they signed no longer verifies, so it ends as removed, with the connection told and closed.
    expect(await edgeCancel(w.person, { head: w.person.replaceKeys() })).toHaveProperty("status", 200);
    expect((await link.closed).code).toBe(1008);
    expect(link.frames.filter((frame) => frame.type === "box_end")).toEqual([{ v: 1, type: "box_end", reason: "removed" }]);
    const { hosts, grants } = await stored(w.person.name);
    expect(hosts).toEqual([]);
    expect(grants).toMatchObject([{ reason: "removed" }]);
  });
  it("tells a live connection removed when the person forgets the browser in the app, and closes it; a later try is told the same", async () => {
    const w = await world();
    const link = await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    const device = await connect(w.person.name);
    device.send({ type: "hello", minor: 1, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    device.send({ type: "forget_host", hostId: encodeBase64url(w.grant.id) });
    // The end comes before the close, so the extension forgets the link at once rather than trying again (a plain 1008 it tries again on).
    expect((await link.closed).code).toBe(1008);
    expect(link.frames.filter((frame) => frame.type === "box_end")).toEqual([{ v: 1, type: "box_end", reason: "removed" }]);
    const { hosts, grants } = await stored(w.person.name);
    expect(hosts).toEqual([]);
    expect(grants).toMatchObject([{ reason: "removed" }]);
    const again = await admit(w);
    expect((await again.closed).code).toBe(1008);
    expect(again.frames.filter((frame) => frame.type === "box_end")).toEqual([{ v: 1, type: "box_end", reason: "removed" }]);
  });

  it("tells a browser whose host was unlinked with its grant left standing that it was removed, rather than a plain refusal", async () => {
    const w = await world();
    const first = await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    first.close();
    await first.closed;
    // As an unlinking before grants ended with it left things: the host unlinked and its id refused, its grant not marked ended.
    const hostId = encodeBase64url(w.grant.id);
    await runInDurableObject(syloStub(env, w.person.name), (_instance, state) => {
      state.storage.kv.put("hosts", []);
      state.storage.kv.put(`hostUnlinked:${hostId}`, true);
    });
    const again = await admit(w);
    expect((await again.closed).code).toBe(1008);
    expect(again.frames.filter((frame) => frame.type === "box_end")).toEqual([{ v: 1, type: "box_end", reason: "removed" }]);
  });

  it("is not let in by a secret: a proven host has none, and a host id is never taken on trust", async () => {
    const w = await world();
    await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    const trusted = await connectLink(w.person.name);
    await trusted.welcome();
    trusted.send({ v: 1, type: "box_admit", hostId: encodeBase64url(w.grant.id), secret: "s".repeat(43), start: START });
    expect((await trusted.closed).code).toBe(1008);
  });

  it("refuses a second connection of a grant whose first is young with 4001, and unlinks the host when the person disconnects it", async () => {
    const w = await world();
    const first = await admit(w);
    await vi.waitFor(async () => expect((await stored(w.person.name)).hosts).toHaveLength(1), { timeout: WAIT_MS });
    // another browser of the grant (another worker start): the same worker's newer connection replaces its older one at once
    const second = await admit(w, { start: "BBBBBBBBBBBBBBBBBBBBBB" });
    expect((await second.closed).code).toBe(4001);
    first.send({ v: 1, type: "box_leave" });
    expect((await first.closed).code).toBe(1000);
    expect((await stored(w.person.name)).hosts).toEqual([]);
  });

  it("refuses frames that are not exactly a development link's or a paired extension's", async () => {
    const w = await world();
    const link = await connectLink(w.person.name);
    const welcome = await link.welcome();
    const proof = await w.extension.proof(w.person, w.grant.id, welcome);
    link.send({ v: 1, type: "box_admit", hostId: encodeBase64url(w.grant.id), grant: w.grant.text, proof, secret: "s".repeat(43), start: START });
    expect((await link.closed).code).toBe(1008);
  });
});

describe("the signed-key seam", () => {
  const offer = {
    fill: "AAECAwQFBgcICQoLDA0ODw",
    key: "A".repeat(80),
    origin: "https://login.example.com",
    top: "https://www.example.com",
    field: "password",
    username: true,
  };

  it("accepts an offer with a signed key in its own member and its grant, and refuses a plain key, a signed key beside one, a signed key with no grant and an offer that is none", () => {
    const { key, ...rest } = offer;
    const grant = "AAECAwQFBgcICQoLDA0ODw";
    expect(offersSignedKey(JSON.stringify({ ...rest, signed: key, grant }))).toBe(true);
    expect(offersSignedKey(JSON.stringify(offer))).toBe(false);
    expect(offersSignedKey(JSON.stringify({ ...offer, grant }))).toBe(false);
    expect(offersSignedKey(JSON.stringify({ ...offer, signed: key, grant }))).toBe(false);
    expect(offersSignedKey(JSON.stringify({ ...rest, signed: key }))).toBe(false);
    expect(offersSignedKey("not json")).toBe(false);
    expect(offersSignedKey(JSON.stringify({ ...rest, signed: key, grant: "not base64url!" }))).toBe(false);
  });
});
