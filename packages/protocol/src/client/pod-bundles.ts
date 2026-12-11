// The person's pod bundles on the wire (client protocol rule 1087, capability `pod_bundles`): the apps, skills and souls installed on their Sylo, listed to every device
// with `bundles`, a bundle's files read with `bundle_get` and answered by `bundle_data` in parts, and an item taken out with `bundle_remove`. Lab only: an account whose
// mode does not offer bundles is told `on: false` and an empty list, and its `bundle_get` and `bundle_remove` change nothing. A pod app on a device reaches the pod through
// `app_call` and is answered by `app_result`; what it may use is what the person granted with `app_grant` and `app_grants` tells (rule 1088).
import * as z from "zod";
import { appPlaces } from "./apps.ts";
import { isFilePath } from "./files.ts";

export const POD_BUNDLE_CLIENT_TYPES = ["bundle_get", "bundle_remove", "app_call", "app_grant", "app_activity_list"] as const;
export const POD_BUNDLE_SERVER_TYPES = ["bundles", "bundle_data", "app_result", "app_grants", "app_activity"] as const;

export const podKinds = ["app", "skill", "soul"] as const;
export type PodKind = (typeof podKinds)[number];
/** Where an item came from (rule 1087): made by your Sylo, a GitHub address, another address, a file the person gave, or the Hub. */
export const podSources = ["made", "github", "url", "file", "hub"] as const;
export type PodSource = (typeof podSources)[number];

/** The most items the registry keeps and `bundles` lists. */
export const MAX_POD_ITEMS = 48;
/** The bytes of a bundle's file one `bundle_data` carries: 65536 bytes are 87382 characters, well inside a frame. */
export const POD_PART_BYTES = 65_536;
/** The largest file of a bundle: its view page, 512 KiB, is eight parts. */
export const MAX_POD_FILE_BYTES = 512 * 1024;
export const MAX_POD_PARTS = MAX_POD_FILE_BYTES / POD_PART_BYTES;
/** The most files a bundle holds (the bundle standard, rule 2). */
export const MAX_POD_FILES = 64;

const ITEM_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const PATH = /^[A-Za-z0-9._/-]{1,100}$/u;
const HASH = /^[0-9a-f]{64}$/u;
const BASE64URL = /^[A-Za-z0-9_-]*$/u;

const length = (text: string): number => [...text].length;
const line = (max: number): z.ZodString =>
  z
    .string()
    .min(1)
    .refine((text) => text.isWellFormed() && length(text) <= max && !/\p{Cc}/u.test(text), `1 to ${max} code points on one line`);
const itemId = z.string().max(22).regex(ITEM_ID);

/** The most things a waiting update may say it asks for beyond what the person allowed. */
export const MAX_UPDATE_ADDS = 64;

/**
 * One thing a waiting update asks for that the person has not allowed (rule 1087, capability `pod_app_update`): use a capability, reach an origin, send a key to an origin, let a key into
 * a request's body or json, or run a function on a schedule. `what` is the capability, the origin, the key's label or the function; `to` is the origin, `body` or `json`, or the schedule's words.
 */
export const updateAddSchema = z.strictObject({ kind: z.enum(["use", "reach", "key", "keyin", "run"]), what: line(120), to: line(120).exactOptional() });
export type UpdateAdd = z.infer<typeof updateAddSchema>;

