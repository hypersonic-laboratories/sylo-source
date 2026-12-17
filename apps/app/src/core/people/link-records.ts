// The person's own records of linking (the people spec, rule 59): sealed `core` records, so each of their full devices has them and they
// move to the person's computer and back with every scope but `vault`. On a home account `devicesRoutes` sends them to the computer
// (core/home/records.ts); elsewhere they are the backend's. The kinds:
// - `contact`: one per contact, its id 16 random bytes (never the account id), its body the account, the invite and contact key of the
//   link, when it was made and from which side, the person's own label, the newest card opened under that key and its `rev`, the `rev` of
//   the person's own card the contact holds, the Mepedia page linked to it and which one-time questions were asked;
// - `my-card`: the person's own card and the `rev` it last put, its id `self`;
// - `invite`: an invite the person made, its id the invite id, its body the secret, when it was made and runs out, and once handled, how;
// - `blocked-name`: its id 16 random bytes, its body the account, and the name and creature last seen.
// A body is JSON text, sealed by the crypto core at the record's own address and version. A record that doesn't open, or whose body isn't
// one of its kind's, is left out as if it weren't there. **Your Sylo reads none of these** (rule 59): nothing here reaches a prompt.
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { Answered, DevicesRoutes, RecordChange } from "../devices/backend.ts";
import type { RecordContext } from "../devices/device.ts";
import type { PIN_KIND, PinsDevice } from "./pin-keeper.ts";

export const LINK_SCOPE = "core";
export const CONTACT_KIND = "contact";
export const MY_CARD_KIND = "my-card";
export const INVITE_KIND = "invite";
export const BLOCKED_NAME_KIND = "blocked-name";
/** The one `my-card` record's id. */
export const MY_CARD_ID = "self";

export type LinkKind = typeof CONTACT_KIND | typeof MY_CARD_KIND | typeof INVITE_KIND | typeof BLOCKED_NAME_KIND;

/** The person's own label for a contact (rule 59): a new contact starts as `friends`. Only the person sees it. */
export const LABELS = ["friends", "family", "trusted"] as const;
export type Label = (typeof LABELS)[number];

/** The one-time questions the app asks about a contact: the link was seen ("OK" beside Not them), "Is Sam family?", the Mepedia offer. */
export const QUESTIONS = ["accepted", "family", "page"] as const;
export type Question = (typeof QUESTIONS)[number];

/** What a card shows (the people spec, rule 55), without its addressing. */
export interface CardFace {
  readonly name: string;
  readonly creature: string;
  readonly birthday?: string;
}

/** A `contact` record's body. */
export interface ContactBody {
  /** The contact's account id, b64u. */
  readonly account: string;
  /** The invite of the link, b64u of 16 bytes, and its contact key, b64u of 32 (rule 54). */
  readonly invite: string;
  readonly key: string;
  /** When the link was made: the redemption's `used`. */
  readonly made: number;
  /** Which side this person was: the inviter may answer "Not them" for 30 days. */
  readonly side: "inviter" | "redeemer";
  readonly label: Label;
  /** The newest card opened under `key`, and its `rev` (0 for the invite card); none before one came. */
  readonly card?: CardFace;
  readonly rev: number;
  /** The `rev` of the person's own card whose words the contact holds: below `my-card`'s `rev`, a newer card is put to it. */
  readonly shown: number;
  /** The Mepedia page linked to the contact (data only), its id. */
  readonly page?: string;
  readonly asked: Readonly<Record<Question, boolean>>;
}

/** The `my-card` record's body: the person's card and the `rev` it last put (rule 55). */
export interface MyCardBody extends CardFace {
  readonly rev: number;
  readonly at: number;
}

/** An `invite` record's body (rule 17): the secret, b64u of 32 bytes, until the invite is handled; and how it was handled. */
export interface InviteBody {
  readonly secret?: string;
  readonly made: number;
  readonly expires: number;
  /** Once its redemption is linked, or removed (blocked, failed its checks, stopped), the device that did it leaves the rest alone. */
  readonly done?: "linked" | "removed";
}

/** A `blocked-name` record's body. */
export interface BlockedNameBody {
  readonly account: string;
  readonly name: string;
  readonly creature: string;
}

/** A record read and opened: its id, version and body. */
export interface Kept<T> {
  readonly id: string;
  readonly version: number;
  readonly body: T;
}

export type RecordsDevice = Pick<PinsDevice, "sealRecord" | "openRecord" | "requestProof">;
export type RecordRoutes = Pick<DevicesRoutes, "records" | "changeset">;

/**
 * A change to one of these records: a put after `version` (0 for a new record), or a delete of the record at `version`. A body is sealed as
 * its JSON text, but a pin's (`contact-pin`, rule 35.2), which is the pin's own bytes.
 */
export type LinkChange =
  | { readonly op: "put"; readonly kind: LinkKind; readonly id: string; readonly version: number; readonly body: unknown }
  | { readonly op: "put"; readonly kind: typeof PIN_KIND; readonly id: string; readonly version: number; readonly body: Uint8Array }
  | { readonly op: "delete"; readonly kind: string; readonly id: string; readonly version: number };

/** The largest body read: a contact's card and keys take well under this. */
const BODY_LIMIT = 8192;

function context(kind: string, id: string, version: number): RecordContext {
  return { use: "record", scope: LINK_SCOPE, kind, id, version };
}

