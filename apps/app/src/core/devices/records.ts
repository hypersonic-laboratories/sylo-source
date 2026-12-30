// The device list's sealed records (backend API spec, rule 138): what a device or a web login is called and where our servers saw it join,
// which say on what and where the person uses Sylo, so they are sealed like the rest of their data. A full device's is the `core` record of
// kind `device` whose id is base64url of the device's id; a web login's, of kind `login`, the grant's id. Each holds a canonical CBOR map of
// `label`, the offer's label (crypto objects spec, rule 109), and `place` when the pairing had one: the place token's `country` and, as it
// gave them, `region` and `city`. Every seal and open is the crypto core's, at the record's own address and version.
import type { TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type Answered, type DevicesRoutes, RECORD_SCOPE } from "./backend.ts";
import type { DevicesDevice, RecordContext } from "./device.ts";

export type RecordKind = "device" | "login";

/** Where our servers saw a device or a browser as it joined, as its pairing's place token said. */
export interface RecordPlace {
  readonly country: string;
  readonly region?: string;
  readonly city?: string;
}

/** What a record says: the label the device or browser gave itself, where it was seen joining, and, for the desktop app, which computer it is. */
export interface Names {
  readonly label: string;
  readonly place?: RecordPlace;
  /** The computer the desktop app runs on, the id its host says as `machine` (client protocol, rule 825): what joins its record to that computer's other entries. */
  readonly machine?: string;
  /** A web login's only (backend API spec, rule 138): the computer's name its browser said it runs on (client protocol, rule 1103). */
  readonly computer?: string;
  /** A web login's only: the person named it, so no computer's name ever replaces its label. */
  readonly own?: true;
  /**
   * A web device's only (backend API spec, rules 138 and 152): whether its passkey may be synced to the person's other computers (the join proof's BE
   * flag, crypto objects rules 249 and 259), and the scopes of the join as the approving device verified them, which are the scopes a full device
   * puts wraps for and the Devices screen says it holds.
   */
  readonly synced?: boolean;
  readonly scopes?: readonly string[];
  /**
   * A web device's only, from backend API change `talk-wraps` (rule 152; the chats spec, rule 55): whether the person gave this browser their chats with
   * people, which a full device posts talk wraps for. A record without it, as one an older build wrote, is `false`.
   */
  readonly talk?: boolean;
}

/** A record read and opened: its id, its version, and what it says. */
export interface KeptRecord {
  readonly id: string;
  readonly version: number;
  readonly names: Names;
}

/** The largest record plaintext read: a label and a place take a few hundred bytes. */
const RECORD_LIMIT = 4096;
const MAX_TEXT = 64;
/** Control characters, and the line and paragraph separators, which no label, region or city holds (crypto objects spec, rule 109). */
const UNSHOWN = /[\p{Cc}\u2028\u2029]/u;
const COUNTRY = /^[A-Z0-9]{2}$/;
/** The scopes a web device may hold, in scope order (crypto objects spec, rule 253): what a record's `scopes` may name. */
const WEB_SCOPE_NAMES: readonly string[] = ["connectors", "conversation", "core", "files", "profile", "vault"];
/** A machine id is made as a host's id is: base64url, 1 to 64 characters. */
const MACHINE = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `value` is a machine id as a host says it. */
export function isMachineId(value: unknown): value is string {
  return typeof value === "string" && MACHINE.test(value);
}

/** The record id of a device (16 bytes) or a grant (32 bytes): its base64url. */
export function recordId(id: Uint8Array): string {
  return encodeBase64url(id);
}

/** A record version's context (rule 32): what it is sealed with and opened expecting, at the address and version asked for. */
export function recordContext(kind: RecordKind, id: string, version: number): RecordContext {
  return { use: "record", scope: RECORD_SCOPE, kind, id, version };
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && [...value].length <= MAX_TEXT && !UNSHOWN.test(value);
}

/**
 * A name the person typed, as a record's label: trimmed, 1 to 64 code points, no control character and no line or paragraph separator (the same
 * rule `namesOf` reads a label by); undefined when it breaks that.
 */
export function cleanLabel(text: string): string | undefined {
  const label = text.trim();
  return isText(label) ? label : undefined;
}

function isScopeList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((each, at) => typeof each === "string" && WEB_SCOPE_NAMES.includes(each) && value.indexOf(each) === at)
  );
}

/** What a record's plaintext says, when it is a map with a label as rule 109 writes one and, if any, a place as the token gave it. */
export function namesOf(value: unknown): Names | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value) || value instanceof Uint8Array) {
    return undefined;
  }
  const label: unknown = Reflect.get(value, "label");
  const place: unknown = Reflect.get(value, "place");
  // a machine that isn't an id is read as none, never as a record that doesn't open: the name and place are still the person's
  const machine: unknown = Reflect.get(value, "machine");
  const kept = { ...(isMachineId(machine) ? { machine } : {}), ...webMembers(value), ...webDeviceMembers(value) };
  if (!isText(label)) {
    return undefined;
  }
  if (place === undefined) {
    return { label, ...kept };
  }
  if (typeof place !== "object" || place === null) {
    return undefined;
  }
  const country: unknown = Reflect.get(place, "country");
  const region: unknown = Reflect.get(place, "region");
  const city: unknown = Reflect.get(place, "city");
  if (typeof country !== "string" || !COUNTRY.test(country) || (region !== undefined && !isText(region)) || (city !== undefined && !isText(city))) {
    return undefined;
  }
  return { label, place: { country, ...(region === undefined ? {} : { region }), ...(city === undefined ? {} : { city }) }, ...kept };
}