/** One item of the registry as a device is told it: the words it shows, where it came from and the hash its files are checked against. */
export const podItemSchema = z.strictObject({
  id: itemId,
  kind: z.enum(podKinds),
  title: line(40),
  subtitle: line(80),
  source: z.enum(podSources),
  /** What the item's source line says ("Made by your Sylo", "From github.com/o/r"). */
  label: line(80),
  version: z
    .int()
    .min(1)
    .max(2 ** 31 - 1),
  hash: z.string().regex(HASH),
  /** Whether the item came from outside the person's own words, so its instructions are read as outside content. */
  outside: z.boolean(),
  /** An app's place when it was installed. */
  place: z.enum(appPlaces).exactOptional(),
  /** The soul in use. */
  active: z.literal(true).exactOptional(),
  /** An app's newer version that waits for the person's OK because it asks for more (capability `pod_app_update`); the installed version keeps running. */
  update: z
    .strictObject({
      version: z
        .int()
        .min(1)
        .max(2 ** 31 - 1),
      adds: z.array(updateAddSchema).min(1).max(MAX_UPDATE_ADDS),
    })
    .exactOptional(),
});
export type PodItem = z.infer<typeof podItemSchema>;

/** The registry, whole (rule 1087). `on` is false where the account's mode does not offer bundles, with no items. */
export const bundlesFrameSchema = z
  .strictObject({ type: z.literal("bundles"), on: z.boolean(), items: z.array(podItemSchema).max(MAX_POD_ITEMS) })
  .refine((frame) => new Set(frame.items.map((item) => item.id)).size === frame.items.length, { message: "each item once" })
  .refine((frame) => frame.on || frame.items.length === 0, { message: "an account without bundles has none" });

/** Reads the files of the item `id`. */
export const bundleGetFrameSchema = z.strictObject({ type: z.literal("bundle_get"), id: itemId });
/** Takes the item `id` out: its files, and for an app its entry in the apps record. */
export const bundleRemoveFrameSchema = z.strictObject({ type: z.literal("bundle_remove"), id: itemId });

/** The bytes part `part` (from 1) of a file of `size` bytes holds, or undefined past its last part. */
export function podPartBytes(size: number, part: number): number | undefined {
  const parts = Math.max(1, Math.ceil(size / POD_PART_BYTES));
  if (part < 1 || part > parts) {
    return undefined;
  }
  return Math.min(POD_PART_BYTES, size - (part - 1) * POD_PART_BYTES);
}

/**
 * The answer to a `bundle_get` (rule 1087): the files in path order, each in parts of `POD_PART_BYTES`, the last frame of the last file marked `last`; or `missing` for an item the
 * registry does not hold (or an account without bundles). `hash` is the registry's, which the device checks the files against.
 */
export const bundleDataFrameSchema = z
  .strictObject({
    type: z.literal("bundle_data"),
    id: itemId,
    missing: z.literal(true).exactOptional(),
    hash: z.string().regex(HASH).exactOptional(),
    path: z
      .string()
      .regex(PATH)
      .refine((path) => path.split("/").every((part) => part !== "" && part !== "." && part !== ".."), "no empty, . or .. part")
      .exactOptional(),
    size: z.int().min(0).max(MAX_POD_FILE_BYTES).exactOptional(),
    part: z.int().min(1).max(MAX_POD_PARTS).exactOptional(),
    parts: z.int().min(1).max(MAX_POD_PARTS).exactOptional(),
    files: z.int().min(1).max(MAX_POD_FILES).exactOptional(),
    last: z.literal(true).exactOptional(),
    data: z
      .string()
      .max(Math.ceil((POD_PART_BYTES * 4) / 3))
      .regex(BASE64URL)
      .exactOptional(),
  })
  .refine(
    (frame) => {
      if (frame.missing === true) {
        return Object.keys(frame).length === 3;
      }
      const { hash, path, size, part, parts, files, data } = frame;
      if (
        hash === undefined ||
        path === undefined ||
        size === undefined ||
        part === undefined ||
        parts === undefined ||
        files === undefined ||
        data === undefined
      ) {
        return false;
      }
      const bytes = podPartBytes(size, part);
      return parts === Math.max(1, Math.ceil(size / POD_PART_BYTES)) && bytes !== undefined && data.length === Math.ceil((bytes * 4) / 3);
    },
    { message: "a missing item, or a part whose place and length follow from the size" },
  );

