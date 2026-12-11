// A custom connector's two records (docs/specs/connectors/v1.md, rules 119 and 120): `custom`, one per connected account of a server the person
// added by its address, and `custom_tools`, one snapshot of that server's tool list. Both are sealed in scope `connectors`; your Sylo and the apps
// decode them with this module, so both take and refuse the same payloads.
import * as z from "zod";
import { parseStrictJson, utf8Length } from "../json.ts";
import { CONNECTION_SCOPE, type RecordErrorCode } from "./record.ts";

export const CUSTOM_SCOPE = CONNECTION_SCOPE;
export const CUSTOM_KIND = "custom";
export const CUSTOM_TOOLS_KIND = "custom_tools";
/** The longest `custom` payload, in UTF-8 bytes. */
export const MAX_CUSTOM_RECORD_BYTES = 65_536;
/** The longest `custom_tools` payload: 128 tools, each with a schema of at most 8192 bytes. */
export const MAX_CUSTOM_TOOLS_BYTES = 2_097_152;
/** The level a new custom connection is made at; the person may lower it to `read` afterwards (rule 119). */
export const NEW_CUSTOM_LEVEL = "act" as const;
export const MAX_CUSTOM_TOOLS = 128;
export const MAX_TOOL_SCHEMA_BYTES = 8192;
export const MAX_TOOL_DESCRIPTION = 1000;

const ID = /^[A-Za-z0-9_-]{22}$/;
const SERVER = /^x-[a-z0-9-]{1,29}$/;
const TOOL = /^[A-Za-z0-9_.-]{1,64}$/;
const VISIBLE = /^[\x21-\x7e]+$/;
const CONTROL = /\p{Cc}/u;
const HASH = /^[0-9a-f]{64}$/;

const time = z.int().min(0);
const codePoints = (max: number) =>
  z
    .string()
    .min(1)
    .refine((text) => text.isWellFormed() && [...text].length <= max && !CONTROL.test(text));
const token = z.string().min(1).max(8192).regex(VISIBLE);
const url = (max: number) => z.string().min(9).max(max).regex(VISIBLE).startsWith("https://");
const scopeToken = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x21\x23-\x5b\x5d-\x7e]+$/);

const oauthAuth = z.strictObject({
  kind: z.literal("oauth"),
  issuer: url(2048),
  authorize: url(2048),
  token: url(2048),
  revoke: url(2048).exactOptional(),
  clientId: z.string().min(1).max(2048).regex(VISIBLE),
  registration: z.enum(["metadata", "dynamic"]),
  scopes: z.array(scopeToken).max(64),
  resource: url(2048),
});
const noAuth = z.strictObject({ kind: z.literal("none") });

const ext = z
  .record(
    z
      .string()
      .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
      .max(32),
    z.json(),
  )
  .refine((members) => Object.keys(members).length >= 1 && Object.keys(members).length <= 16);

const added = z.strictObject({ by: z.enum(["person", "sylo"]), at: time, source: url(512).exactOptional() });

// A server with no sign-in holds no token; a signed-in one holds its access token, unless it lapsed, and then it holds none (rule 9's way).
function tokensMatch(record: {
  readonly auth: { readonly kind: string };
  readonly lapsed?: true;
  readonly access?: string;
  readonly accessExpires?: number;
  readonly refresh?: string;
}): boolean {
  const none = record.access === undefined && record.accessExpires === undefined && record.refresh === undefined;
  if (record.auth.kind === "none") {
    return none && record.lapsed === undefined;
  }
  return record.lapsed === true ? none : record.access !== undefined && record.accessExpires !== undefined;
}

const customV1Schema = z
  .strictObject({
    v: z.literal(1),
    connection: z.string().regex(ID),
    server: z.string().regex(SERVER),
    title: codePoints(64),
    kind: z.literal("remote"),
    runs: z.literal("sylo"),
    endpoint: url(2048),
    auth: z.discriminatedUnion("kind", [noAuth, oauthAuth]),
    label: codePoints(320),
    connectedAt: time,
    generation: z.int().min(1),
    level: z.enum(["read", "act"]),
    added,
    access: token.exactOptional(),
    accessExpires: time.exactOptional(),
    refresh: token.exactOptional(),
    lapsed: z.literal(true).exactOptional(),
    ext: ext.exactOptional(),
  })
  .refine(tokensMatch);

export type CustomRecord = z.infer<typeof customV1Schema>;
export type CustomAuth = CustomRecord["auth"];

const toolSchema = z.strictObject({
  tool: z.string().regex(TOOL),
  title: codePoints(256).exactOptional(),
  description: z.string().refine((text) => text.isWellFormed() && [...text].length <= MAX_TOOL_DESCRIPTION),
  schema: z.json().refine((value) => utf8Length(JSON.stringify(value)) <= MAX_TOOL_SCHEMA_BYTES),
  class: z.enum(["read", "act"]),
  spends: z.boolean(),
});

const customToolsV1Schema = z
  .strictObject({
    v: z.literal(1),
    server: z.string().regex(SERVER),
    listedAt: time,
    hash: z.string().regex(HASH),
    tools: z.array(toolSchema).max(MAX_CUSTOM_TOOLS),
  })
  .refine((record) => new Set(record.tools.map((each) => each.tool)).size === record.tools.length);

export type CustomToolsRecord = z.infer<typeof customToolsV1Schema>;
export type CustomToolEntry = CustomToolsRecord["tools"][number];

export type DecodedCustom = { readonly ok: true; readonly record: CustomRecord } | { readonly ok: false; readonly code: RecordErrorCode };
export type DecodedCustomTools = { readonly ok: true; readonly record: CustomToolsRecord } | { readonly ok: false; readonly code: RecordErrorCode };

function decode<T>(text: string, max: number, schema: z.ZodType<T>, fractionsIn: readonly string[], idOf: ((value: T) => string) | undefined, id: string) {
  if (utf8Length(text) > max) {
    return { ok: false, code: "malformed" } as const;
  }
  const json = parseStrictJson(text, { fractionsIn });
  if (!json.ok || typeof json.value !== "object" || json.value === null || Array.isArray(json.value)) {
    return { ok: false, code: "malformed" } as const;
  }
  if (Reflect.get(json.value, "v") !== 1) {
    return { ok: false, code: "unsupported_version" } as const;
  }
  const parsed = schema.safeParse(json.value);
  if (!parsed.success) {
    return { ok: false, code: "invalid_record" } as const;
  }
  return idOf === undefined || idOf(parsed.data) === id ? ({ ok: true, record: parsed.data } as const) : ({ ok: false, code: "wrong_connection" } as const);
}

/** Reads an opened `custom` record's payload, read at the record whose id is `connection` (rule 119). */
export function decodeCustomRecord(text: string, connection: string): DecodedCustom {
  return decode(text, MAX_CUSTOM_RECORD_BYTES, customV1Schema, [], (record) => record.connection, connection);
}

/** Reads an opened `custom_tools` record's payload (rule 120): its id is the server's first connection's, which the payload does not repeat. */
export function decodeCustomToolsRecord(text: string): DecodedCustomTools {
  return decode(text, MAX_CUSTOM_TOOLS_BYTES, customToolsV1Schema, ["tools"], undefined, "");
}
