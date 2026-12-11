/**
 * The words and the arithmetic of a bucket the person brings as a place for their Drive (Library › Storage › Where it is kept), pure functions: the providers and
 * what each prefills, the typed fields as the desktop app takes them, why a check stopped in plain words, the row's lines, and whether a bucket's files fit in the
 * other places before it is removed. The sheets (./BucketSheet.tsx, ./RemoveBucketSheet.tsx) and the rows (./Places.tsx) draw them.
 *
 *   providerFill("wasabi", "us-east-1")   // { endpoint: "https://s3.us-east-1.wasabisys.com", pathStyle: false }
 *   capacityBytes("100")                  // 100_000_000_000
 *   checkWords(answer)                    // { title: "Saving a test file failed.", reason: "The bucket refused these keys. ..." }
 *   rowLine(place)                        // "12 GB of 100 GB given to your Drive"
 *   removal(place, others, free)          // { kind: "move", size: "12 GB" } | { kind: "short", ... } | { kind: "away" } | { kind: "empty" }
 */

import { t } from "@lingui/core/macro";
import type { AddAnswer, BucketFields, CheckCode, CheckStep, FieldCode } from "@/core/desktop/drive-buckets-commands";
import type { DrivePlace } from "@/core/files/drive-usage";
import { storageWords } from "@/core/files/storage-words";
import { sizeOf } from "../words";

export const PROVIDERS = ["wasabi", "b2", "r2", "other"] as const;
export type Provider = (typeof PROVIDERS)[number];

/** Wasabi, Backblaze B2 and Cloudflare R2 are names and stay as they are. */
export const providerLabel = (id: Provider): string => (id === "wasabi" ? "Wasabi" : id === "b2" ? "Backblaze B2" : id === "r2" ? "Cloudflare R2" : t`Other`);

/** The most places a Sylo keeps files in beside this computer's disk (the desktop app's own limit). */
export const MAX_BUCKETS = 4;

/** The room a bucket may be given, in bytes (the desktop app's own limits: 1 GB to 100 TB). */
export const MIN_CAPACITY = 1_000_000_000;
export const MAX_CAPACITY = 100_000_000_000_000;

/** What the first look at a provider prefills: the region a new bucket is usually in, and the address that follows from it. */
const FIRST_REGION: Record<Provider, string> = { wasabi: "us-east-1", b2: "us-west-004", r2: "auto", other: "" };

/** The endpoint a provider's region makes; R2 and Other have an address of their own (R2's carries the account), so only a hint is prefilled. */
function endpointOf(provider: Provider, region: string): string {
  const named = region.trim() === "" ? FIRST_REGION[provider] : region.trim();
  switch (provider) {
    case "wasabi":
      return `https://s3.${named}.wasabisys.com`;
    case "b2":
      return `https://s3.${named}.backblazeb2.com`;
    case "r2":
    case "other":
      return "";
  }
}

export interface Prefill {
  readonly endpoint: string;
  readonly region: string;
  readonly pathStyle: boolean;
}

/** What choosing a provider fills in: its region, the endpoint that follows and whether buckets are addressed by path (R2 and any other address) or by name. */
export function providerFill(provider: Provider): Prefill {
  const region = FIRST_REGION[provider];
  return { endpoint: endpointOf(provider, region), region, pathStyle: provider === "r2" || provider === "other" };
}

/**
 * The endpoint after the region changed: it follows the region while it is still the one the provider made for the region before (the person has not typed their
 * own), and stays what they typed otherwise.
 */
export function endpointFollowing(provider: Provider, before: { endpoint: string; region: string }, region: string): string {
  return before.endpoint === endpointOf(provider, before.region) && endpointOf(provider, region) !== "" ? endpointOf(provider, region) : before.endpoint;
}

/** What the sheet holds while it is open. Nothing here is kept: it is sent to the desktop app on Check and add, and let go with the sheet. */
export interface Draft {
  provider: Provider;
  endpoint: string;
  bucket: string;
  region: string;
  keyId: string;
  secret: string;
  /** "Give Sylo up to", in GB, as typed. */
  gigabytes: string;
  name: string;
}

export function firstDraft(provider: Provider = "wasabi"): Draft {
  const fill = providerFill(provider);
  return { provider, endpoint: fill.endpoint, bucket: "", region: fill.region, keyId: "", secret: "", gigabytes: "", name: "" };
}

