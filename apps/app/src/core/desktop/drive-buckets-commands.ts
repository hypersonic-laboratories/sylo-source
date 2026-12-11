// The page's side of the desktop app's commands for a storage bucket the person brings, which capabilities/drive-buckets.json grants the window `main`
// (apps/desktop/src-tauri/src/home/bucket/commands.rs): `drive_bucket_add`, which checks the bucket with a real test file from this computer and keeps it with its
// keys; `drive_bucket_list`, the buckets without their address or keys and this disk's free bytes; and `drive_bucket_remove`, which marks one to be emptied and
// forgotten. The page keeps the keys only while the sheet is open and sends them to this computer's `drive_bucket_add` and nowhere else; no command answers a key,
// and the page never fetches the bucket itself.
// The answers are read strictly (like local-model-commands.ts): anything this module doesn't recognise is no answer. Which window has a host to ask is
// drive-buckets.ts's to say (drive-buckets.web.ts on the web, a no-op on a phone).

/** The page's bucket commands: exactly the ones capabilities/drive-buckets.json grants. */
export const DRIVE_BUCKET_COMMANDS = ["drive_bucket_add", "drive_bucket_list", "drive_bucket_remove"] as const;
export type DriveBucketCommand = (typeof DRIVE_BUCKET_COMMANDS)[number];

/** How a bucket command reaches the native host. Only the desktop window has one. */
export type DriveBucketInvoke = (command: DriveBucketCommand, args: Readonly<Record<string, unknown>>) => Promise<unknown>;

/** What the person types to add a bucket. `capacity` is in bytes. */
export interface BucketFields {
  readonly name: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly keyId: string;
  readonly secret: string;
  readonly capacity: number;
  readonly pathStyle: boolean;
}

/** The four steps of the round trip, in order. */
export const CHECK_STEPS = ["put", "get", "range", "delete"] as const;
export type CheckStep = (typeof CHECK_STEPS)[number];

/** Why a check stopped at a step. */
export const CHECK_CODES = ["unreachable", "denied", "no_bucket", "wrong_region", "mismatch", "range_ignored", "timeout", "failed"] as const;
export type CheckCode = (typeof CHECK_CODES)[number];

/** Which typed field was refused before any call to the bucket. */
export const FIELD_CODES = ["fields", "endpoint", "name", "bucket", "region", "keys", "capacity", "full"] as const;
export type FieldCode = (typeof FIELD_CODES)[number];

/** `drive_bucket_add`'s answer: kept, a typed field refused, the round trip failed at a step, or no answer (`unavailable`: no host, another system, anything unread). */
export type AddAnswer =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly step: "fields"; readonly code: FieldCode }
  | { readonly ok: false; readonly step: CheckStep; readonly code: CheckCode; readonly status?: number }
  | { readonly ok: false; readonly step: "keep"; readonly code: "failed" }
  | { readonly ok: false; readonly step?: undefined; readonly code: "unavailable" };

/** One bucket as `drive_bucket_list` says it: never its address or keys. */
export interface BucketInfo {
  readonly id: string;
  readonly name: string;
  readonly capacity: number;
  readonly leaving: boolean;
}

/** `drive_bucket_list`'s answer: the buckets and this disk's free bytes, or no answer. */
export type ListAnswer = { readonly ok: true; readonly free: number; readonly places: readonly BucketInfo[] } | { readonly ok: false };

