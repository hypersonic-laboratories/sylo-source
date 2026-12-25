// For tests only: a contact's side of a person record (crypto objects spec, rules 346, 356 and 357), made by the crypto core's test build as their
// phone makes it: their line, statement by statement, each signed by a trusted key of theirs, and the card of the identity it ends at.
import type { SyloCrypto, TapeMap } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { phoneCore } from "../device/test-core.ts";

interface Signer {
  readonly pk: Uint8Array;
  readonly secret: Uint8Array;
  readonly kid: Uint8Array;
}

const bytesOf = (value: unknown): Uint8Array => {
  if (!(value instanceof Uint8Array)) {
    throw new Error("the core gave no bytes");
  }
  return value;
};

/** The order of the ids in a statement's set. */
const byBytes = (a: Uint8Array, b: Uint8Array): number => {
  const at = a.findIndex((byte, index) => byte !== b[index]);
  return (a[at] ?? 0) - (b[at] ?? 0);
};

const random = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

/** A P-256 key as a phone's biometric key is, held here in the clear. */
async function newSigner(core: SyloCrypto): Promise<Signer> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pk = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const { d } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as { readonly d?: string };
  return { pk, secret: decodeBase64url(d ?? "") ?? new Uint8Array(), kid: core.keyId("es256", pk) };
}

/** How a line names an account that never locked a device out: `H(T("sylo/v1/peer-line-head", account))` (rule 356). */
async function headName(account: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const tag = new TextEncoder().encode("sylo/v1/peer-line-head");
  const tagged = Uint8Array.of(0x82, 0x60 + tag.length, ...tag, 0x58, account.length, ...account);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", tagged));
}

export class ContactLine {
  readonly account: Uint8Array;
  /** The line as the backend serves it, from statement 0, and the newest card under its current identity. */
  statements: Uint8Array[] = [];
  readonly #core: SyloCrypto;
  readonly #trusted: Signer;
  /** Another phone of theirs, whose key the line trusts too until they lock it out. */
  readonly #lost: Signer;
  readonly #stranger: Signer;
  readonly #ids: Uint8Array[] = [];
  #ark: Uint8Array = random();
  /** The root key they began with, which each of their phones held. */
  readonly #first: Uint8Array = this.#ark;
  #rotations = 0;
  #floor = 0;
  /** What names the account's newest lock-out, and what named it with none. */
  #head: Uint8Array;
  readonly #none: Uint8Array;
  #at: number;
  #isLostOut: boolean = false;

  private constructor(core: SyloCrypto, account: Uint8Array, given: { trusted: Signer; lost: Signer; stranger: Signer; head: Uint8Array; at: number }) {
    this.#core = core;
    this.account = account;
    this.#trusted = given.trusted;
    this.#lost = given.lost;
    this.#stranger = given.stranger;
    this.#head = given.head;
    this.#none = given.head;
    this.#at = given.at;
    this.#begin();
  }

  /** A contact with a first statement, signed a day before `now`. */
  static async make(now: number): Promise<ContactLine> {
    const [core, account] = [await phoneCore(), random()];
    const [trusted, lost, stranger] = [await newSigner(core), await newSigner(core), await newSigner(core)];
    return new ContactLine(core, account, { trusted, lost, stranger, head: await headName(account), at: now - 86_400_000 });
  }

  get identity(): Uint8Array {
    return bytesOf(this.#vector("crypto-objects", "derive_account", { ark: this.#ark }).identity);
  }

  /** The id of statement `n`. */
  id(n: number): Uint8Array {
    return bytesOf(this.#ids[n]);
  }

  /** The card of the newest identity, of its `epoch`: the lowest its last lock-out allows, when left out. */
  card(epoch: number = Math.max(1, this.#floor)): Uint8Array {
    return bytesOf(this.#vector("crypto-objects-peers", "make_peer_card", { ark: this.#ark, account: this.account, epoch, kem: 32, at: this.#at + 1 }).card);
  }

  /** `times` changes of the trusted set: statements under the same identity. */
  set(times = 1): void {
    for (let i = 0; i < times; i += 1) {
      this.#state({ step: "set", identity: this.identity });
    }
  }

  /**
   * They lock a device out: a handoff to a new identity, whose cards begin at `floor`. `signed` says how its check goes: by the trusted key, by one
   * nobody trusts, with a signature that is wrong, or after a statement that isn't the one before it. The first one locks the other phone out.
   */
  lockOut(floor: number = this.#floor + 1, signed: "trusted" | "stranger" | "wrong" | "broken" = "trusted"): void {
    const was = this.identity;
    this.#ark = random();
    this.#rotations += 1;
    this.#isLostOut = true;
    this.#floor = floor;
    this.#head = random();
    this.#state({ step: "rotate", was, identity: this.identity }, signed);
  }

  /**
   * What the phone they locked out makes with whoever serves the record: the line as it stood before statement `n`, then a handoff that phone signed, to an
   * identity it holds the key of, and `more` statements after it. The line itself is as it was.
   */
  sibling(n: number, more = 1): Pick<ContactLine, "statements" | "id" | "identity" | "card"> {
    const other = new ContactLine(this.#core, this.account, {
      trusted: this.#lost,
      lost: this.#trusted,
      stranger: this.#stranger,
      head: this.#none,
      at: this.#at,
    });
    other.#ark = this.#first;
    other.statements = this.statements.slice(0, n);
    other.#ids.splice(0, other.#ids.length, ...this.#ids.slice(0, n));
    other.lockOut();
    other.set(more);
    return other;
  }

  /** The line started over: another statement 0 in the place of all of it. */
  startOver(): void {
    this.statements = [];
    this.#ids.length = 0;
    this.#rotations = 0;
    this.#floor = 0;
    this.#head = this.#none;
    this.#isLostOut = false;
    // signed later than the first one, so it is another statement
    this.#at += 3_600_000;
    this.#begin();
  }

  #begin(): void {
    this.#state({ step: "first", identity: this.identity });
  }

  #state(members: TapeMap, signed: "trusted" | "stranger" | "wrong" | "broken" = "trusted"): void {
    const key = signed === "stranger" ? this.#stranger : this.#trusted;
    const made = this.#vector("crypto-objects-peers", "make_line_statement", {
      account: this.account,
      n: this.statements.length,
      at: this.#at + this.statements.length,
      prev: signed === "broken" ? random() : (this.#ids.at(-1) ?? this.account),
      rotations: this.#rotations,
      floor: this.#floor,
      head: this.#head,
      set: this.#isLostOut ? [this.#trusted.kid] : [this.#trusted.kid, this.#lost.kid].sort(byBytes),
      key: { pk: key.pk, alg: "es256" },
      secret: key.secret,
      ...members,
    });
    const statement = bytesOf(made.statement);
    if (signed === "wrong") {
      // inside the signature: the first member of a signed object's map, 64 bytes from the eighth on
      statement[20] = (statement[20] ?? 0) ^ 1;
    }
    this.statements.push(statement);
    this.#ids.push(bytesOf(made.id));
  }

  #vector(spec: string, operation: string, inputs: TapeMap): TapeMap {
    const outcome = this.#core.runVector(spec, operation, inputs);
    if (!outcome.ok) {
      throw new Error(`${operation}: ${outcome.code}`);
    }
    return outcome.outputs;
  }
}
