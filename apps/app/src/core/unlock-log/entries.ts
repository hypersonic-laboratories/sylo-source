// The Unlock Log's entries as this device reads them (backend API spec, rules 65 to 78): each one opened and its body decoded by the core,
// then said as what it is, who made it and for what, and shown as suspect where rule 78 says so. This module reads what the core gave; it
// opens, hashes and verifies nothing itself.
import type { LogHead, ServedEntry, TapeMap, TapeValue } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ServedLogEntry } from "./backend.ts";
import type { CarriedPin, LogReader } from "./core-reader.ts";

/** Which device: this one, another the account's last head lists (with the platform it registered), or one whose key that head no longer lists. */
export type DeviceRef =
  | { readonly kind: "this"; readonly id: string }
  | { readonly kind: "listed"; readonly id: string; readonly platform?: string }
  | { readonly kind: "unlisted" };

/** A routine, with what your Sylo calls it while it still lists it. */
export interface RoutineRef {
  readonly id: string;
  readonly title?: string;
}

/** A scope epoch an intent or a release names. */
export interface ScopeEpoch {
  readonly scope: string;
  readonly epoch: number;
}

/** An intent a device signed and logged (rule 76's `intent` entry), as its body says. */
export interface LoggedIntent {
  readonly id: string;
  /** `session`, `sub`, `routine`, `renewal` or `task`. */
  readonly kind: string;
  readonly device: DeviceRef;
  readonly scopes: readonly ScopeEpoch[];
  readonly nbf: number;
  readonly exp: number;
  /** The routine a routine intent names, or the one a renewal's root names when that root is in the log too. */
  readonly routine?: RoutineRef;
}

/** A record version or a blob a `read` or `write` entry names (rule 77). */
export type LogItem =
  | { readonly scope: string; readonly kind: string; readonly id: string; readonly version: number }
  | { readonly scope: string; readonly blob: string };

/** A receipt a `release` entry holds (crypto objects spec, rule 85). */
export interface ShownReceipt {
  readonly id: string;
  readonly seq: number;
  /** The id of the intent it released under: a routine intent or a renewal. */
  readonly intent: string;
  readonly scopes: readonly ScopeEpoch[];
  /** The occurrence it served. */
  readonly due: number;
  /** When the key-release Worker released, by its clock. */
  readonly at: number;
}

/**
 * How a release's receipt stands against the key-release Worker's chain (key release spec, rule 37): in the chain from its first receipt, in
 * it but after a receipt the log lacks (its link can't be checked), from before the chain restarted, logged twice, a code of the crypto
 * objects spec's rule 87, unchecked while your Sylo hasn't said where the chain stands, or uncheckable in a build that carries no key set.
 */
export type ReleaseCheck = "verified" | "unlinked" | "before-restart" | "repeated" | "unchecked" | "uncheckable" | { readonly code: string };

/**
 * Why an entry is shown as suspect rather than as what it says (rule 78): its writer isn't its event's, an `intent` entry not authenticated,
 * an envelope that doesn't open with a `core` secret, a carried pin whose signature doesn't verify, a body id seen before, a read or write
 * under an intent no `intent` entry logged, an intent or receipt that doesn't decode, an event this version doesn't know.
 */
export type Suspect = "writer" | "unauthenticated" | "unopened" | "pin-unsigned" | "repeated" | "unlogged-intent" | "undecodable" | "unknown-event";

interface EntryBase {
  readonly seq: number;
  /** When the backend appended it. */
  readonly at: number;
  /** Who sent it, as the backend labelled it: `app`, `service` or `backend`. */
  readonly writer: string;
  readonly suspect: readonly Suspect[];
}

export type UnlockLogEntry = EntryBase &
  (
    | { readonly kind: "intent"; readonly intent?: LoggedIntent }
    | { readonly kind: "read" | "write"; readonly intent: string; readonly under?: LoggedIntent; readonly items: readonly LogItem[] }
    | { readonly kind: "release"; readonly receipt?: ShownReceipt; readonly under?: LoggedIntent; readonly check: ReleaseCheck }
    | { readonly kind: "other"; readonly event: string }
    | { readonly kind: "unopened"; readonly code: string }
  );

