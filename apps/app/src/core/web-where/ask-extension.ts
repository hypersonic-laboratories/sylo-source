// Asks the Sylo Chrome extension, if this browser has it, which computer it runs on: the id the Sylo app keeps for the account and the Mac's name (client
// protocol, rule 825). A page reaches an extension only by its id, so each known id is tried; none answering is the common case and says nothing.
// The answer is read as the extension reads the native host's: an id of up to 64 base64url characters, and a name of one line.
import { extensionStoreId } from "@sylo/protocol/extension-store";
import { buildSettings } from "../config/build-settings.ts";

/** The two unpacked builds' pinned ids (apps/desktop `browser_manifest`). */
const UNPACKED_IDS: readonly string[] = ["khgebgfolhinopddmeebjhelblflnkil", "mlobjimopleodeckhchchpnmgekgkpgi"];

/** The ids a build for `environment` asks: its own environment's Web Store item first, where it has one, then the unpacked builds'. */
export function extensionIdsFor(environment: string | undefined): readonly string[] {
  const store = extensionStoreId(environment);
  return store === undefined ? UNPACKED_IDS : [store, ...UNPACKED_IDS];
}

/** The ids of the Sylo extension this build asks. */
export const EXTENSION_IDS: readonly string[] = extensionIdsFor(buildSettings().env);
/** How long each extension id is waited for. */
export const ASK_WAIT_MS = 1500;

export interface WebWhere {
  readonly machine: string;
  readonly computer?: string;
}

/** Chrome's `chrome.runtime`, narrowed to what a page calls. */
export interface PageRuntime {
  sendMessage(id: string, message: object, callback: (reply: unknown) => void): void;
  readonly lastError?: unknown;
}

export interface AskDeps {
  readonly runtime?: PageRuntime | undefined;
  readonly ids?: readonly string[];
  readonly wait?: number;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const BAD_NAME = /[\p{Cc}\u2028\u2029\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

function pageRuntime(): PageRuntime | undefined {
  const chrome = (globalThis as { chrome?: { runtime?: PageRuntime } }).chrome;
  return typeof chrome?.runtime?.sendMessage === "function" ? chrome.runtime : undefined;
}

/** What an answer holds: its `machine` id, and its `computer` name only when that is one line of 1 to 64 code points; undefined without a good id. */
export function whereIn(answer: unknown): WebWhere | undefined {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    return undefined;
  }
  const { v, machine, computer } = answer as Record<string, unknown>;
  if (v !== 1 || typeof machine !== "string" || !ID.test(machine)) {
    return undefined;
  }
  const name = typeof computer === "string" ? computer.trim() : "";
  const fits = name !== "" && [...name].length <= 64 && !BAD_NAME.test(name);
  return fits ? { machine, computer: name } : { machine };
}

function askOne(runtime: PageRuntime, id: string, wait: number): Promise<WebWhere | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), wait);
    const done = (value: WebWhere | undefined): void => {
      clearTimeout(timer);
      resolve(value);
    };
    try {
      runtime.sendMessage(id, { v: 1, type: "where" }, (reply) => {
        // Chrome sets lastError when no such extension listens; reading it is what keeps it from being logged as unchecked.
        done(runtime.lastError === undefined || runtime.lastError === null ? whereIn(reply) : undefined);
      });
    } catch {
      done(undefined);
    }
  });
}

/** The computer this browser runs on, as the Sylo extension in it says, or undefined (no Chrome, no extension, no answer, no id). Never throws. */
export async function askExtensionWhere(deps: AskDeps = {}): Promise<WebWhere | undefined> {
  const runtime = "runtime" in deps ? deps.runtime : pageRuntime();
  if (runtime === undefined) {
    return undefined;
  }
  const answers = await Promise.all((deps.ids ?? EXTENSION_IDS).map((id) => askOne(runtime, id, deps.wait ?? ASK_WAIT_MS)));
  return answers.find((answer) => answer !== undefined);
}
