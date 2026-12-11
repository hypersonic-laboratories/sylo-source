// An official tool app of the Hub (the hub spec, rule 27; the apps spec, rules 15 to 22): the manifest its entry names by hash, which says the tools it
// gives your Sylo and the two things it may ask of Sylo. Pure, so the Hub's build, the person's Sylo and the app read one text the same way.
import * as z from "zod";

/**
 * The newest manifest format this version reads (the apps spec, rule 15). The number is also the app's API: a `1` app is given `sylo.ai(instruction, input)`, a `2`
 * app is given `sylo.ai.ask` and `sylo.ai.chat`. A build that reads only `1` skips an entry whose manifest is `2` (the hub spec, rule 27).
 */
export const HUB_APP_MANIFEST = 2;
/** The most bytes of an app's code and of its manifest (the hub spec, rule 27). */
export const MAX_BUNDLE_BYTES = 131_072;
export const MAX_MANIFEST_BYTES = 16_384;
/** The most tools an app gives, flags a tool takes, and characters a tool may answer with (the apps spec, rule 16). */
export const MAX_APP_TOOLS = 8;
export const MAX_TOOL_FLAGS = 4;
export const MAX_TOOL_OUTPUT = 20_000;

/**
 * The things an app may ask of Sylo, and nothing else (the apps spec, rule 18): its AI call, a task, a line in the journal, a to-do, a proposed fact and its own
 * saved items. The three writes are made to the person's own account: each is named in the manifest, shown when the app is added, counted for the app and
 * attributed to it. `kv` is the app's own room in the person's Drive, sealed there, which writes nothing of the person's; `files` is the app's own folder of files in the same
 * Drive, and the files a call is handed by a flag that says `file: true` (rule 18). `notify` sends the person one notice a time, drawn by their device under the app's name
 * from the signed entry (not a write either: it changes nothing of the person's). There is no read here: the journal and the person's facts are never given to an app (rule 18).
 */
export const appUses = ["ai", "task", "journal.write", "todo.write", "memory.propose", "kv", "files", "notify"] as const;
export type AppUse = (typeof appUses)[number];

const REVIEWED_DAY = /^\d{4}-\d{2}-\d{2}$/u;

/**
 * Whether a Hub entry's `reviewed` is a day: a person at Sylo read every line of the app (the hub spec, rule 17). The Hub's build refuses an entry without
 * one, and the person's Sylo asks again before it gives an app a write to their account, so an entry that somehow has none gets only what reads (the apps spec, rule 18).
 */
export const isReviewedDay = (reviewed: unknown): boolean => typeof reviewed === "string" && REVIEWED_DAY.test(reviewed);

/** The uses that write to the person's account; a tool of an app that asks for one is a write (rule 19). `kv` is not one: it keeps the app's own items and writes nothing of the person's. */
export const WRITE_USES: readonly AppUse[] = ["task", "journal.write", "todo.write", "memory.propose"];

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// One line of plain text, as the commands spec writes text: no control or line separator, nothing at either end.
const PLAIN = /^[^\p{C}\p{Zl}\p{Zp}]*$/u;
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(PLAIN)
    .refine((value) => value === value.trim());
const name = (max: number) => z.string().min(1).max(max).regex(NAME);

const flagSchema = z.strictObject({
  name: name(24),
  about: text(120),
  max: z.int().min(1).max(8000),
  required: z.boolean().exactOptional(),
  /** The flag's value is the id of a file the calling work can read, handed to the app for that call alone (the apps spec, rule 18); only an app whose uses list `files` may say so. */
  file: z.boolean().exactOptional(),
});

const toolSchema = z.strictObject({
  name: name(24),
  /** What the tool lets your Sylo do, in words for the person: the page's abilities are these (the hub spec, rule 17). */
  says: text(80),
  /** What the tool does, in words for your Sylo: its help page. */
  about: text(120),
  takes: z.array(flagSchema).min(0).max(MAX_TOOL_FLAGS),
  output: z.int().min(1).max(MAX_TOOL_OUTPUT),
});