/** An intent decoded from an `intent` entry, before it is matched with devices and routines. */
interface DecodedIntent {
  readonly id: string;
  readonly kind: string;
  readonly device?: string;
  readonly scopes: readonly ScopeEpoch[];
  readonly nbf: number;
  readonly exp: number;
  readonly routine?: string;
  readonly parent?: string;
}

/** A receipt decoded from a `release` entry, with its bytes for checking the chain. */
export interface DecodedReceipt extends ShownReceipt {
  readonly bytes: Uint8Array;
  readonly prev?: Uint8Array;
}

/** One verified entry, opened: what the core said of it, kept in memory while the log is read. */
export interface OpenedEntry {
  readonly seq: number;
  readonly at: number;
  readonly writer: string;
  readonly body?: {
    readonly id: string;
    readonly event: string;
    readonly authenticated: boolean;
    /** Whether a pin it carries counts; absent when it carries none. */
    readonly pinSigned?: boolean;
    readonly intent?: DecodedIntent | "undecodable";
    readonly receipt?: DecodedReceipt | "undecodable";
    readonly read?: { readonly intent: string; readonly items: readonly LogItem[] };
  };
  /** Why the envelope didn't open, when it didn't. */
  readonly code?: string;
}

/** Opens one served entry with the core, and what `verify_log` takes of it: its pin, when one counts, and the key that signed it. */
export function openEntry(reader: LogReader, served: ServedLogEntry): { readonly opened: OpenedEntry; readonly checked: ServedEntry } {
  const base = { seq: served.seq, at: served.at, writer: served.writer };
  const checked: ServedEntry = { ...base, prev: served.prev, envelope: served.envelope };
  const opened = reader.open(served.envelope);
  if (!opened.ok) {
    return { opened: { ...base, code: opened.code }, checked };
  }
  const { body, authenticated } = opened;
  const pin = carriedPin(body.pin);
  const signature = pin === undefined ? undefined : reader.pinSigned(pin);
  const event = typeof body.event === "string" ? body.event : "";
  const id = body.id instanceof Uint8Array ? encodeBase64url(body.id) : "";
  const decoded = {
    id,
    event,
    authenticated,
    ...(signature === undefined ? {} : { pinSigned: signature.signed }),
    ...eventMembers(reader, event, body),
  };
  return {
    opened: { ...base, body: decoded },
    checked:
      pin === undefined || signature === undefined
        ? checked
        : { ...checked, pin: { seq: pin.seq, hash: pin.hash }, pinSigned: signature.signed, pinSigner: { by: pin.by, current: signature.current } },
  };
}

function eventMembers(reader: LogReader, event: string, body: TapeMap): Partial<NonNullable<OpenedEntry["body"]>> {
  if (event === "intent" && body.intent instanceof Uint8Array) {
    return { intent: decodeIntent(reader, body.intent) };
  }
  if (event === "release" && body.receipt instanceof Uint8Array) {
    return { receipt: decodeReceipt(reader, body.receipt) };
  }
  if ((event === "read" || event === "write") && body.intent instanceof Uint8Array && Array.isArray(body.items)) {
    return { read: { intent: encodeBase64url(body.intent), items: body.items.flatMap(item) } };
  }
  return {};
}

function decodeIntent(reader: LogReader, bytes: Uint8Array): DecodedIntent | "undecodable" {
  const decoded = reader.decode("intent", bytes);
  if (!decoded.ok) {
    return "undecodable";
  }
  const { object } = decoded;
  const device = object.by instanceof Uint8Array ? reader.deviceOfKey(object.by) : undefined;
  return {
    id: encodeBase64url(decoded.id),
    kind: text(object.kind),
    ...(device === undefined ? {} : { device: encodeBase64url(device) }),
    scopes: scopeEpochs(object.scopes),
    nbf: int(object.nbf),
    exp: int(object.exp),
    ...(typeof object.routine === "string" ? { routine: object.routine } : {}),
    ...(object.kind === "renewal" && object.parent instanceof Uint8Array ? { parent: encodeBase64url(object.parent) } : {}),
  };
}

