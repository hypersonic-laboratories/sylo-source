// A connection's record (docs/specs/connectors/v1.md, rules 8 to 12): what your Sylo seals for one of the person's connected accounts, and the
// devices read back. Your Sylo and the apps decode it with this module, so both take and refuse the same payloads.
import * as z from "zod";
import { parseStrictJson, utf8Length } from "../json.ts";

/** A connection's permission levels, lowest first: each allows what the ones before it allow (the commands spec, rule 44). */
export const permissionLevels = ["read", "draft", "act"] as const;
export type PermissionLevel = (typeof permissionLevels)[number];

/** The scope and kind of every connection record; its id is the connection's. */
export const CONNECTION_SCOPE = "connectors";
export const CONNECTION_KIND = "connection";
/** The longest payload, in UTF-8 bytes. */
export const MAX_RECORD_BYTES = 65_536;

/** Codes `decodeConnectionRecord` refuses with, in the order it checks for them (rule 10). */
export const recordErrorCodes = ["malformed", "unsupported_version", "invalid_record", "wrong_connection"] as const;
export type RecordErrorCode = (typeof recordErrorCodes)[number];

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
// Visible ASCII, as tokens are written; a scope token leaves out `"` and `\` (RFC 6749 section 3.3).
const VISIBLE = /^[\x21-\x7e]+$/;
const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]+$/;
const CONTROL = /\p{Cc}/u;

const name = z.string().max(32).regex(NAME);
const time = z.int().min(0);
const codePoints = (max: number) =>
  z
    .string()
    .min(1)
    .refine((text) => text.isWellFormed() && [...text].length <= max && !CONTROL.test(text));
const token = z.string().min(1).max(8192).regex(VISIBLE);
const scopes = z
  .array(z.string().min(1).max(512).regex(SCOPE_TOKEN))
  .min(1)
  .max(64)
  .refine((items) => new Set(items).size === items.length);
/** The most a permissions version counts to: a safe integer. */
const MAX_VERSION = Number.MAX_SAFE_INTEGER;

/**
 * A connection's permissions (rule 85), kept in its record's `ext` as `permissions`: the classes of action the person allows your Sylo there,
 * distinct and lowest first, none at all included, and the version of this set, which goes up by one at every change (rule 87).
 */
export const connectionPermissionsSchema = z.strictObject({
  allow: z
    .array(z.enum(permissionLevels))
    .max(permissionLevels.length)
    .refine((allow) => allow.every((level, at) => at === 0 || permissionLevels.indexOf(level) > permissionLevels.indexOf(allow[at - 1] ?? level))),
  version: z.int().min(1).max(MAX_VERSION),
});
export type ConnectionPermissions = z.infer<typeof connectionPermissionsSchema>;

/**
 * How wide a grant at the provider may be, by what your Sylo asked it for (from 1.32): `none` where your Sylo ended the grant, a level where the grant was
 * asked up to that level's scopes, `beyond` where it may hold more than any level lists (a connection from before the scopes were held to a table). Lowest first.
 */
export const grantReaches = ["none", ...permissionLevels, "beyond"] as const;
export type GrantReach = (typeof grantReaches)[number];

/** A connection's grant, kept in its record's `ext` as `grant`: the widest reach your Sylo got it to, which the device reads to say what a disconnect asks of the provider. */
export const connectionGrantSchema = z.strictObject({ reach: z.enum(grantReaches) });
export type ConnectionGrant = z.infer<typeof connectionGrantSchema>;

// What a later minor version adds: readers ignore the members they don't know (rule 9), and this one reads `permissions` (rule 85), refusing a
// record whose `permissions` is misshapen rather than guessing what the person allowed, and `grant` (from 1.32), which a reader that finds it misshapen ignores.
const ext = z
  .record(z.string().regex(NAME).max(32), z.json())
  .refine((members) => Object.keys(members).length >= 1 && Object.keys(members).length <= 16)
  .refine((members) => !Object.hasOwn(members, "permissions") || connectionPermissionsSchema.safeParse(members.permissions).success);

/** Where a connection's calls go through (rule 41): our own client with the tokens in the record, or Composio, which holds the grant. */
export const recordBackends = ["native", "composio"] as const;
export type RecordBackend = (typeof recordBackends)[number];

const common = {
  provider: name,
  connection: z.string().regex(ID),
  label: codePoints(320),
  subject: codePoints(255),
  level: z.enum(permissionLevels),
  connectedAt: time,
  generation: z.int().min(1),
  lapsed: z.literal(true).exactOptional(),
  ext: ext.exactOptional(),
};
const tokens = { scopes, access: token.exactOptional(), accessExpires: time.exactOptional(), refresh: token.exactOptional() };