/** Every record of `kind` that opens and parses, each at its own address and version. */
export async function readKind<T>(
  device: Pick<RecordsDevice, "openRecord">,
  routes: RecordRoutes,
  kind: LinkKind,
  parse: (value: unknown) => T | undefined,
): Promise<Answered<readonly Kept<T>[]>> {
  const listed = await routes.records(kind);
  if (!listed.ok) {
    return listed;
  }
  const kept: Kept<T>[] = [];
  for (const record of listed.value) {
    const opened = device.openRecord(LINK_SCOPE, context(kind, record.id, record.version), record.envelope);
    if (opened === undefined || opened.length > BODY_LIMIT) {
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(opened));
    } catch {
      continue;
    }
    const body = parse(value);
    if (body !== undefined) {
      kept.push({ id: record.id, version: record.version, body });
    }
  }
  return { ok: true, value: kept };
}

/** Applies `changes` in one changeset this device proves, each sealed to `core`'s current epoch. `version_conflict` when another device moved one first. */
export async function changeRecords(device: RecordsDevice, routes: RecordRoutes, changes: readonly LinkChange[]): Promise<Answered<null>> {
  if (changes.length === 0) {
    return { ok: true, value: null };
  }
  const sent: RecordChange[] = [];
  for (const change of changes) {
    const version = change.version + 1;
    if (change.op === "delete") {
      sent.push({ op: "delete" as const, scope: LINK_SCOPE, kind: change.kind, id: change.id, version });
      continue;
    }
    const plaintext = change.body instanceof Uint8Array ? change.body : new TextEncoder().encode(JSON.stringify(change.body));
    const envelope = device.sealRecord(LINK_SCOPE, context(change.kind, change.id, version), plaintext);
    if (envelope === undefined) {
      return { ok: false, code: "seal" };
    }
    sent.push({ op: "put" as const, scope: LINK_SCOPE, kind: change.kind, id: change.id, version, envelope });
  }
  const applied = await routes.changeset(sent, (request) => device.requestProof(request));
  return applied.ok ? { ok: true, value: null } : { ok: false, code: applied.code };
}

// The bodies' shapes. Each parser takes what a record says and gives it typed, or undefined: a record of a later build's shape that this
// one doesn't read is left out, never half read.

function member(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

function sizedText(value: unknown, bytes: number): string | undefined {
  return typeof value === "string" && decodeBase64url(value)?.length === bytes ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function face(value: unknown): CardFace | undefined {
  const name = member(value, "name");
  const creature = member(value, "creature");
  const birthday = member(value, "birthday");
  if (typeof name !== "string" || typeof creature !== "string" || (birthday !== undefined && typeof birthday !== "string")) {
    return undefined;
  }
  return { name, creature, ...(birthday === undefined ? {} : { birthday }) };
}

export function parseContact(value: unknown): ContactBody | undefined {
  const account = sizedText(member(value, "account"), 32);
  const invite = sizedText(member(value, "invite"), 16);
  const key = sizedText(member(value, "key"), 32);
  const made = count(member(value, "made"));
  const side = member(value, "side");
  const label = member(value, "label");
  const rev = count(member(value, "rev"));
  const shown = count(member(value, "shown"));
  const page = member(value, "page");
  const rawCard = member(value, "card");
  const card = rawCard === undefined ? undefined : face(rawCard);
  const asked = member(value, "asked");
  if (
    account === undefined ||
    invite === undefined ||
    key === undefined ||
    made === undefined ||
    (side !== "inviter" && side !== "redeemer") ||
    !LABELS.includes(label as Label) ||
    rev === undefined ||
    shown === undefined ||
    (page !== undefined && typeof page !== "string") ||
    (rawCard !== undefined && card === undefined)
  ) {
    return undefined;
  }
  const flags = Object.fromEntries(QUESTIONS.map((question) => [question, member(asked, question) === true])) as Record<Question, boolean>;
  return {
    account,
    invite,
    key,
    made,
    side,
    label: label as Label,
    ...(card === undefined ? {} : { card }),
    rev,
    shown,
    ...(typeof page === "string" ? { page } : {}),
    asked: flags,
  };
}

export function parseMyCard(value: unknown): MyCardBody | undefined {
  const card = face(value);
  const rev = count(member(value, "rev"));
  const at = count(member(value, "at"));
  return card === undefined || rev === undefined || rev < 1 || at === undefined ? undefined : { ...card, rev, at };
}

export function parseInvite(value: unknown): InviteBody | undefined {
  const secret = member(value, "secret");
  const made = count(member(value, "made"));
  const expires = count(member(value, "expires"));
  const done = member(value, "done");
  const kept = secret === undefined ? undefined : sizedText(secret, 32);
  if (
    made === undefined ||
    expires === undefined ||
    (secret !== undefined && kept === undefined) ||
    (done !== undefined && done !== "linked" && done !== "removed")
  ) {
    return undefined;
  }
  return { ...(kept === undefined ? {} : { secret: kept }), made, expires, ...(done === undefined ? {} : { done }) };
}

export function parseBlockedName(value: unknown): BlockedNameBody | undefined {
  const account = sizedText(member(value, "account"), 32);
  const card = face(value);
  return account === undefined || card === undefined ? undefined : { account, name: card.name, creature: card.creature };
}