function decodeReceipt(reader: LogReader, bytes: Uint8Array): DecodedReceipt | "undecodable" {
  const decoded = reader.decode("receipt", bytes);
  if (!decoded.ok || !(decoded.object.intent instanceof Uint8Array)) {
    return "undecodable";
  }
  const { object } = decoded;
  return {
    id: encodeBase64url(decoded.id),
    seq: int(object.seq),
    intent: encodeBase64url(object.intent as Uint8Array),
    scopes: scopeEpochs(object.scopes),
    due: int(object.due),
    at: int(object.at),
    bytes,
    ...(object.prev instanceof Uint8Array ? { prev: object.prev } : {}),
  };
}

/** What naming an entry's who and what needs beyond the entries: this device, the devices' platforms, and the titles of listed routines. */
export interface DescribeContext {
  readonly thisDevice: string;
  readonly platforms: ReadonlyMap<string, string>;
  readonly titles: ReadonlyMap<string, string>;
  readonly releases: ReadonlyMap<number, ReleaseCheck>;
}

/** Says every entry as what it is, newest first, each matched with the intents the log holds, wherever in the log they are. */
export function describe(entries: readonly OpenedEntry[], context: DescribeContext): UnlockLogEntry[] {
  const intents = new Map<string, DecodedIntent>();
  for (const entry of entries) {
    const intent = entry.body?.intent;
    if (intent !== undefined && intent !== "undecodable" && !intents.has(intent.id)) {
      intents.set(intent.id, intent);
    }
  }
  const said: Saying = {
    context,
    intents,
    logged: (id) => {
      const intent = intents.get(id);
      return intent === undefined ? undefined : shownIntent(intent, intents, context);
    },
  };
  const seenIds = new Set<string>();
  const described = entries.map((entry): UnlockLogEntry => {
    const base = { seq: entry.seq, at: entry.at, writer: entry.writer };
    const { body } = entry;
    if (body === undefined) {
      return { ...base, suspect: ["unopened"], kind: "unopened", code: entry.code ?? "malformed" };
    }
    const suspect = new Set<Suspect>();
    if (body.pinSigned === false) {
      suspect.add("pin-unsigned");
    }
    if (seenIds.has(body.id)) {
      suspect.add("repeated");
    }
    seenIds.add(body.id);
    const expected = WRITERS[body.event];
    if (expected === undefined) {
      suspect.add("unknown-event");
      return { ...base, suspect: [...suspect], kind: "other", event: body.event };
    }
    if (entry.writer !== expected) {
      suspect.add("writer");
    }
    const event = sayEvent(body, entry.seq, said, suspect);
    return { ...base, ...event, suspect: [...suspect] };
  });
  return described.reverse();
}

/** What saying an entry needs: the context, every intent the log holds, and one of them shown. */
interface Saying {
  readonly context: DescribeContext;
  readonly intents: ReadonlyMap<string, DecodedIntent>;
  readonly logged: (id: string) => LoggedIntent | undefined;
}

type EventPart = DistributiveOmit<UnlockLogEntry, keyof EntryBase>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An entry's event as what it says, adding to `suspect` what rule 78 finds in it. */
function sayEvent(body: NonNullable<OpenedEntry["body"]>, seq: number, said: Saying, suspect: Set<Suspect>): EventPart {
  if (body.event === "intent") {
    if (!body.authenticated) {
      suspect.add("unauthenticated");
    }
    if (body.intent === "undecodable" || body.intent === undefined) {
      suspect.add("undecodable");
      return { kind: "intent" };
    }
    return { kind: "intent", intent: shownIntent(body.intent, said.intents, said.context) };
  }
  if (body.event === "release") {
    return sayRelease(body.receipt, seq, said, suspect);
  }
  const read = body.read ?? { intent: "", items: [] };
  const under = said.logged(read.intent);
  if (under === undefined) {
    suspect.add("unlogged-intent");
  }
  return { kind: body.event === "read" ? "read" : "write", intent: read.intent, ...(under === undefined ? {} : { under }), items: read.items };
}

