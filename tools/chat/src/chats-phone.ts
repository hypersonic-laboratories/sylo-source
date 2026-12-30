// A scripted phone, for two people who write to each other (docs/specs/chats/v1.md): what the app does with an account's keys (apps/app/src/core/device and
// core/people), with no phone. The terminal's own dev device can't stand in for one here. No chain ever trusts a key of a dev device's, so its account can lock
// nothing out, and what happens at a lock-out is most of what there is to look at. This phone is a full device as the crypto core knows one: its account began
// with it, and its `biometric` key is trusted from the first head on.
//
// The core is its test build, as in ./people-device.ts, since the released module leaves out what only a phone's or a computer's own core makes. The package
// refuses that build for production. The phone's chip is ./chats-keys.ts, software in a file beside the dev devices' own, `~/.sylo/chat-phones-<env>.json`.
import { join } from "node:path";
import type { BundleChain, DeviceSigned, KeyRole, LineActBegun, PlatformDevice, Prepared, RotationMade, SyloCrypto, Talk, TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { PhoneChip, type SavedKeys } from "./chats-keys.ts";
import type { SigningKeys } from "./device.ts";
import type { Environment } from "./options.ts";
import { PeopleError } from "./people.ts";
import type { Answer, PeopleBackend } from "./people-backend.ts";
import { attempt, type Done, PeopleDevice, type PersonKeys } from "./people-device.ts";
import { type Files, readObjectFile } from "./sign-in.ts";

/** The epochs an account begins with on a phone, as the app's own first head has them. */
const FIRST_SCOPES = ["connectors", "conversation", "core", "files", "profile", "vault", "workspace"] as const;
/** The scope that a talk record's box is sealed to (crypto objects spec, rule 371). */
const TALK_BOX = "talk-box";
/** An epoch starts a little in the past, so another clock takes it for one of now. */
const EARLIER_MS = 60_000;

/** `~/.sylo/chat-phones-<env>.json`: each scripted phone's keys and its sealed device, by dev user. Its owner's alone. */
export function phoneFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `chat-phones-${env}.json`);
}

/** A phone as it is kept between runs. `next` is a lock-out that was made and whose answer hasn't come: the backend's chain says whether it was stored. */
interface SavedPhone {
  readonly keys: SavedKeys;
  readonly device: string;
  readonly genesis: string;
  readonly next?: { readonly device: string; readonly head: string };
}

/** Where one user's phone is kept. */
export interface PhonePlace {
  readonly files: Files;
  readonly path: string;
  readonly user: string;
}

/** What a phone makes that turns its account's root key by itself: a head and a line statement at its end that no backend stored, and the talk card and secrets that
 * go with them. */
export interface OwnTurn {
  readonly chain: BundleChain;
  readonly line: readonly Uint8Array[];
  readonly card: Uint8Array;
  readonly talk: Talk;
}

/** The account's newest talk card with the secrets that go with it, which stay in the core. */
export interface MyTalk {
  readonly card: Uint8Array;
  readonly talk: Talk;
}

export function given<T extends object>(result: Done<T>, doing: string): { readonly ok: true } & T {
  if (!result.ok) {
    throw new PeopleError(`the core refused ${doing}: ${result.code}`);
  }
  return result;
}

export function stored<T>(answer: Answer<T>, doing: string): T {
  if (!answer.ok) {
    throw new PeopleError(`the backend refused ${doing}: ${answer.status === 0 ? answer.code : `HTTP ${answer.status} (${answer.code})`}`);
  }
  return answer.value;
}

const same = (one: Uint8Array, two: Uint8Array): boolean => one.length === two.length && one.every((byte, at) => byte === two[at]);

/** The account's keys on this phone. A lock-out puts another device in the place of the one it holds. */
export class PhoneKeys implements PersonKeys, SigningKeys {
  readonly crypto: SyloCrypto;
  readonly chip: PhoneChip;
  device: PlatformDevice;

  constructor(crypto: SyloCrypto, chip: PhoneChip, device: PlatformDevice) {
    this.crypto = crypto;
    this.chip = chip;
    this.device = device;
  }

  /** An object of these members, signed by the chip's key of `role`: the core makes the bytes and checks the signature. */
  signed(type: DeviceSigned, members: TapeMap, role: KeyRole): Done<{ readonly signed: Uint8Array }> {
    const prepared = attempt(() => this.device.prepare(type, members, role), "core_threw");
    return prepared.ok ? attempt(() => this.device.finish({ type, role, ...this.answered(prepared, role) }), "core_threw") : prepared;
  }