// A lapsed connection holds no token; any other native one holds its access token and when it expires.
function tokensMatchLapse(record: { readonly lapsed?: true; readonly access?: string; readonly accessExpires?: number; readonly refresh?: string }): boolean {
  return record.lapsed === true
    ? record.access === undefined && record.accessExpires === undefined && record.refresh === undefined
    : record.access !== undefined && record.accessExpires !== undefined;
}

const recordV1Schema = z.strictObject({ v: z.literal(1), ...common, ...tokens }).refine(tokensMatchLapse);
const nativeV2Schema = z.strictObject({ v: z.literal(2), backend: z.literal("native"), ...common, ...tokens }).refine(tokensMatchLapse);
// Composio never hands out a token, so a Composio record has none to hold, lapsed or not; its account stays named so it can be deleted there.
const composioV2Schema = z.strictObject({
  v: z.literal(2),
  backend: z.literal("composio"),
  ...common,
  scopes: scopes.exactOptional(),
  composio: z.strictObject({ account: z.string().regex(ID), user: z.string().regex(ID), auth: z.string().regex(ID) }),
});

/** A record of `v` 1: always our own client's, with its tokens. */
export type ConnectionRecordV1 = z.infer<typeof recordV1Schema>;
/** A record whose calls go through our own client: `v` 1, or `v` 2 naming `native`. */
export type NativeRecord = ConnectionRecordV1 | z.infer<typeof nativeV2Schema>;
/** A record whose grant Composio holds (rule 9): its connected account, the person's Composio user and the auth config, and no token. */
export type ComposioRecord = z.infer<typeof composioV2Schema>;
export type ConnectionRecord = NativeRecord | ComposioRecord;

/** The backend a record's calls go through: `native` for every `v` 1 record. */
export function recordBackend(record: ConnectionRecord): RecordBackend {
  return record.v === 1 ? "native" : record.backend;
}

export function isComposioRecord(record: ConnectionRecord): record is ComposioRecord {
  return record.v === 2 && record.backend === "composio";
}

/** A record's permissions (rule 85), or undefined for one kept without them, whose level still says what it allows (rule 86). */
export function permissionsOf(record: Pick<ConnectionRecord, "ext">): ConnectionPermissions | undefined {
  const parsed = record.ext?.permissions === undefined ? undefined : connectionPermissionsSchema.safeParse(record.ext.permissions);
  return parsed?.success === true ? parsed.data : undefined;
}

/** `record` with its permissions set to `permissions`, every other member of its `ext` kept. */
export function withPermissions<T extends ConnectionRecord>(record: T, permissions: ConnectionPermissions): T {
  return { ...record, ext: { ...record.ext, permissions: { allow: [...permissions.allow], version: permissions.version } } };
}

/** How wide a grant of the provider is that a connection's record says your Sylo got it to (from 1.32), or undefined for a record kept without it. */
export function reachOf(record: Pick<ConnectionRecord, "ext">): GrantReach | undefined {
  const parsed = record.ext?.grant === undefined ? undefined : connectionGrantSchema.safeParse(record.ext.grant);
  return parsed?.success === true ? parsed.data.reach : undefined;
}

/** `record` with the reach of its grant set to `reach`, every other member of its `ext` kept. */
export function withReach<T extends ConnectionRecord>(record: T, reach: GrantReach): T {
  return { ...record, ext: { ...record.ext, grant: { reach } } };
}

/**
 * Whether the provider showed, the last time it was asked, a grant wider than the connection's level (from 1.34), kept in the record's `ext` as `wider` (`true`, and
 * absent otherwise, so a reader that does not know it ignores it, rule 9). On a provider's shared app that is normal: the grant is the union of what every product
 * connected through it was ever given. It changes nothing of what the connection may do (the level and the person's permissions do), and the device says so in words.
 */
export function widerOf(record: Pick<ConnectionRecord, "ext">): boolean {
  return record.ext?.wider === true;
}

/** `record` with `wider` set (from 1.34), every other member of its `ext` kept; not wider drops the member. */
export function withWider<T extends ConnectionRecord>(record: T, wider: boolean): T {
  const { wider: _, ...rest } = record.ext ?? {};
  const members = wider ? { ...rest, wider: true } : rest;
  const { ext: __, ...bare } = record;
  return (Object.keys(members).length === 0 ? bare : { ...bare, ext: members }) as T;
}

