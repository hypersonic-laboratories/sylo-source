// Two people for the tests of the route between their Sylos (the people spec, rules 35 to 47): each a dev account whose chain lists a `peers` epoch, with what
// only a full device makes. A card and a line statement are a native instance's alone (crypto/wasm/README.md), so the tests stand in for the phone with the
// crypto module's test build and its vector dispatcher, the same core code a phone runs: a card from the account's own root key, a first line statement, and,
// for the cases no honest Sylo sends, an item sealed by hand. Everything a person's Sylo itself does runs in the object with the release module, as deployed.
// The test build is made by `rust.sh wasm all` (CI's gate) and not by a prepush's release-only build: `testBuild()` gives none then, and the suites skip.

import { type DevDevice, type Pinned, SyloCrypto, type TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SessionFrame } from "@sylo/protocol/client/frames";
import type { CardLists } from "./peers-cards.ts";
import { TestPerson } from "./test-backend.ts";

/** The crypto module's test build, when this checkout has one. */
export function testBuild(): WebAssembly.Module | undefined {
  // @ts-expect-error vite replaces `import.meta.glob` when it bundles a test; the edge project loads no vite client types.
  const builds: Readonly<Record<string, { readonly default: WebAssembly.Module }>> = import.meta.glob(
    "../../../crypto/wasm/dist/wasm/sylo_crypto_vectors.wasm",
    {
      eager: true,
    },
  );
  return Object.values(builds)[0]?.default;
}

declare const PEER_TEST_BUILD_REQUIRED: boolean | undefined;

/** Whether this run must have the test build (vitest.config.ts): a CI run, where a suite that skipped for want of it would pass having tested nothing. */
export function testBuildRequired(): boolean {
  return typeof PEER_TEST_BUILD_REQUIRED !== "undefined" && PEER_TEST_BUILD_REQUIRED === true;
}

/** The stand-in for a native instance: the test build, which only a test takes. Small, since a case's inputs are. */
export function native(): SyloCrypto {
  const build = testBuild();
  if (build === undefined) {
    throw new Error("the crypto module's test build isn't built here: tools/ci/rust.sh wasm all");
  }
  return SyloCrypto.instantiate(build, { environment: "local", allowTestInputs: true, maxCallBytes: 262_144 });
}

export function vector(phone: SyloCrypto, spec: string, operation: string, inputs: TapeMap): TapeMap {
  const outcome = phone.runVector(spec, operation, inputs);
  if (!outcome.ok) {
    throw new Error(`${operation} was refused: ${outcome.code}`);
  }
  return outcome.outputs;
}

export function bytesOf(value: unknown, what: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error(`${what} isn't bytes`);
  }
  return value;
}

function ok<T extends { readonly ok: boolean }>(outcome: T, what: string): Extract<T, { readonly ok: true }> {
  if (!outcome.ok) {
    throw new Error(`${what} was refused: ${(outcome as { readonly code?: string }).code ?? "?"}`);
  }
  return outcome as Extract<T, { readonly ok: true }>;
}

/** The root key in a dev device's file (crypto/core/src/dev.rs): the member `ark`, 32 bytes. Whoever reads the file holds the account, as a phone does. */
export function arkOf(device: DevDevice): Uint8Array {
  const file = device.export();
  // The text "ark" (0x63 and its three letters), then a byte string of 32 bytes (0x58 0x20).
  const marker = [0x63, 0x61, 0x72, 0x6b, 0x58, 0x20];
  for (let at = 0; at + marker.length + 32 <= file.length; at += 1) {
    if (marker.every((byte, offset) => file[at + offset] === byte)) {
      return file.slice(at + marker.length, at + marker.length + 32);
    }
  }
  throw new Error("a dev device's file with no root key");
}

export interface LineKey {
  readonly pk: Uint8Array;
  readonly secret: Uint8Array;
  readonly kid: Uint8Array;
}

/** A P-256 key for a line's trusted signer: what a phone's biometric key is, held here in the clear. */
export async function lineKey(core: SyloCrypto): Promise<LineKey> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pk = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as { readonly d?: string };
  const secret = decodeBase64url(jwk.d ?? "");
  if (secret === undefined || secret.length !== 32) {
    throw new Error("no private scalar");
  }
  return { pk, secret, kid: core.keyId("es256", pk) };
}

/** A `peers` secret's raw bytes, as a phone derives them from the root key (crypto objects spec, rule 27): for an item only a test seals. */
function peersSecret(phone: SyloCrypto, ark: Uint8Array, epoch: number): Uint8Array {
  const dataKey = bytesOf(vector(phone, "crypto-objects", "derive_account", { ark }).data_key, "the data key");
  return bytesOf(vector(phone, "crypto-objects", "derive_scope_secret", { data_key: dataKey, scope: "peers", epoch }).secret, "the scope secret");
}