  /** What the chip says to what the core gave it to sign. */
  answered({ body, message }: Prepared, role: KeyRole): { readonly body: Uint8Array; readonly signature: Uint8Array } {
    return { body, signature: this.chip.sign(role, message) };
  }

  sign(type: DeviceSigned, members: TapeMap, role: KeyRole = "background"): ReturnType<SigningKeys["sign"]> {
    return this.signed(type, members, role) as ReturnType<SigningKeys["sign"]>;
  }

  seal(input: Parameters<SigningKeys["seal"]>[0]): ReturnType<SigningKeys["seal"]> {
    return this.device.seal(input);
  }

  open(input: Parameters<SigningKeys["open"]>[0]): ReturnType<SigningKeys["open"]> {
    return this.device.open(input);
  }

  sealIntentKeys(input: Parameters<SigningKeys["sealIntentKeys"]>[0]): ReturnType<SigningKeys["sealIntentKeys"]> {
    return this.device.sealIntentKeys(input);
  }

  logEntry(input: Parameters<SigningKeys["logEntry"]>[0]): ReturnType<SigningKeys["logEntry"]> {
    // a phone's log pin goes with the platform's signature over it (backend API rule 75), which nothing here makes: this phone writes its entries bare
    const { pin, ...bare } = input;
    if (pin !== undefined) {
      throw new PeopleError("a scripted phone writes no log pin");
    }
    return this.device.logEntry(bare);
  }

  deposit(input: Parameters<SigningKeys["deposit"]>[0]): ReturnType<SigningKeys["deposit"]> {
    return this.device.deposit(input);
  }

  epochEntry(epoch: { readonly scope: string; readonly epoch: number; readonly from: number }): TapeMap {
    return this.device.epochEntry(epoch);
  }

  signHead(members: TapeMap): Done<{ readonly head: Uint8Array }> {
    return attempt(() => this.device.signHead(members), "invalid_object");
  }

  peerCard(input: { readonly chain: BundleChain; readonly epoch: number; readonly at: number }): Done<{ readonly card: Uint8Array }> {
    return attempt(() => this.device.peerCard(input), "unavailable_here");
  }

  firstLine({ heads, at }: { readonly heads: readonly Uint8Array[]; readonly at: number }): Done<{ readonly statement: Uint8Array }> {
    const opened = attempt(() => this.crypto.openChain({ heads: [...heads], pinned: null }), "invalid_object");
    if (!opened.ok) {
      return opened;
    }
    try {
      const members = attempt(() => this.crypto.firstLineMembers({ chain: opened.chain, at }), "line_unavailable_here");
      const signed = members.ok ? this.signed("peer-line", members.members, "biometric") : members;
      return signed.ok ? { ok: true, statement: signed.signed } : signed;
    } finally {
      opened.chain.drop();
    }
  }
}

function savedAt(place: PhonePlace): SavedPhone | undefined {
  const entry = readObjectFile(place.files, place.path)[place.user] as SavedPhone | undefined;
  if (entry !== undefined && (typeof entry.device !== "string" || typeof entry.genesis !== "string" || typeof entry.keys !== "object")) {
    throw new PeopleError(`${place.path} holds an entry for ${place.user} that isn't a scripted phone; nothing was changed`);
  }
  return entry;
}

function keep(place: PhonePlace, phone: SavedPhone): void {
  place.files.writeText(place.path, `${JSON.stringify({ ...readObjectFile(place.files, place.path), [place.user]: phone }, null, 2)}\n`);
}

/** What the phone keeps of its device, sealed to the chip's `vault` key and opened with its answer, as a real one keeps it. */
function sealedDevice(chip: PhoneChip, device: PlatformDevice): string {
  return encodeBase64url(given(device.sealVault(chip.publicKey("vault")), "to seal the phone's device").vault);
}

function openedDevice(crypto: SyloCrypto, chip: PhoneChip, kept: string): PlatformDevice {
  const vault = decodeBase64url(kept) ?? new Uint8Array();
  const { request, point } = given(crypto.requestVault(vault), "the phone's kept device");
  return given(crypto.openVault({ request, vault, shared: chip.agree("vault", point) }), "to open the phone's kept device").device;
}