/** A web device's own members (backend API spec, rule 152): whether its passkey may sync, the scopes of its join, and whether it was given chats. */
function webDeviceMembers(value: object): Pick<Names, "synced" | "scopes" | "talk"> {
  const synced: unknown = Reflect.get(value, "synced");
  const scopes: unknown = Reflect.get(value, "scopes");
  const talk: unknown = Reflect.get(value, "talk");
  return {
    ...(typeof synced === "boolean" ? { synced } : {}),
    ...(isScopeList(scopes) ? { scopes } : {}),
    ...(typeof talk === "boolean" ? { talk } : {}),
  };
}

/** `names` as the record's canonical CBOR map, through the crypto core; a region or city that doesn't fit is left out, as the edge leaves it. */
/** A web login's own members: the computer its browser named, and whether the person named it themselves. */
function webMembers(value: object): Pick<Names, "computer" | "own"> {
  const computer: unknown = Reflect.get(value, "computer");
  return { ...(isText(computer) ? { computer } : {}), ...(Reflect.get(value, "own") === true ? { own: true as const } : {}) };
}

function plaintextOf(device: DevicesDevice, names: Names): Uint8Array | undefined {
  const place = names.place;
  const value: TapeMap = {
    label: names.label,
    ...(isMachineId(names.machine) ? { machine: names.machine } : {}),
    ...(isText(names.computer) ? { computer: names.computer } : {}),
    ...(names.own === true ? { own: true } : {}),
    ...(typeof names.synced === "boolean" ? { synced: names.synced } : {}),
    ...(isScopeList(names.scopes) ? { scopes: [...names.scopes] } : {}),
    ...(typeof names.talk === "boolean" ? { talk: names.talk } : {}),
    ...(place === undefined
      ? {}
      : {
          place: {
            country: place.country,
            ...(isText(place.region) ? { region: place.region } : {}),
            ...(isText(place.city) ? { city: place.city } : {}),
          },
        }),
  };
  return namesOf(value) === undefined ? undefined : device.encodeValue(value);
}

/** Every live record of `kind`, opened at its own address and version and read; one that doesn't open or read is left out. */
export async function readRecords(device: DevicesDevice, routes: DevicesRoutes, kind: RecordKind): Promise<Answered<readonly KeptRecord[]>> {
  const listed = await routes.records(kind);
  if (!listed.ok) {
    return listed;
  }
  const kept: KeptRecord[] = [];
  for (const record of listed.value) {
    const plaintext = device.openRecord(RECORD_SCOPE, recordContext(kind, record.id, record.version), record.envelope);
    const value = plaintext === undefined ? undefined : device.decodeValue(plaintext, RECORD_LIMIT);
    const names = value === undefined ? undefined : namesOf(value);
    if (names !== undefined) {
      kept.push({ id: record.id, version: record.version, names });
    }
  }
  return { ok: true, value: kept };
}

/**
 * Writes `names` as the record of `kind` and `id`, after `version` (0 for one never written): sealed authenticated to `core`'s current epoch
 * and put through a changeset this device proves. A version another writer moved first is read from the answer and written after once more:
 * with `adopt`, the record is taken as it is instead (`adopted`), and nothing is written over it; with `again`, what to write over it is asked
 * for anew from the record as it is now (undefined: nothing), so a write never puts back fewer facts than the record it replaces holds.
 */
export async function writeRecord(
  device: DevicesDevice,
  routes: Pick<DevicesRoutes, "changeset">,
  record: { readonly kind: RecordKind; readonly id: string; readonly version: number },
  names: Names,
  options: { readonly adopt?: boolean; readonly again?: (version: number) => Promise<Names | undefined> } = {},
): Promise<{ readonly ok: true; readonly version: number; readonly adopted?: true } | { readonly ok: false; readonly code: string }> {
  let writing = names;
  let after = record.version;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const put = await putRecord(device, routes, record, writing, after + 1);
    if (!("moved" in put)) {
      return put.ok ? { ok: true, version: after + 1 } : put;
    }
    if (options.adopt === true) {
      return { ok: true, version: put.moved, adopted: true };
    }
    after = put.moved;
    const rebuilt = options.again === undefined || attempt > 0 ? writing : await options.again(after);
    if (rebuilt === undefined) {
      return { ok: false, code: "version_conflict" };
    }
    writing = rebuilt;
  }
  return { ok: false, code: "version_conflict" };
}

/** One put of `names` at `version`: written, refused with a code, or `moved` on by another writer to the version the answer gives. */
async function putRecord(
  device: DevicesDevice,
  routes: Pick<DevicesRoutes, "changeset">,
  record: { readonly kind: RecordKind; readonly id: string },
  names: Names,
  version: number,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string } | { readonly moved: number }> {
  const plaintext = plaintextOf(device, names);
  if (plaintext === undefined) {
    return { ok: false, code: "invalid_object" };
  }
  const envelope = device.sealRecord(RECORD_SCOPE, recordContext(record.kind, record.id, version), plaintext);
  if (envelope === undefined) {
    return { ok: false, code: "seal" };
  }
  const applied = await routes.changeset([{ op: "put", scope: RECORD_SCOPE, kind: record.kind, id: record.id, version, envelope }], device.requestProof);
  if (applied.ok) {
    return { ok: true };
  }
  return "conflicts" in applied && applied.conflicts[0] !== undefined ? { moved: applied.conflicts[0].version } : applied;
}

/** Deletes the record of `kind` and `id` at `version`, its newest; one already gone, or moved by another writer, is left to the next look. */
export async function deleteRecord(
  device: DevicesDevice,
  routes: DevicesRoutes,
  record: { readonly kind: RecordKind; readonly id: string; readonly version: number },
): Promise<boolean> {
  const applied = await routes.changeset(
    [{ op: "delete", scope: RECORD_SCOPE, kind: record.kind, id: record.id, version: record.version + 1 }],
    device.requestProof,
  );
  return applied.ok;
}
