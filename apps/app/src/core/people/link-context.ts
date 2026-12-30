// What every step of linking two people works with (the people spec, rules 16 to 19, 28, 29 and 50 to 60): this device's part, which is
// the crypto core's (core/device/app-device.ts, `linksDevice`); the backend's routes; the person's own records; the person's Sylo's lists;
// where this device is; and its clock. The steps (./invites.ts, ./redeem.ts, ./complete.ts, ./cards.ts, ./removal.ts, ./stop-sharing.ts) take it, so the tests
// give each part a stand-in.
import type { ContactCard, ContactPhoto } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { DeviceStore } from "../platform/device-store.ts";
import type { PeopleAnswer } from "./backend.ts";
import type { ContactNotes } from "./contact-talk.ts";
import type { FurthestPins } from "./furthest-pins.ts";
import type { JoinedLinks } from "./joined-links.ts";
import type { RecordRoutes } from "./link-records.ts";
import type { LinkRoutes, ServedPerson } from "./links-backend.ts";
import type { Outbox } from "./outbox.ts";
import type { Published } from "./own-line.ts";
import type { PhotoPlace } from "./photo-boxes.ts";
import type { PinsDevice } from "./pin-keeper.ts";

/** A step of the core that ended in its result, or its refusal's code. */
export type Done<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** An invite's three parts as the core takes them: its secret, its inviter's account id and its id. */
export interface InviteParts {
  readonly secret: Uint8Array;
  readonly inviter: Uint8Array;
  readonly invite: Uint8Array;
}

/**
 * This device's part in linking: a full device's pins (./pin-keeper.ts) and the core's invite, card and safety-code operations. The card
 * operations are a phone's native core's alone (crypto objects spec; the WebAssembly module has none), and a phone alone makes, joins or
 * completes a link (rule 51); a desktop app holds this too, for what it removes and blocks.
 */
export interface LinksDevice extends PinsDevice {
  /** `invite_keys` (rule 25): the lookup key a redeemer sends and the lookup an inviter posts. */
  inviteKeys(parts: InviteParts): Done<{ readonly lookupKey: Uint8Array; readonly lookup: Uint8Array }>;
  /** `contact_key` (rule 54). */
  contactKey(parts: InviteParts): Done<{ readonly key: Uint8Array }>;
  /** `accept_proof` (rule 28): the join proof a redeemer gives, bound to its own account and first id. */
  acceptProof(parts: InviteParts & { readonly redeemer: Uint8Array; readonly first: Uint8Array }): Done<{ readonly proof: Uint8Array }>;
  /** `check_accept_proof` (rule 29). */
  checkAcceptProof(parts: InviteParts & { readonly redeemer: Uint8Array; readonly first: Uint8Array; readonly proof: Uint8Array }): Done<object>;
  /** `seal_contact_card` (rule 56). */
  sealCard(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly card: ContactCard }): Done<{ readonly box: Uint8Array }>;
  /** `open_contact_card` (rule 56). */
  openCard(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Done<{ readonly card: ContactCard }>;
  /** Whether this device's core has the photo operations (rules 61 and 62): a phone's native core of a build that knows them. */
  takesPhotos(): boolean;
  /** `clean_photo` (rule 61). */
  cleanPhoto(input: { readonly picture: Uint8Array }): Done<{ readonly jpeg: Uint8Array }>;
  /** `seal_contact_photo` (rule 62). */
  sealPhoto(input: { readonly key: Uint8Array; readonly invite: Uint8Array; readonly photo: ContactPhoto }): Done<{ readonly box: Uint8Array }>;
  /** `open_contact_photo` (rule 62). */
  openPhoto(input: {
    readonly key: Uint8Array;
    readonly box: Uint8Array;
    readonly from: Uint8Array;
    readonly to: Uint8Array;
    readonly invite: Uint8Array;
    readonly rev: number;
  }): Done<{ readonly photo: ContactPhoto }>;
  /**
   * `verify_person` at first sight with `firstId` (rule 32; crypto objects rule 350): a served line whose statement 0 isn't `firstId` is
   * `contact_mismatch`. Gives the identity the walk ended at. Signs nothing.
   */
  checkPerson(input: {
    readonly contact: Uint8Array;
    readonly line: readonly Uint8Array[];
    readonly card: Uint8Array | undefined;
    readonly firstId: Uint8Array;
  }): Done<{ readonly identity: Uint8Array }>;
  /** `safety_code` (rule 33). */
  safetyCode(input: { readonly account: Uint8Array; readonly identity: Uint8Array }): Done<{ readonly text: string }>;
  /** The account's current identity public key, as this device's verified chain has it. */
  ownIdentity(): Uint8Array | undefined;
}

/** A device that opens the person's `core` records and knows its account: every device on the account, a browser's too. */
export interface RecordsReader {
  account(): Uint8Array;
  openRecord(scope: string, ctx: Readonly<Record<string, string | number>>, envelope: Uint8Array): Uint8Array | undefined;
}

/** The pins the person's Sylo holds of their contacts, by account (b64u), as its list was just read. */
export type HeldPins = ReadonlyMap<string, Uint8Array>;

/** Where this device is: a phone links; a desktop app removes and blocks; a web device changes nothing (rule 51). */
export type PeoplePlace = "phone" | "desktop" | "web";