/** The phone of one dev user, as kept or made now, and its account's first head. It is kept before anything is posted, as the terminal's dev device is. */
export function savedPhone(crypto: SyloCrypto, place: PhonePlace, now: number): { readonly keys: PhoneKeys; readonly genesis: Uint8Array } {
  const kept = savedAt(place);
  if (kept !== undefined) {
    const chip = PhoneChip.from(kept.keys);
    return { keys: new PhoneKeys(crypto, chip, openedDevice(crypto, chip, kept.device)), genesis: decodeBase64url(kept.genesis) ?? new Uint8Array() };
  }
  const chip = PhoneChip.make();
  const { device } = given(crypto.createDevice({ keys: [...chip.listed()] }), "a new phone");
  const { head } = given(device.genesis({ at: now, epochs: FIRST_SCOPES.map((scope) => ({ scope, epoch: 1, from: now })) }), "the account's first head");
  keep(place, { keys: chip.saved(), device: sealedDevice(chip, device), genesis: encodeBase64url(head) });
  return { keys: new PhoneKeys(crypto, chip, device), genesis: head };
}

/** Takes the device of a lock-out whose answer never came, when `heads`, the backend's own chain, holds its head: called before the chain is opened with the keys. */
export function settleLockOut(keys: PhoneKeys, place: PhonePlace, heads: readonly Uint8Array[]): void {
  const kept = savedAt(place);
  if (kept?.next === undefined) {
    return;
  }
  const { next, ...phone } = kept;
  const head = decodeBase64url(next.head) ?? new Uint8Array();
  if (heads.some((each) => same(each, head))) {
    keys.device = openedDevice(keys.crypto, keys.chip, next.device);
    keep(place, { ...phone, device: next.device });
  } else {
    keep(place, phone);
  }
}

export interface ChatPhoneInput {
  readonly keys: PhoneKeys;
  readonly device: PeopleDevice;
  readonly backend: PeopleBackend;
  readonly place: PhonePlace;
  readonly now?: () => number;
}

/** What one phone does for its chats beside the chats themselves: its talk card, its lock-out, and what its notification code keeps. */
export class ChatPhone {
  readonly keys: PhoneKeys;
  readonly device: PeopleDevice;
  readonly backend: PeopleBackend;
  readonly now: () => number;
  readonly #place: PhonePlace;
  #talk: MyTalk | undefined;
  /** The account's line as this phone last read it. */
  #line: readonly Uint8Array[] = [];

  constructor(input: ChatPhoneInput) {
    this.keys = input.keys;
    this.device = input.device;
    this.backend = input.backend;
    this.now = input.now ?? Date.now;
    this.#place = input.place;
  }

  get crypto(): SyloCrypto {
    return this.keys.crypto;
  }

  get user(): string {
    return this.#place.user;
  }

  /** The device's id in the account's chain. */
  id(): Uint8Array {
    return this.keys.device.info().id;
  }

  register(): Promise<void> {
    return this.backend.putDevice(this.id(), "ios").then((answer) => void stored(answer, `to register ${this.user}'s phone`));
  }

  /** The newest talk card and its secrets: there once `readyForChats` ran, and again after a lock-out's `finishLockOut`. */
  get talk(): MyTalk {
    if (this.#talk === undefined) {
      throw new PeopleError(`${this.user} has no talk card yet`);
    }
    return this.#talk;
  }

  /** The account's own line as the backend serves it, which passes its check against this phone's chain (crypto objects spec, rule 358). */
  async ownLine(): Promise<readonly Uint8Array[]> {
    const { line } = stored(await this.backend.person(this.device.accountId()), "the person's own record");
    given(this.device.checkOwnLine(line), "the person's own line");
    this.#line = line;
    return line;
  }

  /** The first epoch of `talk-box`, a talk record and its card, where the account lacks them (the chats spec, rule 20). */
  async readyForChats(): Promise<string> {
    const now = this.now();
    if (!this.device.chain.currentEpoch(TALK_BOX, now).ok) {
      const { head } = given(this.device.epochHead(TALK_BOX, now, now - EARLIER_MS), "a head with the first epoch of talk-box");
      stored(await this.backend.postHead(head), "that head");
    }
    if (this.keys.device.rotatedTalk({ chain: this.device.chain, now }).ok) {
      await this.finishLockOut();
    }
    const { talk: served } = stored(await this.backend.person(this.device.accountId()), "the person's own record");
    const held = served === undefined ? undefined : await this.talkOf(served);
    if (held !== undefined && served !== undefined) {
      this.#talk = { card: served, talk: held };
      return "a talk card, as before";
    }
    const n = served === undefined ? 1 : this.#cardNumber(served) + 1;
    const made = given(this.keys.device.makeTalk({ chain: this.device.chain, n, now }), "a talk card");
    await this.#keepTalk(made);
    return `talk card ${n} stored`;
  }