/** The room typed in GB (a decimal number, a comma or a point), in bytes, or undefined when it is none or outside what a place may give. */
export function capacityBytes(gigabytes: string): number | undefined {
  const typed = gigabytes.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(typed)) {
    return undefined;
  }
  const bytes = Math.round(Number(typed) * 1e9);
  return Number.isSafeInteger(bytes) && bytes >= MIN_CAPACITY && bytes <= MAX_CAPACITY ? bytes : undefined;
}

/** The name the place goes by: the one typed, else the provider's. */
export const nameOf = (draft: Pick<Draft, "name" | "provider">): string => (draft.name.trim() === "" ? providerLabel(draft.provider) : draft.name.trim());

/** Whether Check and add may be pressed: every field that is needed is there. The desktop app checks each again; this only keeps the button honest. */
export function canCheck(draft: Draft): boolean {
  return (
    draft.endpoint.trim() !== "" &&
    draft.bucket.trim() !== "" &&
    draft.region.trim() !== "" &&
    draft.keyId.trim() !== "" &&
    draft.secret !== "" &&
    capacityBytes(draft.gigabytes) !== undefined
  );
}

/** The draft as the desktop app takes it, or undefined while `canCheck` is false. */
export function fieldsOf(draft: Draft): BucketFields | undefined {
  const capacity = capacityBytes(draft.gigabytes);
  if (capacity === undefined || !canCheck(draft)) {
    return undefined;
  }
  return {
    name: nameOf(draft),
    endpoint: draft.endpoint.trim(),
    bucket: draft.bucket.trim(),
    region: draft.region.trim(),
    keyId: draft.keyId.trim(),
    secret: draft.secret,
    capacity,
    pathStyle: providerFill(draft.provider).pathStyle,
  };
}

// ───────────────────────────────────────── the words

export const addTitle = (): string => t`Add a bucket`;
export const addLead = (): string =>
  t`Keep your Drive's files in a storage bucket you pay for, such as Wasabi, Backblaze B2 or Cloudflare R2. Files are sealed on this computer before they leave, so the bucket's company sees how much you store and when, never what.`;
export const keyHint = (): string => t`Your keys stay in this computer's keychain. A key that reaches only this bucket is safest.`;
const endpointRefusal = (): string => t`Use an https address, or http to an address on this computer or your own network.`;
export const checkButton = (): string => t`Check and add`;
export const checking = (): string => t`Checking your bucket`;
export const nothingAdded = (): string => t`Nothing was added.`;
export const added = (): string => t`Bucket added. New files go there first.`;
export const phoneLine = (): string => t`Add a bucket on the computer that keeps your Sylo.`;
/** A brand name: the example the field shows. */
export const NAME_PLACEHOLDER = "Wasabi";

function stepLine(step: CheckStep): string {
  switch (step) {
    case "put":
      return t`Saving a test file failed.`;
    case "get":
      return t`Reading the test file back failed.`;
    case "range":
      return t`Reading part of the test file failed.`;
    case "delete":
      return t`Deleting the test file failed.`;
  }
}

function reasonLine(code: Exclude<CheckCode, "failed">): string {
  switch (code) {
    case "unreachable":
      return t`The address did not answer. Check it and your connection.`;
    case "denied":
      return t`The bucket refused these keys. Check them, and that they may read, write and delete.`;
    case "no_bucket":
      return t`There is no bucket with that name at this address.`;
    case "wrong_region":
      return t`The bucket is in another region. Check the region.`;
    case "mismatch":
      return t`The bucket gave back a different file than Sylo saved.`;
    case "range_ignored":
      return t`The bucket can't read part of a file, which Sylo needs.`;
    case "timeout":
      return t`The bucket took too long to answer.`;
  }
}

function fieldLine(code: FieldCode): string {
  switch (code) {
    case "fields":
      return t`Fill in every field above.`;
    case "endpoint":
      return endpointRefusal();
    case "name":
      return t`Give it a name of up to 40 letters.`;
    case "bucket":
      return t`A bucket's name is 3 to 63 lowercase letters, numbers, dots or dashes.`;
    case "region":
      return t`A region is lowercase letters, numbers or dashes, such as us-east-1.`;
    case "keys":
      return t`Check the access key and the secret key.`;
    case "capacity":
      return t`Give Sylo between 1 GB and 100,000 GB.`;
    case "full": {
      const most = MAX_BUCKETS;
      return t`Sylo keeps up to ${most} buckets. Remove one first.`;
    }
  }
}