export interface LinksContext {
  /** This device while it is the session's account's full device; undefined on a web device or before it is on the account. */
  device(): Promise<LinksDevice | undefined>;
  /** What reads the person's records on any device of theirs, a web device's included (it holds `core`); undefined before it is on the account. */
  reader(): Promise<RecordsReader | undefined>;
  readonly place: PeoplePlace;
  readonly routes: LinkRoutes;
  /** The person's blocks (`list_blocks`, `put_block`): a block from here tells the Sylo too (./told-blocks.ts). */
  readonly blocks: {
    listBlocks(): Promise<PeopleAnswer<readonly { readonly account: string }[]>>;
    block(account: string): Promise<PeopleAnswer<unknown>>;
  };
  /** The `core` records, the computer's on a home account. */
  readonly records: RecordRoutes;
  /** A contact's record as the backend serves it to this account (`get_person`), unchecked; `code` on a refusal. */
  person(account: Uint8Array): Promise<({ readonly ok: true } & ServedPerson) | { readonly ok: false; readonly code: string }>;
  /**
   * Nudges the account's own object once the backend took a block or a removal (the chats spec, rule 25): it names nobody and has the backend asked again. Left out
   * where there are no chats; nothing waits for it.
   */
  readonly fresh?: () => void;
  /** What the person's Sylo and records still owe after a removal, kept until they can be reached (./outbox.ts). */
  readonly outbox: Outbox;
  /** The pins the person's Sylo holds; undefined while its list can't be read. No link's pin is signed without them (./furthest-pins.ts). */
  heldPins(): Promise<HeldPins | undefined>;
  /** What this device keeps for itself: where the card reads got to, the redemption reads' time, a stop under way. */
  readonly store: DeviceStore;
  /** The furthest pin this device met of each contact, the same one the pin keeper goes by (./furthest-pins.ts). */
  readonly furthest: Pick<FurthestPins, "toLink" | "signed">;
  /** The links this phone joined while the Sylo's list couldn't be read, kept in its own storage alone (./joined-links.ts): no other device finishes them. */
  readonly joined: Pick<JoinedLinks, "of" | "keep" | "drop">;
  /** Where this device keeps its contacts' photo boxes (./photo-boxes.ts); undefined where the build shows no photos. */
  readonly photos?: PhotoPlace;
  /** What is noted of a contact for their chats (./contact-talk.ts); left out where the build keeps no talk keys up. */
  readonly notes?: ContactNotes;
  /** This build's link host; undefined where the build makes no invite link. */
  readonly linkHost: string | undefined;
  /** The id of this account's own line statement 0, as this device remembers it (./own-line.ts); undefined with no line yet. */
  firstId(account: Uint8Array): Promise<Uint8Array | undefined>;
  /** Runs the look that publishes this account's first line statement and card now, on a phone, and says what it came to (./set-up.ts). */
  setUp?(): Promise<Published | undefined>;
  now(): number;
  random(bytes: number): Uint8Array;
}

/** A step's refusal, as the screens read it. */
export interface Refusal {
  readonly ok: false;
  readonly code: string;
}

/** This device for a step a phone alone takes (rule 51): `use_phone` elsewhere, `no_device` before it is on the account. */
export async function phoneDevice(ctx: LinksContext): Promise<LinksDevice | Refusal> {
  if (ctx.place !== "phone") {
    return { ok: false, code: "use_phone" };
  }
  return (await ctx.device()) ?? { ok: false, code: "no_device" };
}

/** This device for a step a phone or the desktop app takes (rule 51): `read_only` on a web device. */
export async function fullDevice(ctx: LinksContext): Promise<LinksDevice | Refusal> {
  if (ctx.place === "web") {
    return { ok: false, code: "read_only" };
  }
  return (await ctx.device()) ?? { ok: false, code: "no_device" };
}

/** Whether a device step gave a refusal rather than the device. */
export function refused(value: LinksDevice | Refusal): value is Refusal {
  return "ok" in value && value.ok === false;
}

/**
 * The core's refusals of a check that say the other side isn't who the link names (the people spec, rules 29, 32 and 56): a served line
 * that doesn't begin at the first id or doesn't hold together, or a card box that doesn't open. Only these answer "Not them" or end a
 * link. Every other refusal (a line not served that far yet, a contact that rotated and whose card isn't there yet, `moved`,
 * `old_identity`, `rotated_epoch`, `stale_card`, `no_card`, an answer that didn't come) is a wait: asked again later.
 */
const DEFINITIVE: ReadonlySet<string> = new Set([
  "contact_mismatch",
  "line_mismatch",
  "line_broken",
  "bad_signature",
  "unknown_key",
  "invalid_object",
  "wrong_account",
  "invalid_key",
  "bad_join_proof",
  "bad_contact_card",
  "malformed_card",
  "malformed_invite",
]);

/** Whether a check's refusal says the other side isn't who the link names, rather than "not yet". */
export function isCheckRefusal(code: string): boolean {
  return DEFINITIVE.has(code);
}

/** Where this device marks a stop of all sharing as under way (./stop-sharing.ts). */
export function stopKey(account: Uint8Array): string {
  return `sylo.people.stopping.${encodeBase64url(account)}`;
}

/** Whether a stop of all sharing is under way on this device: started and not finished. Nothing is linked here meanwhile. */
export async function isStopping(ctx: LinksContext, account: Uint8Array): Promise<boolean> {
  return (await ctx.store.get(stopKey(account)).catch(() => undefined)) !== undefined;
}