  #cardNumber(card: Uint8Array): number {
    return given(this.device.chain.verifyOwnTalkCard(card), "the talk card the backend serves").n;
  }

  /** Record first and card second (crypto objects spec, rule 373): a card whose secrets nobody kept would leave every word sealed to it shut. */
  async #keepTalk(made: { readonly id: string; readonly envelope: Uint8Array; readonly card: Uint8Array; readonly talk: Talk }): Promise<void> {
    const put = await this.backend.changeset([{ op: "put", scope: "vault", kind: "talk", id: made.id, version: 1, envelope: made.envelope }]);
    if (!put.ok && put.code !== "version_conflict") {
      stored(put, "the talk record");
    }
    stored(await this.backend.putTalkCard(made.card), "the talk card");
    this.#talk = { card: made.card, talk: made.talk };
  }

  /** The secrets that go with a talk card of this account's, an old one's too, out of the records the backend keeps; undefined for none. */
  async talkOf(card: Uint8Array): Promise<Talk | undefined> {
    const named = given(this.crypto.decodeObject("talk-card", card), "a talk card").object;
    for (const { id, version, envelope } of stored(await this.backend.records("vault", "talk"), "the talk records")) {
      const opened = this.keys.device.openTalk({ chain: this.device.chain, id, version, seen: null, envelope });
      if (opened.ok && named.pk instanceof Uint8Array && same(opened.keys.pk, named.pk)) {
        return opened.talk;
      }
    }
    return undefined;
  }

  /**
   * A second phone of the account, with a chip of its own, approved on this one with the key of `role` (crypto objects spec, rule 114). By the `biometric` key the new
   * phone's own one is trusted from then on, so the head comes with the line statement that says so (rule 357); by the `passcode` key it isn't, and none does. The two
   * phones' handshake isn't run: the root key goes from one device to the other inside the core. It is kept in no file, since it is there to be locked out.
   */
  async pairs(role: "biometric" | "passcode"): Promise<ChatPhone> {
    const { keys, device, crypto } = this;
    const { chain } = device;
    const at = this.now();
    const chip = PhoneChip.make();
    const second = given(crypto.deviceFromPlatform({ device: keys.device, keys: [...chip.listed()] }), "a second phone").device;
    const entry = second.deviceEntry();
    const { members } = given(chain.changeMembers({ add: entry, at }), "a second phone's entry");
    const statement = given(keys.signed("device-change", members, role), "to approve a second phone").signed;
    const change = { chain, statement, entry, at };
    const made: { readonly head: Uint8Array; readonly statement?: Uint8Array } =
      role === "biometric" ? await this.#onLine(change) : given(keys.device.signChangeHead(change), "the head that lists a second phone");
    stored(await this.backend.postHead(made.head, undefined, made.statement), `the head that lists a second phone, approved with the ${role} key`);
    given(device.takeHead(made.head), "the head that lists a second phone");
    const own = new PhoneKeys(crypto, chip, second);
    const opened = given(PeopleDevice.open({ crypto, test: crypto, keys: own, heads: device.heads() }), "the second phone's chain").device;
    const phone = new ChatPhone({ keys: own, device: opened, backend: this.backend, place: this.#place, now: this.now });
    await phone.readyForChats();
    await phone.ownLine();
    return phone;
  }

  /**
   * Removes another device of the account with a plain head (crypto objects spec, rule 114), approved with this phone's biometric key: "Remove" and not "Remove and
   * lock out", so no root key turns and no talk card is made. A trusted signer's removal moves the trusted set, so its head comes with the line statement (rule 357);
   * the core says whether it does.
   */
  async removes(other: ChatPhone): Promise<void> {
    const { keys, device } = this;
    const at = this.now();
    const { members } = given(device.chain.changeMembers({ remove: other.id(), at }), "a device's removal");
    const statement = given(keys.signed("device-change", members, "biometric"), "to approve a device's removal").signed;
    const change = { chain: device.chain, statement, at };
    const begun = keys.device.signChangeHeadOnLine({ ...change, line: [...(await this.ownLine())] });
    // `line_mismatch`: the change leaves the trusted set as it was, and its head needs no statement.
    const made: { readonly head: Uint8Array; readonly statement?: Uint8Array } =
      !begun.ok && begun.code === "line_mismatch"
        ? given(keys.device.signChangeHead(change), "the head that removes a device")
        : this.#lineAct(given(begun, "the head that removes a device"));
    stored(await this.backend.postHead(made.head, undefined, made.statement), "the head that removes a device");
    given(device.takeHead(made.head), "the head that removes a device");
  }

  /** Takes in every head `other`, a phone of the same account, holds and this one lacks: what another device posted, as a device reads it at its next start. */
  caughtUpWith(other: ChatPhone): void {
    for (const head of other.device.heads().slice(this.device.heads().length)) {
      given(this.device.takeHead(head), "a head another phone of the account posted");
    }
  }

  /** The head of a change that moves the trusted signers, with the line statement that states it: the core gives both or neither (rule 357). */
  async #onLine(
    change: Omit<Parameters<PlatformDevice["signChangeHeadOnLine"]>[0], "line">,
  ): Promise<{ readonly head: Uint8Array; readonly statement: Uint8Array }> {
    const { keys } = this;
    const line = [...(await this.ownLine())];
    return this.#lineAct(given(keys.device.signChangeHeadOnLine({ ...change, line }), "the head of a change on the line"));
  }

  /** A change on the line that the core holds back, finished with the line statement its biometric key signs. */
  #lineAct({ act, statement: asked }: LineActBegun): { readonly head: Uint8Array; readonly statement: Uint8Array } {
    const { keys, crypto } = this;
    if (asked === null) {
      throw new PeopleError("the core asked no key for the statement of a change on the line");
    }
    const statement = given(keys.device.finish({ type: "peer-line", role: "biometric", ...keys.answered(asked, "biometric") }), "that statement").signed;
    return given(crypto.finishLineAct({ act, statement }), "the head of a change on the line");
  }

  /** A new root key, made on this phone from the chain it has and `line`: the head, the handoff that passes the line on, and the device under a new id. */
  #turned(line: readonly Uint8Array[]): RotationMade & { readonly handoff: Uint8Array } {
    const { keys } = this;
    const { chain } = this.device;
    const old = keys.device;
    const begun = given(old.beginRotation({ chain, now: this.now(), authority: "biometric", line: [...line], talk: true }), "to begin a lock-out");
    if (begun.statement === null) {
      throw new PeopleError("the core asked no key for a lock-out");
    }
    const held = given(old.holdRotation({ rotation: begun.rotation, chain, statement: keys.answered(begun.statement, "biometric") }), "a lock-out's head");
    const made = held.made ?? given(old.finishHandoff({ held: held.held, ...keys.answered(held.handoff, "biometric") }), "a lock-out's handoff");
    if (made.handoff === null || made.card === null) {
      throw new PeopleError("the core made a lock-out with no handoff or no peer card");
    }
    return { ...made, handoff: made.handoff };
  }

  /** What this phone could make once it was locked out: a turn of its own from the line it last read, since its key was trusted there (the chats spec, rule 13). */
  turnsAlone(): OwnTurn {
    const made = this.#turned(this.#line);
    const { chain } = given(this.crypto.openChain({ heads: [...this.device.heads(), made.head], pinned: null }), "a turn of its own");
    const talk = given(made.device.rotatedTalk({ chain, now: this.now() }), "the talk keys of a turn of its own").made;
    if (talk === null) {
      throw new PeopleError("a turn of its own came with no talk keys");
    }
    return { chain, line: [...this.#line, made.handoff], card: talk.card, talk: talk.talk };
  }

  /**
   * "Remove and lock out" (crypto objects spec, rules 340, 357 and 383): a new root key, the handoff that passes the line on to it, and the head they go with, in one
   * request. That head lists this phone alone, under a new id. The next talk card is made with it and waits: `finishLockOut` stores it, so that what happens in
   * between can be looked at.
   */
  async lockOut(): Promise<void> {
    const { keys, device } = this;
    const made = this.#turned(await this.ownLine());
    const kept = savedAt(this.#place);
    if (kept === undefined) {
      throw new PeopleError(`${this.#place.path} lost ${this.user}'s phone`);
    }
    const next = { device: sealedDevice(keys.chip, made.device), head: encodeBase64url(made.head) };
    // Kept before it is sent: an answer that never comes must not leave the account with a root key nobody has.
    keep(this.#place, { ...kept, next });
    stored(await this.backend.postHead(made.head, made.card ?? undefined, made.handoff), "a lock-out");
    given(device.takeHead(made.head), "the lock-out's own head");
    keys.device = made.device;
    keep(this.#place, { ...kept, device: next.device });
    await this.register();
  }

  /** Stores the talk card a lock-out made (rule 383): until then nobody can seal to this person. */
  async finishLockOut(): Promise<void> {
    const { keys } = this;
    const { made } = given(keys.device.rotatedTalk({ chain: this.device.chain, now: this.now() }), "the lock-out's talk keys");
    if (made === null) {
      return;
    }
    await this.#keepTalk(made);
    keys.device.talkStored();
    const kept = savedAt(this.#place);
    if (kept !== undefined) {
      keep(this.#place, { ...kept, device: sealedDevice(keys.chip, keys.device) });
    }
  }
}
