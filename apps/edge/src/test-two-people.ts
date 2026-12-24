// Two people online at once, each with their own Sylo object in workerd, for the tests of the route between them (./two-people.test.ts, ./requests-wire.test.ts): the
// backend serves their lines and cards, and each person's device does what their phone does (./test-peers.ts).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type ItemBody, SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ContactsFrame, PeerItemFrame, PeerResultFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { expect, vi } from "vitest";
import type { PeerAnswer } from "./peer-store.ts";
import type { Sylo } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";
import { PeerPerson } from "./test-peers.ts";

/** The objects of these tests: `ModesSylo` (vitest.main.ts), so that the same account in `env.SYLO` is a second, independent Sylo. */
export const modes = Object.freeze({ ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES });
export const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** How long a wait for a frame or a row may take: a busy runner takes longer than Vitest's own second. */
export const WAIT = 10_000;
export const b64 = encodeBase64url;

/** Sends the Worker's requests for the backend's address to `backend`; undone after each test. `heard` is given a copy of every request, wherever it goes. */
export function serve(backend: TestBackend, heard?: (request: Request) => void): void {
  const real = globalThis.fetch;
  // biome-ignore lint/plugin: the spy on this isolate's own fetch, put back by the test file's restoreAllMocks
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    heard?.(request.clone());
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(request);
  });
}

export interface World {
  readonly backend: TestBackend;
  readonly people: readonly PeerPerson[];
}

/** People whose backend serves each one's line and card, with every two of `pairs` a test pair (rule 38): the first two unless given. */
export async function world(count: number, pairs?: readonly (readonly [number, number])[], heard?: (request: Request) => void): Promise<World> {
  const people: PeerPerson[] = [];
  for (let n = 0; n < count; n += 1) {
    people.push(await PeerPerson.make());
  }
  const backend = new TestBackend(...people.map((each) => each.person));
  for (const [at, each] of people.entries()) {
    const peers = (pairs ?? [[0, 1]]).filter((pair) => pair.includes(at)).map(([a, b]) => people[a === at ? b : a]?.id ?? "");
    backend.peopleSelf.set(each.id, { card: each.card(), testPeers: peers });
    backend.personRecords.set(each.id, { line: each.line, card: each.card() });
  }
  serve(backend, heard);
  return { backend, people };
}

export function person(made: World, at: number): PeerPerson {
  const found = made.people[at];
  if (found === undefined) {
    throw new Error("no such person");
  }
  return found;
}

export interface Online {
  readonly device: Device;
  readonly activationKey: string;
}

export const contactsOf = (frames: readonly ServerFrame[]): ContactsFrame[] => frames.filter((frame): frame is ContactsFrame => frame.type === "contacts");

/** A full device of `who` connected to their Sylo, saying `contacts`, with its session's keys held and its sync read. */
export async function online(who: PeerPerson, caps: readonly string[] = ["contacts"], via: typeof modes = modes): Promise<Online> {
  const device = await connect(who.name, via);
  const opened = await device.open(0, CAPS_MINOR, "test/1.0", caps);
  const welcome = opened.find((frame) => frame.type === "welcome");
  const activationKey = welcome?.type === "welcome" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _id, ...session } = who.person.session(activationKey);
  device.send(session);
  await device.until(
    (frame) => frame.type === "presence" && device.arrivals.some((arrival) => arrival.frame.type === (caps.includes("contacts") ? "contacts" : "presence")),
  );
  await device.drain();
  return { device, activationKey };
}

export const nextRequest = (): string => `rq-${crypto.randomUUID()}`;

/** Sends a frame that carries a `requestId` and returns the answer of `type` under it. */
export async function asked<Type extends ServerFrame["type"]>(
  device: Device,
  frame: Parameters<Device["send"]>[0] & { readonly requestId: string },
  type: Type,
): Promise<Extract<ServerFrame, { readonly type: Type }>> {
  device.send(frame);
  const answer = await device.until((each) => each.type === type && (each as { readonly requestId?: string }).requestId === frame.requestId);
  return answer.frame as Extract<ServerFrame, { readonly type: Type }>;
}