export type BundlesFrame = z.infer<typeof bundlesFrameSchema>;
export type BundleGetFrame = z.infer<typeof bundleGetFrameSchema>;
export type BundleRemoveFrame = z.infer<typeof bundleRemoveFrameSchema>;
export type BundleDataFrame = z.infer<typeof bundleDataFrameSchema>;

/** The most bytes of an `app_call`'s arguments or an `app_result`'s answer: the bridge's own limit (the apps spec, rule 24). */
export const MAX_APP_CALL_BYTES = 256 * 1024;
/** The most bytes of an `app_result`'s answer: what fits a frame (rule 1) with its envelope, so an answer that would not go is refused `too_large` and never lost (rule 1097). */
export const MAX_APP_RESULT_BYTES = 120 * 1024;
/** The most capabilities an app may name (the bundle standard, rule 12). */
export const MAX_APP_CAPABILITIES = 12;
/** The words an `app_result` gives for a call that did not go through: a fixed set, never a provider's or a program's text. */
export const APP_ERROR_CODES = [
  "not_available",
  "unknown_method",
  "not_granted",
  "invalid",
  "rate_limited",
  "too_many_calls",
  "too_large",
  "unavailable",
  "out_of_sparks",
  "model_unavailable",
  "provider_unavailable",
  "content_refused",
  "not_found",
  "limit_reached",
  "not_allowed",
  "no_host",
  "failed",
] as const;
export type AppErrorCode = (typeof APP_ERROR_CODES)[number];

/**
 * The one sentence each code is told to a person in: a screen shows `error.message`, never the code. The bridge and the server sandbox both word a refusal from this table,
 * so a code never reaches a screen as a bare word.
 */
export const APP_ERROR_WORDS: Readonly<Record<AppErrorCode, string>> = Object.freeze({
  not_available: "That is not available here.",
  unknown_method: "This app asked for something that does not exist.",
  not_granted: "This app hasn't been allowed to reach that yet; open it and allow it.",
  invalid: "That request was not valid.",
  rate_limited: "Too many calls; try later.",
  too_many_calls: "Too many calls; try later.",
  too_large: "That was too large to send.",
  unavailable: "Your Sylo did not answer in time.",
  out_of_sparks: "Your Sylo is out of Sparks for now.",
  model_unavailable: "The model is not available right now; try later.",
  provider_unavailable: "That service is not available right now; try later.",
  content_refused: "That was refused.",
  not_found: "That was not found.",
  limit_reached: "Too many calls; try later.",
  not_allowed: "This app hasn't been allowed to reach that yet; open it and allow it.",
  no_host: "Your Mac isn't connected.",
  failed: "That did not work.",
});

const METHOD = /^[a-z][a-zA-Z]*(?:\.[a-z][a-zA-Z]*){0,2}$/u;
const CALL_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const CAPABILITY = /^[a-z]+(?:\.[a-z]+)?$/u;
function utf8Width(code: number): number {
  if (code < 0x80) {
    return 1;
  }
  if (code < 0x800) {
    return 2;
  }
  return code < 0x10000 ? 3 : 4;
}

/** The bytes of a value as JSON text in UTF-8 (this package has no encoder of its own to ask). */
function jsonBytes(value: unknown): number {
  let bytes = 0;
  for (const char of JSON.stringify(value) ?? "") {
    const code = char.codePointAt(0) ?? 0;
    bytes += utf8Width(code);
  }
  return bytes;
}

/** One call of an app's screen that the device forwards unchanged (rule 1088): `args` is what the app passed, an object of at most 256 KiB. */
export const appCallFrameSchema = z
  .strictObject({
    type: z.literal("app_call"),
    app: itemId,
    call: z.string().regex(CALL_ID),
    method: z.string().max(40).regex(METHOD),
    args: z.record(z.string(), z.unknown()).exactOptional(),
  })
  .refine((frame) => jsonBytes(frame.args) <= MAX_APP_CALL_BYTES, { message: "arguments of at most 256 KiB" });