export class PeerPerson {
  readonly person: TestPerson;
  /** This person's phone, for what only a native instance makes. */
  readonly #phone: SyloCrypto = native();
  readonly #ark: Uint8Array;
  readonly #key: LineKey;
  /** The account's line as its backend serves it, from statement 0. */
  readonly line: Uint8Array[] = [];
  /** The ids of the line's statements. */
  readonly #lineIds: Uint8Array[] = [];

  private constructor(person: TestPerson, key: LineKey) {
    this.person = person;
    this.#ark = arkOf(person.device);
    this.#key = key;
    const said = person.chain.lineState();
    this.#state({
      n: 0,
      step: "first",
      prev: person.account,
      rotations: 0,
      identity: said.identity,
      floor: 0,
      head: said.head,
    });
  }

  /** A person whose chain lists `conversation`, `core` and `peers`, with a first line statement a trusted key of theirs signed. */
  static async make(): Promise<PeerPerson> {
    const person = new TestPerson(["connectors", "conversation", "core", "peers"]);
    return new PeerPerson(person, await lineKey(person.crypto));
  }

  /** `person`, whose chain must list `peers`, with a first line statement: a person whose Sylo lives on their computer (../home/test-home.ts) among them. */
  static async of(person: TestPerson): Promise<PeerPerson> {
    return new PeerPerson(person, await lineKey(person.crypto));
  }

  get account(): Uint8Array {
    return this.person.account;
  }

  /** The account id in base64url, as frames and the backend write it. */
  get id(): string {
    return encodeBase64url(this.person.account);
  }

  get name(): string {
    return this.person.name;
  }

  /** One more statement of the line (crypto objects spec, rules 356 and 357), signed by the line's own key. */
  #state(members: TapeMap): void {
    const made = vector(this.#phone, "crypto-objects-peers", "make_line_statement", {
      account: this.person.account,
      at: Date.now() - 30_000 + this.line.length,
      ...members,
      set: [this.#key.kid],
      key: { pk: this.#key.pk, alg: "es256" },
      secret: this.#key.secret,
    });
    this.line.push(bytesOf(made.statement, "the statement"));
    this.#lineIds.push(bytesOf(made.id, "the statement's id"));
  }

  /** The account's card of a `peers` epoch (rule 346), as the device that added the epoch makes it; the current epoch's unless one is given. */
  card(epoch: number = this.person.current("peers").epoch): Uint8Array {
    return bytesOf(
      vector(this.#phone, "crypto-objects-peers", "make_peer_card", { ark: this.#ark, account: this.person.account, epoch, kem: 32, at: Date.now() - 1000 })
        .card,
      "the card",
    );
  }

  /** Turns the `peers` epoch: the head that adds it, and the new epoch's card. */
  turn(): Uint8Array {
    const next = this.person.current("peers").epoch + 1;
    // A minute ago, and after the epoch before's `from`, which a turn in the same millisecond as the last one would not be.
    const before = Math.max(
      0,
      ...this.person.chain
        .last()
        .scopes.filter((entry) => entry.scope === "peers")
        .map((entry) => entry.from),
    );
    this.person.addEpoch("peers", next, Math.max(Date.now() - 60_000, before + 1));
    return this.card(next);
  }

  /** The line started over (rule 357): another statement 0, signed later, in the place of every statement before. A contact that pinned the old line sees another line. */
  startOver(): void {
    const said = this.person.chain.lineState();
    this.line.length = 0;
    this.#lineIds.length = 0;
    this.#state({ n: 0, step: "first", prev: this.person.account, rotations: 0, identity: said.identity, floor: 0, head: said.head, at: Date.now() - 10_000 });
  }

  /** A change of the trusted set (rule 356): one more statement of the step `set`, under the same identity, as a paired device leaves one. Gives its id. */
  restate(): Uint8Array {
    const said = this.person.chain.lineState();
    this.#state({
      n: this.line.length,
      step: "set",
      prev: this.#lineIds.at(-1) ?? new Uint8Array(32),
      rotations: 0,
      identity: said.identity,
      floor: 0,
      head: said.head,
    });
    return this.#lineIds.at(-1) ?? new Uint8Array(32);
  }

  /**
   * A handoff to another identity (rule 356), signed by the line's trusted key: what the account's line shows after a rotation, with the card of the new
   * identity's first `peers` epoch. The chain itself doesn't rotate here (a rotation head is a native device's): this is the line and the card a contact reads.
   */
  handOn(floor: number): { readonly card: Uint8Array; readonly identity: Uint8Array } {
    const ark = crypto.getRandomValues(new Uint8Array(32));
    const identity = bytesOf(vector(this.#phone, "crypto-objects", "derive_account", { ark }).identity, "the identity");
    this.#state({
      n: this.line.length,
      step: "rotate",
      prev: this.#lineIds.at(-1) ?? new Uint8Array(32),
      rotations: 1,
      was: this.person.chain.lineState().identity,
      identity,
      floor,
      head: crypto.getRandomValues(new Uint8Array(32)),
    });
    const card = bytesOf(
      vector(this.#phone, "crypto-objects-peers", "make_peer_card", { ark, account: this.person.account, epoch: floor, kem: 32, at: Date.now() - 1000 }).card,
      "the card",
    );
    return { card, identity };
  }

  /**
   * The pin this person's device signs for `contact` once it has checked the contact's line and card itself (rules 349 and 350), following a handoff as only
   * a full device does.
   */
  pinFor(contact: PeerPerson, card: Uint8Array, held: Pinned | null = null): Uint8Array {
    const { crypto: core, device, chain } = this.person;
    const [first, ...rest] = contact.line;
    const line = held === null ? rest : contact.line.slice(held.n);
    const checked = ok(
      core.verifyPerson({ contact: contact.account, first: first ?? null, line, card, pin: held, firstId: null, handoffs: true }),
      "the contact's record",
    );
    if (checked.moved || checked.card === null) {
      throw new Error("a device follows the handoff, and pins a card");
    }
    const members: TapeMap = {
      account: this.person.account,
      own: chain.lineState().rotations,
      contact: contact.account,
      first: checked.first,
      n: checked.n,
      line: checked.line,
      rotations: checked.rotations,
      identity: checked.identity,
      floor: checked.floor,
      epoch: checked.card.epoch,
      at: Date.now(),
    };
    return ok(device.sign("contact-pin", members, "background"), "the pin").signed;
  }

  /** What `pinFor` pinned, for the next pin's check to start from. */
  pinned(pin: Uint8Array): Pinned {
    const { first, n, line, rotations, identity, floor, epoch } = ok(this.person.chain.verifyContactPin({ pin }), "the pin");
    return { first, n, line, rotations, identity, floor, epoch };
  }

  /** A sub-intent that names `peers`, for the activation `activationKey` names, and its keys: what a full device signs for one send or one opening pass. */
  peersIntent(activationKey: string, epoch: number = this.person.current("peers").epoch, now: number = Date.now()): SessionFrame {
    const { id: _id, ...frame } = this.person.session(activationKey, { kind: "sub", scopes: [{ scope: "peers", epoch }], nbf: now - 1000, exp: now + 55_000 });
    return frame;
  }

  /**
   * An item sealed by hand as this account, with the secret of one of its `peers` epochs (rule 352): what a Sylo that was changed, or a device, could send.
   * `card` is the receiver's, or any card whose account is `to`.
   */
  seal(input: {
    readonly to: Uint8Array;
    readonly card: Uint8Array;
    readonly epoch?: number;
    readonly kind?: string;
    readonly body?: Uint8Array;
    readonly id?: Uint8Array;
    readonly at?: number;
    readonly exp?: number;
    /** Another account as the sender, for a store's checks alone: the signature inside is this account's, so it never opens. */
    readonly from?: Uint8Array;
  }): Uint8Array {
    const epoch = input.epoch ?? this.person.current("peers").epoch;
    const at = input.at ?? Date.now();
    const sealed = vector(this.#phone, "crypto-objects-peers", "seal_peer_item", {
      secret: peersSecret(this.#phone, this.#ark, epoch),
      epoch,
      from: input.from ?? this.person.account,
      to: input.to,
      id: input.id ?? crypto.getRandomValues(new Uint8Array(16)),
      kind: input.kind ?? "hello",
      at,
      exp: input.exp ?? at + 86_400_000,
      body: input.body ?? new Uint8Array(),
      card: input.card,
      file_key: crypto.getRandomValues(new Uint8Array(32)),
      ikm_e: crypto.getRandomValues(new Uint8Array(32)),
    });
    return bytesOf(sealed.envelope, "the envelope");
  }
}

/** A card with another account written into it: its signature no longer verifies, which a seal never checks. For an item whose context names the wrong account. */
export function cardNaming(card: Uint8Array, was: Uint8Array, account: Uint8Array): Uint8Array {
  const changed = card.slice();
  for (let at = 0; at + was.length <= changed.length; at += 1) {
    if (was.every((byte, offset) => changed[at + offset] === byte)) {
      changed.set(account, at);
      return changed;
    }
  }
  throw new Error("the card doesn't name that account");
}

/** The lists of a Sylo whose person makes nothing from a card. */
export const noLists: CardLists = Object.freeze({
  todo: () => ({ outcome: "unavailable" as const, tell: () => undefined }),
  remind: () => ({ outcome: "unavailable" as const, tell: () => undefined }),
  linked: () => new Map(),
  drop: async () => true,
});