/** `drive_bucket_remove`'s answer: marked to be emptied, or why not. */
export type RemoveAnswer = { readonly ok: true } | { readonly ok: false; readonly code: "no_place" | "unavailable" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

const bytes = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const text = (value: unknown, max: number): string | undefined => (typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined);

const UNAVAILABLE = { ok: false, code: "unavailable" } as const;

/** `drive_bucket_add`'s whole answer. An answer that doesn't read, or names a step or reason this page doesn't know, is `unavailable`. */
export function readAdd(value: unknown): AddAnswer {
  if (!isRecord(value)) {
    return UNAVAILABLE;
  }
  if (value.ok === true) {
    const id = text(value.id, 64);
    return id === undefined ? UNAVAILABLE : { ok: true, id };
  }
  if (value.ok !== false) {
    return UNAVAILABLE;
  }
  if (value.step === "fields") {
    const code = oneOf(FIELD_CODES, value.code);
    return code === undefined ? UNAVAILABLE : { ok: false, step: "fields", code };
  }
  if (value.step === "keep") {
    return { ok: false, step: "keep", code: "failed" };
  }
  const step = oneOf(CHECK_STEPS, value.step);
  const code = oneOf(CHECK_CODES, value.code);
  if (step === undefined || code === undefined) {
    return UNAVAILABLE;
  }
  const status = bytes(value.status);
  return { ok: false, step, code, ...(status === undefined ? {} : { status }) };
}

function readBucket(value: unknown): BucketInfo | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = text(value.id, 64);
  const name = text(value.name, 80);
  const capacity = bytes(value.capacity);
  if (id === undefined || name === undefined || capacity === undefined || typeof value.leaving !== "boolean") {
    return undefined;
  }
  return { id, name, capacity, leaving: value.leaving };
}

/** `drive_bucket_list`'s whole answer. One bucket that doesn't read, or a repeated id, makes the whole no answer. */
export function readList(value: unknown): ListAnswer {
  if (!isRecord(value) || value.ok !== true || !Array.isArray(value.places)) {
    return { ok: false };
  }
  const free = bytes(value.free);
  const places = value.places.map(readBucket);
  if (free === undefined || places.some((place) => place === undefined)) {
    return { ok: false };
  }
  const read = places as BucketInfo[];
  if (new Set(read.map((place) => place.id)).size !== read.length) {
    return { ok: false };
  }
  return { ok: true, free, places: read };
}

/** `drive_bucket_remove`'s answer. A refusal whose code isn't known reads as `unavailable`. */
export function readRemove(value: unknown): RemoveAnswer {
  if (!isRecord(value)) {
    return UNAVAILABLE;
  }
  if (value.ok === true) {
    return { ok: true };
  }
  return { ok: false, code: value.code === "no_place" ? "no_place" : "unavailable" };
}

/** What the page can ask about the buckets on this computer. Where no host answers, each is the answer "none". */
export interface DriveBucketBridge {
  /** Whether this window has a host to ask at all (the desktop app's window). */
  readonly available: boolean;
  add(fields: BucketFields): Promise<AddAnswer>;
  list(): Promise<ListAnswer>;
  remove(id: string): Promise<RemoveAnswer>;
}

/** The arguments of an add: exactly the typed fields, the secret among them, which go to this computer's command and nowhere else. */
const fieldsOf = (fields: BucketFields): Readonly<Record<string, unknown>> => ({
  fields: {
    name: fields.name,
    endpoint: fields.endpoint,
    bucket: fields.bucket,
    region: fields.region,
    keyId: fields.keyId,
    secret: fields.secret,
    capacity: fields.capacity,
    pathStyle: fields.pathStyle,
  },
});

/**
 * The bridge over `invoke`, where the window has one. Without it nothing is sent and each call has no answer. An `invoke` that throws is no answer either; a
 * thrown error is never read, so nothing the host said (a key among it) reaches the page.
 */
export function driveBucketsOver(
  invoke: ((command: DriveBucketCommand, args: Readonly<Record<string, unknown>>) => Promise<unknown>) | undefined,
): DriveBucketBridge {
  const ask = async (command: DriveBucketCommand, args: Readonly<Record<string, unknown>> = {}): Promise<unknown> => {
    if (invoke === undefined) {
      return undefined;
    }
    try {
      return await invoke(command, args);
    } catch {
      return undefined;
    }
  };
  return {
    available: invoke !== undefined,
    add: async (fields) => readAdd(await ask("drive_bucket_add", fieldsOf(fields))),
    list: async () => readList(await ask("drive_bucket_list")),
    remove: async (id) => readRemove(await ask("drive_bucket_remove", { id })),
  };
}
