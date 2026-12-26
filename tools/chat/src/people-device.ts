// The scripted person's device for linking (the people spec, rules 25 to 35 and 50 to 57; crypto objects spec, rules 346 to 350): the dev device
// the terminal client enrolled, holding the account's ARK, with its chain as the backend stores it. Every key operation is the crypto core's.
//
// Two instances serve it, both of the deployment's environment. The release module holds the device, the chain, the invite keys, the join
// proofs, `verify_person` and the pin, as it does in the app. What only a phone's native core makes (a peer card, a contact card's box, the
// first line statement) the WebAssembly release module leaves out, so the core's test build stands in for the phone through its vector
// dispatcher, as the edge's own tests do: the same core code, from the root key the dev device's file already holds. The test build is
// refused for production by the package itself, and production's verifiers refuse a chain that lists a dev device anyway.
import { readFile } from "node:fs/promises";
import type { BundleChain, CompiledModule, ContactCard, Context, DevDevice, Pinned, SyloCrypto, TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ServedPerson } from "./people-backend.ts";

/** The test build beside the release module (crypto/wasm/dist/wasm), which the package doesn't export: read by path, as its vector tests do. */
export async function loadTestBuild(): Promise<CompiledModule> {
  const path = new URL("dist/wasm/sylo_crypto_vectors.wasm", import.meta.resolve("@sylo/crypto/package.json"));
  // The runtime's own WebAssembly, as the package reaches it: this project's types are Node's, which don't declare it.
  const runtime = Reflect.get(globalThis, "WebAssembly") as { compile(bytes: Uint8Array): Promise<CompiledModule> };
  try {
    return await runtime.compile(await readFile(path));
  } catch (error) {
    throw new Error("the crypto core's test build isn't built here (crypto/wasm/dist/wasm/sylo_crypto_vectors.wasm): tools/ci/rust.sh wasm all", {
      cause: error,
    });
  }
}

/** A step of the core that gave its result, or its refusal's code. */
export type Done<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** Runs a core call: a throw, a misuse here and not the core's answer, is `misuse` (the person checks name it `core_threw`, never "Not them"). */
export function attempt<T extends object>(run: () => ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }, misuse: string): Done<T> {
  try {
    return run();
  } catch {
    return { ok: false, code: misuse };
  }
}

function bytesOf(value: unknown, what: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error(`the core gave no bytes for ${what}`);
  }
  return value;
}