/** `who`'s device checks `contact`'s record and hands its Sylo the pin it signs (rule 35). */
export async function pin(from: Online, who: PeerPerson, contact: PeerPerson, card: Uint8Array = contact.card()): Promise<Uint8Array> {
  const signed = who.pinFor(contact, card);
  const answer = await asked(
    from.device,
    { type: "contacts_set", requestId: nextRequest(), list: "contacts", op: "add", account: contact.id, pin: b64(signed) },
    "contacts_result",
  );
  expect(answer).toMatchObject({ ok: true });
  return signed;
}

export function sendHello(from: Online, to: PeerPerson): Promise<PeerResultFrame> {
  return asked(from.device, { type: "peer_send", requestId: nextRequest(), kind: "hello", to: to.id }, "peer_result");
}

/** A `hello` from `who` to `to`, as a device asks for one: the first ask is answered `no_keys` and a `rekey`, the device releases `peers`, and asks again. */
export async function hello(from: Online, who: PeerPerson, to: PeerPerson, epoch?: number): Promise<PeerResultFrame> {
  const first = await sendHello(from, to);
  if (first.result !== "no_keys") {
    return first;
  }
  from.device.send(who.peersIntent(from.activationKey, epoch));
  await vi.waitFor(async () => expect((await held(who)).some((each) => each.scope === "peers")).toBe(true), WAIT);
  return sendHello(from, to);
}

export const held = (who: PeerPerson): Promise<readonly { readonly scope: string; readonly epoch: number }[]> =>
  runInDurableObject(stubOf(who.name), (instance) => instance.heldScopes());

/** A full device of `who` releases `peers` for one opening pass, and waits until the Sylo forgot the secret again. */
export async function open(to: Online, who: PeerPerson, epoch?: number): Promise<void> {
  // A pass runs only while the session's `core` is held (rule 43), and a test's clock may have left the last session behind: a new one first, as a device sends.
  const { id: _id, ...session } = who.person.session(to.activationKey);
  to.device.send(session);
  to.device.send(who.peersIntent(to.activationKey, epoch));
  await to.device.drain();
  await vi.waitFor(async () => expect((await held(who)).some((each) => each.scope === "peers")).toBe(false), WAIT);
}

export const put = (to: PeerPerson, from: Uint8Array, envelope: Uint8Array): Promise<PeerAnswer> => stubOf(to.name).peerPut(from, envelope);