/** Which field a refusal belongs to, so the sheet puts the words next to it. */
export const FIELD_OF: Record<FieldCode, "endpoint" | "name" | "bucket" | "region" | "keys" | "capacity" | undefined> = {
  fields: undefined,
  endpoint: "endpoint",
  name: "name",
  bucket: "bucket",
  region: "region",
  keys: "keys",
  capacity: "capacity",
  full: undefined,
};

function failedReason(status: number | undefined): string {
  if (status === undefined) return t`The bucket answered with an error.`;
  return t`The bucket answered with an error (${status}).`;
}

/** Why an add did not go through, in plain words: what failed, then why. Nothing about it is ever the bucket's own text. */
export function checkWords(answer: Exclude<AddAnswer, { ok: true }>): { title: string; reason: string } {
  if (answer.step === undefined) {
    return { title: t`Sylo couldn't check your bucket.`, reason: t`Try again in a moment.` };
  }
  if (answer.step === "fields") {
    return { title: fieldLine(answer.code), reason: "" };
  }
  if (answer.step === "keep") {
    return { title: t`Your bucket answered, but Sylo couldn't keep its keys on this computer.`, reason: t`Try again in a moment.` };
  }
  return { title: stepLine(answer.step), reason: answer.code === "failed" ? failedReason(answer.status) : reasonLine(answer.code) };
}

// ───────────────────────────────────────── the rows

/** A bucket's row line: what it holds of what it gives, that it can't be reached, or what is left to move out. */
export function rowLine(place: Pick<DrivePlace, "state" | "used" | "capacity" | "name">): string {
  if (place.state === "away") {
    return storageWords("unavailable", { away: true, place: place.name ?? t`your bucket` }) ?? "";
  }
  if (place.state === "leaving") {
    const left = sizeOf(place.used);
    return t`Emptying. ${left} left to move.`;
  }
  const used = sizeOf(place.used);
  const capacity = sizeOf(place.capacity);
  return t`${used} of ${capacity} given to your Drive`;
}

export const buckets = (places: readonly DrivePlace[] | undefined): readonly DrivePlace[] => (places ?? []).filter((place) => place.kind === "s3");

// ───────────────────────────────────────── removing

/**
 * What removing a bucket asks: how much of the room in the other places its files need. The other places are this computer's disk (`free` bytes, from the desktop
 * app) and the other buckets that are ready and not leaving, each with the room it was given less what it holds. A bucket that cannot be reached can't be read,
 * so its files can't be moved.
 */
export type Removal = { kind: "empty" } | { kind: "move"; size: string } | { kind: "short"; size: string; short: string } | { kind: "away" };

export function removal(place: Pick<DrivePlace, "id" | "state" | "used">, all: readonly DrivePlace[], free: number): Removal {
  if (place.used <= 0) {
    return { kind: "empty" };
  }
  if (place.state === "away") {
    return { kind: "away" };
  }
  const elsewhere = all
    .filter((other) => other.kind === "s3" && other.id !== place.id && other.state === "ready")
    .reduce((n, other) => n + Math.max(0, other.capacity - other.used), 0);
  const room = Math.max(0, free) + elsewhere;
  return place.used <= room ? { kind: "move", size: sizeOf(place.used) } : { kind: "short", size: sizeOf(place.used), short: sizeOf(place.used - room) };
}

export const removeTitle = (name: string): string => t`Remove ${name}?`;

/** The remove sheet's body and button for a removal. `button` is undefined where the button is off. */
export function removeWords(name: string, how: Removal): { body: string; button: string | undefined } {
  switch (how.kind) {
    case "empty":
      return { body: t`Sylo forgets this bucket and its keys.`, button: t`Remove` };
    case "move": {
      const size = how.size;
      return {
        body: t`Sylo moves its ${size} to your other places first, then deletes them from the bucket and forgets its keys.`,
        button: t`Move and remove`,
      };
    }
    case "short": {
      const size = how.size;
      const short = how.short;
      return { body: t`There's no room for its ${size} in your other places. Free up ${short} on this computer, then try again.`, button: undefined };
    }
    case "away":
      return { body: t`Connect ${name} first. Sylo needs it to move its files.`, button: undefined };
  }
}