/** The answer to an `app_call`, by its `call` (rule 1088; its numbers may have a fraction, rule 1097): the result, or one fixed code and, for `rate_limited`, the whole seconds to wait. */
export const appResultFrameSchema = z
  .strictObject({
    type: z.literal("app_result"),
    call: z.string().regex(CALL_ID),
    ok: z.boolean(),
    result: z.unknown().exactOptional(),
    error: z.strictObject({ code: z.enum(APP_ERROR_CODES), retryAfter: z.int().min(1).max(86_400).exactOptional() }).exactOptional(),
  })
  .refine((frame) => (frame.ok ? frame.error === undefined : frame.error !== undefined && frame.result === undefined), { message: "a result, or an error" })
  .refine((frame) => jsonBytes(frame.result) <= MAX_APP_RESULT_BYTES, { message: "a result of at most 120 KiB" });

const grantedCapabilities = z.array(z.string().max(24).regex(CAPABILITY)).max(MAX_APP_CAPABILITIES);
const grantVersion = z
  .int()
  .min(1)
  .max(2 ** 31 - 1);

/** The most folders one scoped capability names. */
export const MAX_GRANT_FOLDERS = 16;

/**
 * The Drive folders a `drive.read` or `drive.write` grant is limited to (rule 1088): a capability granted with no entry here holds the whole Drive; with one, only
 * the folders it names and what is under them. Each capability once, and only a capability that is granted in the same frame.
 */
const grantFolders = z
  .array(
    z.strictObject({
      capability: z.enum(["drive.read", "drive.write"]),
      folders: z.array(z.string().refine(isFilePath, "folder names joined by a slash")).min(1).max(MAX_GRANT_FOLDERS),
    }),
  )
  .max(2)
  .exactOptional();

const foldersOnGranted = (frame: {
  readonly capabilities: readonly string[];
  readonly folders?: readonly { readonly capability: string }[] | undefined;
}): boolean =>
  (frame.folders ?? []).every(
    (entry, at, all) => frame.capabilities.includes(entry.capability) && all.findIndex((each) => each.capability === entry.capability) === at,
  );

/** What the person allowed an app, from the grant sheet (rule 1088): the whole set of the version shown; a smaller set than before takes the rest back. */
export const appGrantFrameSchema = z
  .strictObject({ type: z.literal("app_grant"), app: itemId, version: grantVersion, capabilities: grantedCapabilities, folders: grantFolders })
  .refine((frame) => new Set(frame.capabilities).size === frame.capabilities.length, { message: "each capability once" })
  .refine(foldersOnGranted, { message: "folders only for a granted drive capability, once each" });

/** The capabilities each installed app holds now, whole (rule 1088); an app with none is not listed. */
export const appGrantsFrameSchema = z
  .strictObject({
    type: z.literal("app_grants"),
    apps: z
      .array(
        z
          .strictObject({ app: itemId, version: grantVersion, capabilities: grantedCapabilities, folders: grantFolders })
          .refine(foldersOnGranted, { message: "folders only for a granted drive capability, once each" }),
      )
      .max(MAX_POD_ITEMS),
  })
  .refine((frame) => new Set(frame.apps.map((each) => each.app)).size === frame.apps.length, { message: "each app once" });

/** The most calls one `app_activity` lists. */
export const MAX_APP_ACTIVITY = 50;

/** A device asks what an app did lately, for its detail page (rule 1088). */
export const appActivityListFrameSchema = z.strictObject({ type: z.literal("app_activity_list"), app: itemId });

/** What an app did lately, oldest first (rule 1088): when, the method it called and whether it went through; never an argument, a result or a name of the person's. */
export const appActivityFrameSchema = z.strictObject({
  type: z.literal("app_activity"),
  app: itemId,
  items: z.array(z.strictObject({ at: z.int().min(0), method: z.string().max(40).regex(METHOD), ok: z.boolean() })).max(MAX_APP_ACTIVITY),
});