export const appManifestSchema = z.strictObject({
  manifest: z.union([z.literal(1), z.literal(2)]),
  tools: z.array(toolSchema).min(1).max(MAX_APP_TOOLS),
  uses: z.array(z.strictObject({ api: z.enum(appUses), why: text(120) })).max(appUses.length),
});

export type AppManifest = z.infer<typeof appManifestSchema>;
export type AppTool = AppManifest["tools"][number];

/** The API an app is given: its manifest's number (the apps spec, rule 15). */
export const apiOf = (manifest: Pick<AppManifest, "manifest">): 1 | 2 => manifest.manifest;

/** The bytes of `source` in UTF-8, without an encoder: this module runs wherever the protocol does. */
export function utf8Length(source: string): number {
  let bytes = 0;
  for (const char of source) {
    const point = char.codePointAt(0) ?? 0;
    bytes += 1 + Number(point >= 0x80) + Number(point >= 0x800) + Number(point >= 0x10000);
  }
  return bytes;
}

/** A manifest's text read, or the first thing wrong with it, in words for the Hub's build. */
export function readAppManifest(source: string): { readonly ok: true; readonly manifest: AppManifest } | { readonly ok: false; readonly problem: string } {
  if (utf8Length(source) > MAX_MANIFEST_BYTES) {
    return { ok: false, problem: `the manifest is over ${MAX_MANIFEST_BYTES} bytes` };
  }
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    return { ok: false, problem: "the manifest isn't JSON" };
  }
  const read = appManifestSchema.safeParse(json);
  if (!read.success) {
    const issue = read.error.issues[0];
    return { ok: false, problem: `the manifest breaks its format at ${issue?.path.join(".") || "its top"}` };
  }
  const manifest = read.data;
  const names = manifest.tools.map((tool) => tool.name);
  const apis = manifest.uses.map((use) => use.api);
  if (new Set(names).size !== names.length || new Set(apis).size !== apis.length) {
    return { ok: false, problem: "the manifest names a tool or a use twice" };
  }
  for (const tool of manifest.tools) {
    const flags = tool.takes.map((flag) => flag.name);
    if (new Set(flags).size !== flags.length) {
      return { ok: false, problem: `the tool ${tool.name} names a flag twice` };
    }
    if (tool.takes.some((flag) => flag.file === true) && !apis.includes("files")) {
      return { ok: false, problem: `the tool ${tool.name} takes a file but the manifest does not use files` };
    }
  }
  return { ok: true, manifest };
}

/** The most earlier versions an app entry lists (the hub spec, rule 27). */
export const MAX_APP_PAST = 16;

/** One earlier version of an app: its number, and the hashes of the code and the manifest it had. */
export interface AppPast {
  readonly version: number;
  readonly bundle: string;
  readonly manifest: string;
}

const HASH = /^[0-9a-f]{64}$/;

/** One earlier version as the entry gives it, or why it is not one: the version must be a whole number below `above`, and the files two hashes. */
function readPastItem(each: unknown, above: number): AppPast | string {
  const item = typeof each === "object" && each !== null && !Array.isArray(each) ? (each as Record<string, unknown>) : undefined;
  if (item === undefined || Object.keys(item).sort().join() !== "bundle,manifest,version") {
    return "each earlier version is { version, bundle, manifest } and nothing else";
  }
  const { version, bundle, manifest } = item;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version >= above) {
    return "earlier versions are whole numbers, newest first, each below the version after it";
  }
  if (typeof bundle !== "string" || typeof manifest !== "string" || !HASH.test(bundle) || !HASH.test(manifest)) {
    return "an earlier version names its code and its manifest by hash";
  }
  return { version, bundle, manifest };
}