/** The root key in a dev device's file (crypto/core/src/dev.rs): the member `ark`, 32 bytes. The file is this terminal's own, as a phone holds its ARK. */
function arkOf(device: DevDevice): Uint8Array {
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

/** Where the keys of a scripted person's account are, and what is made with them: the terminal's dev device (`devKeys`), or a scripted phone (./chats-phone.ts). */
export interface PersonKeys {
  /** An object signed with the background key. */
  sign(type: "request-proof" | "contact-pin", members: TapeMap): Done<{ readonly signed: Uint8Array }>;
  seal(input: {
    readonly chain: BundleChain;
    readonly scope: string;
    readonly ctx: Context;
    readonly plaintext: Uint8Array;
    readonly now: number;
  }): Done<{ readonly envelope: Uint8Array }>;
  epochEntry(epoch: { readonly scope: string; readonly epoch: number; readonly from: number }): TapeMap;
  /** A head of these members, signed with the identity key. */
  signHead(members: TapeMap): Done<{ readonly head: Uint8Array }>;
  /** The account's card of a `peers` epoch (crypto objects spec, rule 346). */
  peerCard(input: { readonly chain: BundleChain; readonly epoch: number; readonly at: number }): Done<{ readonly card: Uint8Array }>;
  /** The account's first line statement (rule 357), by a signer its chain trusts, or with its identity key where it trusts none. */
  firstLine(input: { readonly heads: readonly Uint8Array[]; readonly at: number }): Done<{ readonly statement: Uint8Array }>;
}

/**
 * The terminal's dev device. What only a phone's core makes comes from the test build `test`, out of the root key in the device's file; a test build older than
 * the line statements' calls makes none: `line_unavailable_here`.
 */
export function devKeys(device: DevDevice, test: SyloCrypto): PersonKeys {
  const unavailable = "line_unavailable_here";
  return {
    sign: (type, members) => attempt(() => device.sign(type, members, "background"), "core_threw"),
    seal: (input) => attempt(() => device.seal(input), "invalid_object"),
    epochEntry: (epoch) => device.epochEntry(epoch),
    signHead: (members) => attempt(() => device.signHead(members), "invalid_object"),
    peerCard: ({ chain, epoch, at }) => {
      const parts = { ark: arkOf(device), account: chain.last().account, epoch, kem: 32, at };
      const made = attempt(() => test.runVector("crypto-objects-peers", "make_peer_card", parts), "unavailable_here");
      return made.ok ? { ok: true, card: bytesOf(made.outputs.card, "the card") } : made;
    },
    firstLine: ({ heads, at }) => {
      const imported = attempt(() => test.importDevDevice(device.export()), unavailable);
      if (!imported.ok) {
        return imported;
      }
      const opened = attempt(() => test.openChain({ heads: [...heads], pinned: null }), unavailable);
      try {
        const members = opened.ok ? attempt(() => test.firstLineMembers({ chain: opened.chain, at }), unavailable) : opened;
        return members.ok ? attempt(() => test.signLineStatement({ members: members.members, identity: imported.device }), unavailable) : members;
      } finally {
        if (opened.ok) {
          opened.chain.drop();
        }
        imported.device.drop();
      }
    },
  };
}

function scopeOrder(a: TapeMap, b: TapeMap): number {
  const left = String(a.scope);
  const right = String(b.scope);
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  return Number(a.epoch) - Number(b.epoch);
}

/** What a card says (rule 55), apart from who writes it to whom. */
export interface CardFace {
  readonly name: string;
  readonly creature: string;
  readonly birthday?: string;
}

/** What a photo's box holds (rule 62). */
export interface PhotoFace {
  readonly from: Uint8Array;
  readonly to: Uint8Array;
  readonly rev: number;
  readonly at: number;
  readonly jpeg?: Uint8Array;
}

/** A first line statement for this account, made somewhere that can: `line_unavailable_here` where nothing here signs one. */
export type LineMaker = (device: PeopleDevice, at: number) => Promise<Done<{ readonly statement: Uint8Array }>>;

/**
 * A first statement signed with the account's identity key, as rule 357 has it on a chain with no trusted signer (a dev device's chain
 * has none: no dev device's key is ever trusted). The core makes it in a native instance and in the WebAssembly test build
 * (`line.first_members`, `line.sign`); the release module leaves them out, and a test build older than them says so as `line_unavailable_here`.
 */
export const identityLine: LineMaker = (device, at) => Promise.resolve(device.identityLine(at));

export class PeopleDevice {
  readonly crypto: SyloCrypto;
  readonly #test: SyloCrypto;
  readonly #keys: PersonKeys;
  readonly #chain: BundleChain;
  readonly #heads: Uint8Array[];
  readonly #random: (bytes: number) => Uint8Array;

  private constructor(input: {
    crypto: SyloCrypto;
    test: SyloCrypto;
    keys: PersonKeys;
    chain: BundleChain;
    heads: Uint8Array[];
    random: (bytes: number) => Uint8Array;
  }) {
    this.crypto = input.crypto;
    this.#test = input.test;
    this.#keys = input.keys;
    this.#chain = input.chain;
    this.#heads = input.heads;
    this.#random = input.random;
  }

  /** The device over the chain as stored, every head from the genesis; the core's code when it doesn't open or isn't this device's account. */
  static open(input: {
    readonly crypto: SyloCrypto;
    readonly test: SyloCrypto;
    readonly keys: PersonKeys;
    readonly heads: readonly Uint8Array[];
    readonly random?: (bytes: number) => Uint8Array;
  }): Done<{ readonly device: PeopleDevice }> {
    if (input.heads.length === 0) {
      return { ok: false, code: "no_bundle" };
    }
    const opened = attempt(() => input.crypto.openChain({ heads: [...input.heads], pinned: null }), "invalid_object");
    if (!opened.ok) {
      return opened;
    }
    const random = input.random ?? ((bytes: number) => crypto.getRandomValues(new Uint8Array(bytes)));
    return {
      ok: true,
      device: new PeopleDevice({ crypto: input.crypto, test: input.test, keys: input.keys, chain: opened.chain, heads: [...input.heads], random }),
    };
  }

  get chain(): BundleChain {
    return this.#chain;
  }

  account(): Uint8Array {
    return this.#chain.last().account;
  }

  /** The account id in base64url, as the backend writes it. */
  accountId(): string {
    return encodeBase64url(this.account());
  }

  random(bytes: number): Uint8Array {
    return this.#random(bytes);
  }

  /** A request proof for a write (backend API spec, rule 100), with the background key, naming the chain's last head. */
  prove(request: { readonly method: string; readonly target: string; readonly body: Uint8Array }, at: number): Uint8Array {
    const digest = this.crypto.requestDigest({ method: request.method, target: request.target, body: request.body });
    const members: TapeMap = { account: this.account(), bundle: this.#chain.last().head, request: digest, at };
    const signed = this.#keys.sign("request-proof", members);
    if (!signed.ok) {
      throw new Error(`the core refused a request proof: ${signed.code}`);
    }
    return signed.signed;
  }

  /** A record of the person's own `core` scope, sealed at its address and version (backend API spec, rule 32), as the app keeps its contacts. */
  sealRecord(
    address: { readonly kind: string; readonly id: string; readonly version: number },
    body: string,
    now: number,
  ): Done<{ readonly envelope: Uint8Array }> {
    const ctx = { use: "record", scope: "core", ...address };
    return this.#keys.seal({ chain: this.#chain, scope: "core", ctx, plaintext: new TextEncoder().encode(body), now });
  }

  /** The current `peers` epoch, if the chain lists one by `now`. */
  peersEpoch(now: number): number | undefined {
    const current = attempt(() => this.#chain.currentEpoch("peers", now), "unknown_scope");
    return current.ok ? current.epoch : undefined;
  }

  /**
   * The next head, adding epoch 1 of `peers` from `from`, signed with the identity key and taken into the chain here, and the card of that
   * epoch (rule 346), checked against the chain as the backend will check it (rule 347). Nothing is sent.
   */
  peersHead(at: number, from: number): Done<{ readonly head: Uint8Array; readonly card: Uint8Array }> {
    const made = this.epochHead("peers", at, from);
    if (!made.ok) {
      return made;
    }
    const card = this.peerCard(1, at);
    return card.ok ? { ok: true, head: made.head, card: card.card } : card;
  }

  /** The next head, adding epoch 1 of `scope` from `from`, signed with the identity key and taken into the chain here. Nothing is sent. */
  epochHead(scope: string, at: number, from: number): Done<{ readonly head: Uint8Array }> {
    const last = this.#chain.last();
    const listed = attempt(() => this.crypto.decodeObject("bundle", this.#heads.at(-1) ?? new Uint8Array()), "invalid_object");
    if (!listed.ok) {
      return listed;
    }
    const entry = this.#keys.epochEntry({ scope, epoch: 1, from });
    const scopes = [...(listed.object.scopes as TapeMap[]), entry].sort(scopeOrder);
    // `ext` carries on as it is: a chain with a `vault` epoch needs the last head's `ext.vault` in every head after it.
    const ext = listed.object.ext === undefined ? {} : { ext: listed.object.ext };
    const members: TapeMap = { seq: last.seq + 1, account: last.account, prev: last.head, at, devices: listed.object.devices as TapeMap[], scopes, ...ext };
    const signed = this.#keys.signHead(members);
    if (!signed.ok) {
      return signed;
    }
    const taken = this.takeHead(signed.head);
    return taken.ok ? { ok: true, head: signed.head } : taken;
  }

  /** The chain's heads from the genesis, the ones made here among them. */
  heads(): Uint8Array[] {
    return [...this.#heads];
  }

  /** Takes the next head into the chain here, once it extends it. */
  takeHead(head: Uint8Array): Done<object> {
    const extended = attempt(() => this.#chain.extend(head), "invalid_object");
    if (extended.ok) {
      this.#heads.push(head);
    }
    return extended;
  }

  /** The account's card of a `peers` epoch (rule 346), from the root key, checked against the chain (rule 347). */
  peerCard(epoch: number, at: number): Done<{ readonly card: Uint8Array }> {
    const made = this.#keys.peerCard({ chain: this.#chain, epoch, at });
    if (!made.ok) {
      return made;
    }
    const checked = attempt(() => this.#chain.verifyOwnCard(made.card), "invalid_object");
    return checked.ok ? { ok: true, card: made.card } : checked;
  }

  /** A first line statement (rule 357), made where a phone's native core would make it. */
  identityLine(at: number): Done<{ readonly statement: Uint8Array }> {
    return this.#keys.firstLine({ heads: this.#heads, at });
  }

  /** The id of a line statement: what a link and a join proof carry as `first` (rule 32). */
  statementId(statement: Uint8Array): Done<{ readonly id: Uint8Array }> {
    const decoded = attempt(() => this.crypto.decodeObject("peer-line", statement), "invalid_object");
    return decoded.ok ? { ok: true, id: decoded.id } : decoded;
  }

  /** This account's own served line, checked against its chain (rule 358): the id of its statement 0. */
  checkOwnLine(line: readonly Uint8Array[]): Done<{ readonly first: Uint8Array }> {
    const [first] = line;
    if (first === undefined) {
      return { ok: false, code: "no_line" };
    }
    // Held, not new: a new first statement comes alone, and this is the whole line as served.
    const checked = attempt(() => this.#chain.verifyOwnLine({ held: [...line], statements: [], now: null }), "invalid_object");
    if (!checked.ok) {
      return checked;
    }
    const id = this.statementId(first);
    return id.ok ? { ok: true, first: id.id } : id;
  }

  inviteKeys(parts: {
    readonly secret: Uint8Array;
    readonly inviter: Uint8Array;
    readonly invite: Uint8Array;
  }): Done<{ readonly lookupKey: Uint8Array; readonly lookup: Uint8Array }> {
    return attempt(() => this.crypto.inviteKeys(parts), "malformed_invite");
  }

  contactKey(parts: { readonly secret: Uint8Array; readonly inviter: Uint8Array; readonly invite: Uint8Array }): Done<{ readonly key: Uint8Array }> {
    return attempt(() => this.crypto.contactKey(parts), "malformed_invite");
  }

  acceptProof(parts: {
    readonly secret: Uint8Array;
    readonly inviter: Uint8Array;
    readonly invite: Uint8Array;
    readonly redeemer: Uint8Array;
    readonly first: Uint8Array;
  }): Done<{ readonly proof: Uint8Array }> {
    return attempt(() => this.crypto.acceptProof(parts), "malformed_invite");
  }

  checkAcceptProof(parts: {
    readonly secret: Uint8Array;
    readonly inviter: Uint8Array;
    readonly invite: Uint8Array;
    readonly redeemer: Uint8Array;
    readonly first: Uint8Array;
    readonly proof: Uint8Array;
  }): Done<object> {
    return attempt(() => this.crypto.checkAcceptProof(parts), "bad_join_proof");
  }

  /** A contact card's box (rules 55 and 56) under the pair's contact key, from a fresh 32-byte `n`. */
  sealCard(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly card: ContactCard }): Done<{ readonly box: Uint8Array }> {
    const { card } = input;
    const members: TapeMap = {
      v: 1,
      from: card.from,
      to: card.to,
      rev: card.rev,
      name: card.name,
      creature: card.creature,
      ...(card.birthday === undefined ? {} : { birthday: card.birthday }),
      at: card.at,
    };
    const sealed = attempt(
      () => this.#test.runVector("people", "seal_contact_card", { key: input.key, invite: input.invite, n: this.#random(32), card: members }),
      "unavailable_here",
    );
    return sealed.ok ? { ok: true, box: bytesOf(sealed.outputs.box, "the box") } : sealed;
  }

  /** Opens a box (rule 56) as `from` wrote it to `to` under `invite` at `rev`. */
  openCard(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Done<{ readonly card: CardFace }> {
    const opened = attempt(() => this.#test.runVector("people", "open_contact_card", { ...input }), "bad_contact_card");
    if (!opened.ok) {
      return opened;
    }
    const card = opened.outputs.card as TapeMap;
    const face: CardFace = {
      name: String(card.name),
      creature: String(card.creature),
      ...(typeof card.birthday === "string" ? { birthday: card.birthday } : {}),
    };
    return { ok: true, card: face };
  }

  /** A picture made clean (rule 61): its pixels as a new JPEG and nothing else of the file, or the core's refusal of it. */
  cleanPhoto(picture: Uint8Array): Done<{ readonly jpeg: Uint8Array }> {
    const cleaned = attempt(() => this.#test.runVector("people", "clean_photo", { picture }), "unavailable_here");
    return cleaned.ok ? { ok: true, jpeg: bytesOf(cleaned.outputs.jpeg, "the photo") } : cleaned;
  }

  /** A photo's box (rule 62) under the pair's contact key, from a fresh 32-byte `n`; without a `jpeg` it says the photo was taken away. */
  sealPhoto(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly photo: PhotoFace }): Done<{ readonly box: Uint8Array }> {
    const photo: TapeMap = { v: 1, ...input.photo };
    const sealed = attempt(
      () => this.#test.runVector("people", "seal_contact_photo", { key: input.key, invite: input.invite, n: this.#random(32), photo }),
      "unavailable_here",
    );
    return sealed.ok ? { ok: true, box: bytesOf(sealed.outputs.box, "the box") } : sealed;
  }

  /** Opens a photo's box as `from` wrote it to `to` under `invite` at `rev`. */
  openPhoto(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Done<{ readonly jpeg?: Uint8Array }> {
    const opened = attempt(() => this.#test.runVector("people", "open_contact_photo", { ...input }), "bad_contact_photo");
    if (!opened.ok) {
      return opened;
    }
    const { jpeg } = opened.outputs.photo as TapeMap;
    return { ok: true, ...(jpeg instanceof Uint8Array ? { jpeg } : {}) };
  }

  /** `verify_person` at first sight with the first id a link or a join proof gave (rule 32), following handoffs as a full device does. */
  #checked(contact: Uint8Array, served: ServedPerson, firstId: Uint8Array): Done<{ readonly walked: Pinned }> {
    const [first, ...rest] = served.line;
    if (first === undefined) {
      return { ok: false, code: "stale_line" };
    }
    const checked = attempt(
      () =>
        this.crypto.verifyPerson({
          contact,
          first,
          line: rest,
          ...(served.card === undefined ? {} : { card: served.card }),
          pin: null,
          firstId,
          handoffs: true,
        }),
      "core_threw",
    );
    if (!checked.ok) {
      return checked;
    }
    if (checked.moved) {
      return { ok: false, code: "moved" };
    }
    if (checked.card === null) {
      return { ok: false, code: "no_card" };
    }
    const { moved: _moved, card, ...walked } = checked;
    return { ok: true, walked: { ...walked, epoch: card.epoch } };
  }

  /** Whether the served record is the one the first id names, and the identity it has now. Signs nothing. */
  checkPerson(contact: Uint8Array, served: ServedPerson, firstId: Uint8Array): Done<{ readonly identity: Uint8Array }> {
    const checked = this.#checked(contact, served, firstId);
    return checked.ok ? { ok: true, identity: checked.walked.identity } : checked;
  }

  /** The first id a pin holds, and whether it counts: one signed before the account's newest rotation doesn't (rule 349). */
  pinned(pin: Uint8Array): Done<{ readonly first: Uint8Array; readonly counts: boolean }> {
    const read = attempt(() => this.crypto.decodeObject("contact-pin", pin), "core_threw");
    if (!read.ok) {
      return read;
    }
    const { first, own } = read.object;
    return first instanceof Uint8Array ? { ok: true, first, counts: Number(own) === this.#chain.lineState().rotations } : { ok: false, code: "malformed" };
  }

  /** Checks the contact and signs a pin of what the check gives (rule 349), with the background key. Nothing is sent. */
  signPin(contact: Uint8Array, served: ServedPerson, firstId: Uint8Array, at: number): Done<{ readonly pin: Uint8Array }> {
    const checked = this.#checked(contact, served, firstId);
    if (!checked.ok) {
      return checked;
    }
    const { walked } = checked;
    const members: TapeMap = {
      account: this.account(),
      own: this.#chain.lineState().rotations,
      contact,
      first: walked.first,
      n: walked.n,
      line: walked.line,
      rotations: walked.rotations,
      identity: walked.identity,
      floor: walked.floor,
      epoch: walked.epoch,
      at,
    };
    const signed = this.#keys.sign("contact-pin", members);
    return signed.ok ? { ok: true, pin: signed.signed } : signed;
  }
}