/**
 * What a generic connection (rule 135) keeps in its record's `ext` as `catalogue`: the toolkit, its version and the sign-in kind that made it, so the
 * entry can be rebuilt after the catalogue changes. A reader that finds it misshapen ignores it.
 */
export const catalogueMarkSchema = z.strictObject({
  toolkit: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  version: z.string().regex(/^[0-9]{8}_[0-9]{2}$/),
  auth: z.enum(["managed", "open", "key"]),
});
export type CatalogueMark = z.infer<typeof catalogueMarkSchema>;

export function catalogueMarkOf(record: Pick<ConnectionRecord, "ext">): CatalogueMark | undefined {
  const parsed = record.ext?.catalogue === undefined ? undefined : catalogueMarkSchema.safeParse(record.ext.catalogue);
  return parsed?.success === true ? parsed.data : undefined;
}

/** `record` with its catalogue mark set, every other member of its `ext` kept. */
export function withCatalogueMark<T extends ConnectionRecord>(record: T, mark: CatalogueMark): T {
  return { ...record, ext: { ...record.ext, catalogue: { toolkit: mark.toolkit, version: mark.version, auth: mark.auth } } };
}

/** The wider of two reaches. */
export function widerReach(a: GrantReach, b: GrantReach): GrantReach {
  return grantReaches.indexOf(a) >= grantReaches.indexOf(b) ? a : b;
}

/** Whether a grant of `reach` is wider than the grant `level` asks for: what your Sylo got a grant to is more than the level needs. */
export function reachBeyond(reach: GrantReach, level: PermissionLevel): boolean {
  return grantReaches.indexOf(reach) > grantReaches.indexOf(level);
}

/**
 * How the person's connections are named wherever they are told apart: a record's label, and when other records of the same provider carry the
 * same label (a connector's tools connections all carry its name, and one address can be connected twice) ` #1`, ` #2` after it, in the order they
 * were first connected (the record's `connectedAt`, which connecting an account again keeps; its connection id breaking a tie). Your Sylo and the apps both name them with this, so an account is
 * called the same in an error, on an approval card and in Settings. The key of each result is a record's connection id.
 */
export function numberedLabels(records: readonly Pick<ConnectionRecord, "connection" | "provider" | "label" | "connectedAt">[]): Map<string, string> {
  const groups = new Map<string, (typeof records)[number][]>();
  for (const record of records) {
    const key = `${record.provider}\n${record.label.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), record]);
  }
  const named = new Map<string, string>();
  for (const group of groups.values()) {
    const ordered = group.toSorted((a, b) => a.connectedAt - b.connectedAt || (a.connection < b.connection ? -1 : 1));
    for (const [at, record] of ordered.entries()) {
      named.set(record.connection, ordered.length === 1 ? record.label : `${record.label} #${at + 1}`);
    }
  }
  return named;
}

export type DecodedRecord = { readonly ok: true; readonly record: ConnectionRecord } | { readonly ok: false; readonly code: RecordErrorCode };

/**
 * Reads an opened connection record's payload, read at the record whose id is `connection` (rule 10). `v` 2 names its backend among its version:
 * a backend this reader doesn't know is `unsupported_version`, as a `v` it doesn't know is, so a later backend is refused, never misread.
 */
export function decodeConnectionRecord(text: string, connection: string): DecodedRecord {
  if (utf8Length(text) > MAX_RECORD_BYTES) {
    return { ok: false, code: "malformed" };
  }
  const json = parseStrictJson(text);
  if (!json.ok || typeof json.value !== "object" || json.value === null || Array.isArray(json.value)) {
    return { ok: false, code: "malformed" };
  }
  const schema = schemaOf(Reflect.get(json.value, "v"), Reflect.get(json.value, "backend"));
  if (schema === undefined) {
    return { ok: false, code: "unsupported_version" };
  }
  const parsed = schema.safeParse(json.value);
  if (!parsed.success) {
    return { ok: false, code: "invalid_record" };
  }
  return parsed.data.connection === connection ? { ok: true, record: parsed.data } : { ok: false, code: "wrong_connection" };
}

function schemaOf(v: unknown, backend: unknown): z.ZodType<ConnectionRecord> | undefined {
  if (v === 1) {
    return recordV1Schema;
  }
  if (v !== 2) {
    return undefined;
  }
  if (backend === "native") {
    return nativeV2Schema;
  }
  return backend === "composio" ? composioV2Schema : undefined;
}