/**
 * An app entry's `past` read (the hub spec, rule 27): up to 16 earlier versions, newest first, each `{ version, bundle, manifest }` with a version below the
 * one before it and below the entry's. Pure, so the Hub's build refuses what a reader would not show and the app reads the same list.
 */
export function readAppPast(
  value: unknown,
  version: number,
): { readonly ok: true; readonly past: AppPast[] } | { readonly ok: false; readonly problem: string } {
  if (value === undefined) {
    return { ok: true, past: [] };
  }
  if (!Array.isArray(value) || value.length > MAX_APP_PAST) {
    return { ok: false, problem: `past is a list of at most ${MAX_APP_PAST} earlier versions` };
  }
  const past: AppPast[] = [];
  let above = version;
  for (const each of value as unknown[]) {
    const read = readPastItem(each, above);
    if (typeof read === "string") {
      return { ok: false, problem: read };
    }
    above = read.version;
    past.push(read);
  }
  return { ok: true, past };
}

/** The abilities of an app's page: the `says` of its tools, each once, in order (the hub spec, rule 17). */
export function abilitiesOfManifest(manifest: AppManifest): string[] {
  return [...new Set(manifest.tools.map((tool) => tool.says))];
}

const USE_WORDS: Readonly<Record<AppUse, string>> = {
  ai: "Sylo's AI",
  task: "Your tasks",
  "journal.write": "Your journal, to add a line",
  "todo.write": "Your to-dos, to add one",
  "memory.propose": "Your Mepedia, to suggest a fact you can keep or drop",
  kv: "Keeps its own saved items in your Drive",
  files: "Keeps its own files in your Drive, reads ones you hand it",
  notify: "Sends you a notice, at most 10 a day",
};

/** What the app can reach, from what its manifest says it uses: the page's `reaches`, so the page can't say less than the manifest allows. */
export function reachesOfManifest(manifest: AppManifest): { readonly what: string; readonly why: string }[] {
  return manifest.uses.map((use) => ({ what: USE_WORDS[use.api], why: use.why }));
}

/** What each Hub tool app asked for when the person added it, by app id (the apps spec, rule 21). */
export type AppGrants = Readonly<Record<string, readonly AppUse[]>>;

/** The version of each Hub tool app that runs for the person, by app id: its manifest and its code, each by hash (the apps spec, rule 21). */
export type AppPins = Readonly<Record<string, { readonly manifest: string; readonly bundle: string }>>;

/** What every app of this kind never does, whatever it asks for: the isolate has no network, no storage and no other data (the apps spec, rule 17). */
export const ISOLATE_NEVER: readonly string[] = ["Reaches a website on its own", "Sees your messages, files or notes", "Keeps anything after it runs"];

/** The uses that leave something that stays after the tool ends: a journal line, a to-do, a suggested fact, the app's own saved items (never in `WRITE_USES`: they write nothing of the person's). */
const KEEPS_USES: readonly AppUse[] = ["journal.write", "todo.write", "memory.propose", "kv", "files"];

/** What the app never does, written from its manifest (the hub spec, rule 27): the same three lines for every app, the last saying what it may keep when it asks to write. */
export function neverOfManifest(manifest: AppManifest): string[] {
  const keeps = manifest.uses.some((use) => KEEPS_USES.includes(use.api));
  // An app that keeps files of its own sees those and the ones you hand it, never the rest of your files: its second line says so.
  const sees = manifest.uses.some((use) => use.api === "files") ? "Sees your messages or notes, or a file you did not hand it" : (ISOLATE_NEVER[1] as string);
  return keeps ? [ISOLATE_NEVER[0] as string, sees, "Keeps anything beyond what it writes where you allowed it"] : [...ISOLATE_NEVER];
}

/** Whether the app asks for anything that writes to the person's account (a task, a journal line, a to-do, a proposed fact); a tool of an app without any only reads (the apps spec, rule 19). */
export function writes(manifest: AppManifest): boolean {
  return manifest.uses.some((use) => WRITE_USES.includes(use.api));
}