/** Everything `who`'s object stores, every table's rows and every key's value, as one text of bytes: what a check that nothing is kept in the clear reads. */
export function stored(who: PeerPerson): Promise<string> {
  return runInDurableObject(stubOf(who.name), (_instance, state) => {
    const decoder = new TextDecoder("latin1");
    const text = (value: unknown): string => (value instanceof ArrayBuffer ? decoder.decode(value) : String(value));
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    const cells = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM "${table}"`)
        .toArray()
        .flatMap((row) => Object.values(row).map(text)),
    );
    const kept = [...state.storage.kv.list()].flatMap(([key, value]) => [key, JSON.stringify(value)]);
    return [...cells, ...kept].join("\n");
  });
}

/** The rows of a table of `who`'s object. */
export function rows(who: PeerPerson, sql: string): Promise<Record<string, unknown>[]> {
  return runInDurableObject(stubOf(who.name), (_instance, state) => state.storage.sql.exec(sql).toArray() as Record<string, unknown>[]);
}

/** One word for what a step answered: a route's answer with its code, a send's result, or a list's code. */
export function wordOf(answer: PeerAnswer | PeerResultFrame | { readonly code?: string; readonly ok?: boolean }): string {
  if ("answer" in answer) {
    return answer.answer === "refused" ? `refused/${answer.code}` : answer.answer;
  }
  return "result" in answer ? answer.result : (answer.code ?? "ok");
}

export const itemsOf = (frames: readonly ServerFrame[]): PeerItemFrame[] => frames.filter((frame): frame is PeerItemFrame => frame.type === "peer_item");
export const latest = (device: Device): ContactsFrame | undefined => contactsOf(device.arrivals.map((arrival) => arrival.frame)).at(-1);

/** An item with words from `from`, sealed by hand as their Sylo seals one, and put to `to`'s Sylo. */
export function sends(from: PeerPerson, to: PeerPerson, text: string, kind: "request" | "ask" = "request", life?: number): Promise<Uint8Array> {
  return puts(from, to, { kind, members: { text } }, life);
}

export async function puts(from: PeerPerson, to: PeerPerson, item: ItemBody, life = 604_800_000): Promise<Uint8Array> {
  const written = from.person.crypto.writeItemBody(item);
  if (!written.ok) {
    throw new Error(written.code);
  }
  const id = crypto.getRandomValues(new Uint8Array(16));
  const at = Date.now();
  expect(await put(to, from.account, from.seal({ to: to.account, card: to.card(), kind: item.kind, body: written.body, id, at, exp: at + life }))).toEqual({
    answer: "held",
  });
  return id;
}

/** Whether a text holds the marker, as it is or in the base64 of a signed item, wherever in it the marker begins. */
export function carries(text: string, marker: string): boolean {
  const inBase64 = [0, 1, 2].map((before) => {
    const whole = b64(new TextEncoder().encode("-".repeat(before) + marker));
    return whole.slice(before === 0 ? 0 : 4, -4);
  });
  return [marker, ...inBase64].some((form) => text.includes(form));
}

/** Everything each request says, whatever its body was made from: its method, address and headers, and the bytes of its body, read where it was made. */
export class Heard {
  readonly #texts: string[] = [];
  #count = 0;
  #cut = 0;

  readonly listen = (request: Request): void => {
    this.#count += 1;
    const head = [request.method, request.url, ...[...request.headers].flat()];
    const read = (body: string): void => void this.#texts.push([...head, body].join("\n"));
    request.arrayBuffer().then(
      (body) => read(new TextDecoder().decode(body)),
      () => {
        this.#cut += 1;
        read("");
      },
    );
  };

  /** Everything said so far. A body that could not be read fails the test, unless it `stopped` the objects while they worked: that cuts a request off. */
  async texts(stopped = false): Promise<readonly string[]> {
    await vi.waitFor(() => expect(this.#texts).toHaveLength(this.#count), WAIT);
    if (!stopped) {
      expect(this.#cut).toBe(0);
    }
    return this.#texts;
  }
}

/** What a Sylo sealed, as it was before it was sealed. */
export interface Sealed {
  /** Its kind, or its use for what has none. */
  readonly as: string;
  /** The record it was sealed as, for what is one. */
  readonly id?: string;
  readonly text: string;
}

/** A trace key's public half, for a test that sets it as `debugTeamRecipient`, so the accounts in `debugAccounts` are traced. */
export const traceRecipient = (): string => b64(SyloCrypto.instantiate(cryptoModule, { environment: "local" }).createTraceKey().public);

/** Reads all that every Sylo here seals from now on, its traces among it. */
export function readsSealed(): readonly Sealed[] {
  const decoder = new TextDecoder();
  const sealed: Sealed[] = [];
  const { seal, sealToWait, sealTrace } = SyloKeys.prototype;
  vi.spyOn(SyloKeys.prototype, "seal").mockImplementation(function (this: SyloKeys, ctx, plaintext) {
    sealed.push({ as: String("kind" in ctx ? ctx.kind : ctx.use), ...("id" in ctx ? { id: String(ctx.id) } : {}), text: decoder.decode(plaintext) });
    return seal.call(this, ctx, plaintext);
  });
  vi.spyOn(SyloKeys.prototype, "sealToWait").mockImplementation(function (this: SyloKeys, ctx, plaintext) {
    sealed.push({ as: "to wait", text: decoder.decode(plaintext) });
    return sealToWait.call(this, ctx, plaintext);
  });
  vi.spyOn(SyloKeys.prototype, "sealTrace").mockImplementation(function (this: SyloKeys, input) {
    sealed.push({ as: "trace", text: decoder.decode(input.plaintext) });
    return sealTrace.call(this, input);
  });
  return sealed;
}