/** The most bytes of a key a person types in for an app (rule 1090). */
export const MAX_APP_SECRET_BYTES = 8 * 1024;
const SECRET_NAME = /^[a-z0-9_]{1,32}$/u;

export const POD_APP_SERVER_CLIENT_TYPES = ["app_secret_set", "app_secret_clear"] as const;
export const POD_APP_SERVER_SERVER_TYPES = ["app_secrets"] as const;

/** A key typed on a device into the app's Keys sheet (rule 1090): the one frame that carries a key's value, from a full device alone. */
export const appSecretSetFrameSchema = z
  .strictObject({ type: z.literal("app_secret_set"), app: itemId, name: z.string().regex(SECRET_NAME), value: z.string().min(1) })
  .refine((frame) => jsonBytes(frame.value) <= MAX_APP_SECRET_BYTES + 2, { message: "a key of at most 8 KiB" });

/** A key cleared from the app's Keys sheet (rule 1090). */
export const appSecretClearFrameSchema = z.strictObject({ type: z.literal("app_secret_clear"), app: itemId, name: z.string().regex(SECRET_NAME) });

/** Which keys of an app are set, to every device (rule 1090): the name, when, and the last four characters; never a value. */
export const appSecretsFrameSchema = z.strictObject({
  type: z.literal("app_secrets"),
  app: itemId,
  items: z
    .array(
      z.strictObject({ name: z.string().regex(SECRET_NAME), set: z.boolean(), at: z.int().min(0).exactOptional(), tail: z.string().max(4).exactOptional() }),
    )
    .max(8),
});

export const POD_APP_ROUTINES_CLIENT_TYPES = ["app_routine"] as const;
export const POD_APP_ROUTINES_SERVER_TYPES = ["app_routines"] as const;

const RUN_NAME = /^[a-z][a-zA-Z0-9]{0,31}$/u;
/** The same text a `routine_intent` frame carries its intent in (rule 114). */
const ROUTINE_INTENT_TEXT = 5462;

/** The routine intent a device signed for one schedule entry of an app, from the grant sheet (rule 1094): the app, the version shown, the function the entry runs, and the intent. */
export const appRoutineFrameSchema = z.strictObject({
  type: z.literal("app_routine"),
  app: itemId,
  version: grantVersion,
  run: z.string().regex(RUN_NAME),
  intent: z.string().min(1).max(ROUTINE_INTENT_TEXT).regex(BASE64URL),
});

/** Where each signed schedule entry of an app stands (rule 1094): `kept` runs while every device is closed, `none` has no routine, `refused` was not what the manifest says, `full` met the limit of routines. */
export const appRoutinesFrameSchema = z.strictObject({
  type: z.literal("app_routines"),
  app: itemId,
  items: z.array(z.strictObject({ run: z.string().regex(RUN_NAME), state: z.enum(["kept", "none", "refused", "full"]) })).max(4),
});

export type AppRoutineFrame = z.infer<typeof appRoutineFrameSchema>;
export type AppRoutinesFrame = z.infer<typeof appRoutinesFrameSchema>;
export type AppSecretSetFrame = z.infer<typeof appSecretSetFrameSchema>;
export type AppSecretClearFrame = z.infer<typeof appSecretClearFrameSchema>;
export type AppSecretsFrame = z.infer<typeof appSecretsFrameSchema>;
export type AppCallFrame = z.infer<typeof appCallFrameSchema>;
export type AppResultFrame = z.infer<typeof appResultFrameSchema>;
export type AppGrantFrame = z.infer<typeof appGrantFrameSchema>;
export type AppActivityListFrame = z.infer<typeof appActivityListFrameSchema>;
export type AppActivityFrame = z.infer<typeof appActivityFrameSchema>;
export type AppGrantsFrame = z.infer<typeof appGrantsFrameSchema>;
