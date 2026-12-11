// The developer route that gives the caller's own Sylo an app with files in it (`POST /dev/app-files`): on local and staging only, never production, and only on the
// caller's own Sylo, so a throwaway account can see an app's folder, "Save a copy to Drive", "From {App}", Clear this app's data and Remove with the save offer, which
// no app on staging writes by itself. It adds the app the way the Hub's Add does when asked to, and puts each file through the same files path an app's own
// `sylo.files` put takes (`hub-apps/files.ts`), so the row, the app's day count, the Drive's room and the folder's view are what a real app's are.

import { isHubAppId } from "./hub-apps/caps.ts";
import type { AppFilesDesk } from "./hub-apps/files.ts";
import { AppFailed, type SyloCode, SyloError } from "./hub-apps/sandbox.ts";

/** The most files one call writes. */
export const DEV_APP_FILES_MAX = 20;
/** The most bytes one call writes in all: 2 MiB. */
export const DEV_APP_FILES_BYTES = 2_097_152;
/** The longest a request body may be. */
const BODY_MAX = 8192;
/** A name the route takes: 1 to 64 letters, digits, dots, dashes, underscores and spaces, starting with a letter or a digit. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/;

export interface AppFilesAsk {
  /** A Hub app's id: one the person has, or with `install` one the Hub lists. */
  readonly app: string;
  readonly files: readonly { readonly name: string; readonly bytes: number }[];
  /** Whether to add the app first if the person does not have it. */
  readonly install: boolean;
}

/** What the route answers once it has begun: what landed, and why it stopped early if it did. */
export interface AppFilesState {
  readonly app: string;
  /** Whether this call added the app. */
  readonly installed: boolean;
  readonly written: number;
  readonly bytes: number;
  readonly files: readonly { readonly id: string; readonly name: string; readonly size: number }[];
  /** The code the files path refused with, when it stopped before the last file. */
  readonly stopped?: SyloCode | "refused";
}

export type AppFilesAnswer = { readonly state: AppFilesState } | { readonly refused: "not_added" | "unknown_app" | "unavailable" };

const whole = (value: unknown, low: number, high: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= low && value <= high;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** What a `POST` asks, or `malformed` for a body that is not a JSON object of `app`, `files` and `install` alone, within the caps. */
export function readAppFilesAsk(body: string): AppFilesAsk | "malformed" {
  if (body.length > BODY_MAX) {
    return "malformed";
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return "malformed";
  }
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "app" && key !== "files" && key !== "install")) {
    return "malformed";
  }
  const { app, files, install } = value;
  if (typeof app !== "string" || !isHubAppId(app) || !Array.isArray(files) || files.length < 1 || files.length > DEV_APP_FILES_MAX) {
    return "malformed";
  }
  if (install !== undefined && typeof install !== "boolean") {
    return "malformed";
  }
  const made: { name: string; bytes: number }[] = [];
  let total = 0;
  for (const each of files as unknown[]) {
    const file = readFile(each);
    if (file === undefined) {
      return "malformed";
    }
    total += file.bytes;
    made.push(file);
  }
  return total > DEV_APP_FILES_BYTES ? "malformed" : { app, files: made, install: install === true };
}

/** One file of the ask, or undefined for anything but a safe name and a whole number of bytes. */
function readFile(each: unknown): { name: string; bytes: number } | undefined {
  if (!isRecord(each) || Object.keys(each).some((key) => key !== "name" && key !== "bytes")) {
    return undefined;
  }
  const { name, bytes } = each;
  return typeof name === "string" && NAME.test(name) && !name.endsWith(" ") && whole(bytes, 1, DEV_APP_FILES_BYTES) ? { name, bytes } : undefined;
}

/** The same `size` bytes of plain text for the same name, every time: lines that name the file, cut to the size. */
export function fillerOf(name: string, size: number): Uint8Array {
  const line = new TextEncoder().encode(`Sylo QA seed file ${name}. Not a real document.\n`);
  const out = new Uint8Array(size);
  for (let at = 0; at < size; at += line.length) {
    out.set(line.subarray(0, Math.min(line.length, size - at)), at);
  }
  return out;
}

export interface DevAppFilesDeps {
  /** Whether the person's record lists the app now and has not just removed it. */
  readonly listed: (app: string) => boolean;
  /** Adds a Hub app the way the Hub's Add does; `unknown_app` for an id the Hub does not list, `unavailable` when the record cannot be written now. */
  readonly install: (app: string) => Promise<"installed" | "unknown_app" | "unavailable">;
  /** The apps' files, as a real app's calls reach them. */
  readonly files: Pick<AppFilesDesk, "forCall">;
}

/**
 * Makes the app present and writes the files into its folder, one files call for each so a refusal stops with every file before it kept. The app must be
 * present: listed already, or added here when the ask says `install`.
 */
export async function devAppFiles(ask: AppFilesAsk, deps: DevAppFilesDeps): Promise<AppFilesAnswer> {
  let installed = false;
  if (!deps.listed(ask.app)) {
    if (!ask.install) {
      return { refused: "not_added" };
    }
    const added = await deps.install(ask.app);
    if (added !== "installed") {
      return { refused: added };
    }
    installed = true;
  }
  const written: { id: string; name: string; size: number }[] = [];
  let bytes = 0;
  let stopped: AppFilesState["stopped"];
  for (const each of ask.files) {
    const result = await putOne(ask.app, each, deps);
    if (typeof result === "string") {
      stopped = result;
      break;
    }
    written.push(result);
    bytes += result.size;
  }
  return { state: { app: ask.app, installed, written: written.length, bytes, files: written, ...(stopped === undefined ? {} : { stopped }) } };
}

/** One file through its own files call, committed at once: the file that landed, or the code it was stopped with. */
async function putOne(
  app: string,
  each: { readonly name: string; readonly bytes: number },
  deps: DevAppFilesDeps,
): Promise<{ id: string; name: string; size: number } | NonNullable<AppFilesState["stopped"]>> {
  const call = deps.files.forCall(app, () => deps.listed(app), new Map());
  try {
    const id = await call.put(fillerOf(each.name, each.bytes), { name: each.name });
    return (await call.commit()) === "committed" ? { id, name: each.name, size: each.bytes } : "unavailable";
  } catch (error) {
    await call.abandon().catch(() => undefined);
    if (error instanceof SyloError) {
      return error.code;
    }
    if (error instanceof AppFailed) {
      return "refused";
    }
    throw error;
  }
}
