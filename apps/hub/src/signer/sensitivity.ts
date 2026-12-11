// Whether a community version needs a person to have merged it (the hub spec, rule 17; SIGNING.md, "The publish check"). The signer recomputes this itself, from the bytes, and
// never takes the report's word that a version is harmless: the report can only add to it. Fail closed: what is not on the short safe list is sensitive.
//
// This stands until the submission checks' own table (`submit/sensitive.ts`) lands; the signer then calls that one in `isSensitive` and this is deleted, so there is one table.

import { checkBundle } from "@sylo/bundle/check";
import { openZip } from "@sylo/bundle/zip";
import type { Kind } from "./community.ts";

export interface Judged {
  readonly sensitive: boolean;
  readonly reasons: readonly string[];
}

/** What a pod app may ask of its person with no one having read it: its own data, a model, a search, a reminder, a fetch of an origin it names. */
const SAFE_CAPABILITIES: ReadonlySet<string> = new Set([
  "ai",
  "ai.image",
  "ai.video",
  "ai.see",
  "ai.transcribe",
  "ai.embed",
  "web.search",
  "web.news",
  "memory.read",
  "files",
  "notify",
  "net",
  "background",
  "task",
  "mepedia.read",
  "journal.read",
  "drive.read",
]);

/** What a skill's `uses` may name with no one having read it: the commands every run may call, and a search. */
const SAFE_USES: ReadonlySet<string> = new Set(["help", "skill search", "ui", "time", "about", "web search", "web fetch"]);

// A word in any text of a version that makes a person read it: the host, the vault, a payment, a send to other people.
const TRIPWIRE = /host\.(?:files|fetch|exec)|\bvault\b|\bsylo (?:pay|call|send|share)\b|\bcard number\b|\bpassword\b|\bsecret\b/iu;

function textOf(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function skillReasons(entry: { uses?: unknown }): string[] {
  const uses = Array.isArray(entry.uses) ? entry.uses.map(String) : [];
  return uses.filter((each) => !SAFE_USES.has(each)).map((name) => `uses ${name}`);
}

function tripwires(files: ReadonlyMap<string, Uint8Array>): string[] {
  return [...files]
    .filter(([name, bytes]) => !name.endsWith(".sylo") && TRIPWIRE.test(textOf(bytes) ?? ""))
    .map(([name]) => `${name} names a host, vault, payment, send or secret`);
}

/** The version as the signer judges it: its kind, `entry.json` and every file of the version and the entry folder (by name). */
export async function judge(input: { kind: Kind; entry: Uint8Array; files: ReadonlyMap<string, Uint8Array> }): Promise<Judged> {
  const reasons: string[] = [];
  const entry = JSON.parse(textOf(input.entry) ?? "{}") as { uses?: unknown; pod?: unknown };
  if (input.kind === "skill") {
    reasons.push(...skillReasons(entry));
  }
  if (input.kind === "app") {
    const zip = typeof entry.pod === "string" ? input.files.get(entry.pod) : undefined;
    if (zip === undefined) {
      reasons.push("no pod zip to read");
    } else {
      await judgePod(zip, reasons);
    }
  }
  reasons.push(...tripwires(input.files));
  return { sensitive: reasons.length > 0, reasons };
}

async function judgePod(zip: Uint8Array, reasons: string[]): Promise<void> {
  try {
    const checked = await checkBundle(await openZip(zip));
    if (!checked.ok || checked.manifest.kind !== "app") {
      reasons.push("the bundle is not one the standard accepts");
      return;
    }
    const app = checked.manifest.app;
    for (const capability of app.capabilities) {
      if (!SAFE_CAPABILITIES.has(capability.api)) {
        reasons.push(`asks for ${capability.api}`);
      }
    }
    if ((app.secrets ?? []).length > 0) {
      reasons.push("asks for a key of the person's");
    }
  } catch {
    reasons.push("the zip is not read");
  }
}