function sayRelease(receipt: DecodedReceipt | "undecodable" | undefined, seq: number, said: Saying, suspect: Set<Suspect>): EventPart {
  if (receipt === "undecodable" || receipt === undefined) {
    suspect.add("undecodable");
    return { kind: "release", check: "unchecked" };
  }
  const under = said.logged(receipt.intent);
  const shown = { id: receipt.id, seq: receipt.seq, intent: receipt.intent, scopes: receipt.scopes, due: receipt.due, at: receipt.at };
  return { kind: "release", receipt: shown, ...(under === undefined ? {} : { under }), check: said.context.releases.get(seq) ?? "unchecked" };
}

/** The writer rule 76 gives each event this version knows. */
const WRITERS: Readonly<Record<string, string>> = { intent: "app", read: "backend", write: "backend", release: "service" };

function shownIntent(intent: DecodedIntent, intents: ReadonlyMap<string, DecodedIntent>, context: DescribeContext): LoggedIntent {
  const routineId = intent.routine ?? (intent.parent === undefined ? undefined : intents.get(intent.parent)?.routine);
  const title = routineId === undefined ? undefined : context.titles.get(routineId);
  const routine = routineId === undefined ? undefined : { id: routineId, ...(title === undefined ? {} : { title }) };
  return {
    id: intent.id,
    kind: intent.kind,
    device: deviceRef(intent.device, context),
    scopes: intent.scopes,
    nbf: intent.nbf,
    exp: intent.exp,
    ...(routine === undefined ? {} : { routine }),
  };
}

/** Which device `id` (base64url) is, as an entry names it: this one, another with the platform it registered, or none the account lists. */
export function deviceRef(id: string | undefined, context: Pick<DescribeContext, "thisDevice" | "platforms">): DeviceRef {
  if (id === undefined) {
    return { kind: "unlisted" };
  }
  if (id === context.thisDevice) {
    return { kind: "this", id };
  }
  const platform = context.platforms.get(id);
  return { kind: "listed", id, ...(platform === undefined ? {} : { platform }) };
}

function carriedPin(value: TapeValue | undefined): CarriedPin | undefined {
  if (!isMap(value)) {
    return undefined;
  }
  const { seq, hash, by, sig } = value;
  return typeof seq === "number" && hash instanceof Uint8Array && by instanceof Uint8Array && sig instanceof Uint8Array ? { seq, hash, by, sig } : undefined;
}

function item(value: TapeValue): LogItem[] {
  if (!isMap(value) || typeof value.scope !== "string") {
    return [];
  }
  if (typeof value.blob === "string") {
    return [{ scope: value.scope, blob: value.blob }];
  }
  return typeof value.kind === "string" && typeof value.id === "string" && typeof value.version === "number"
    ? [{ scope: value.scope, kind: value.kind, id: value.id, version: value.version }]
    : [];
}

function scopeEpochs(value: TapeValue | undefined): ScopeEpoch[] {
  return Array.isArray(value)
    ? value.flatMap((each: TapeValue) =>
        isMap(each) && typeof each.scope === "string" && typeof each.epoch === "number" ? [{ scope: each.scope, epoch: each.epoch }] : [],
      )
    : [];
}

function isMap(value: TapeValue | undefined): value is TapeMap {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function text(value: TapeValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function int(value: TapeValue | undefined): number {
  return typeof value === "number" ? value : 0;
}

/** The hashes of a verified page's entries: each entry's is the next one's `prev`, and the last one's is the new pin's. */
export function pageHashes(entries: readonly ServedLogEntry[], pin: LogHead | null): Map<number, Uint8Array> {
  const hashes = new Map<number, Uint8Array>();
  entries.forEach((entry, index) => {
    const hash = entries[index + 1]?.prev ?? (pin?.seq === entry.seq ? pin.hash : undefined);
    if (hash !== undefined && hash !== null) {
      hashes.set(entry.seq, hash);
    }
  });
  return hashes;
}
