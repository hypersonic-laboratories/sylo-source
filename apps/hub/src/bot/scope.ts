// What a pull request may touch (the hub spec, rule 17; the community layout): one `community/<kind>s/<id>/`, its `entry.json` and files beside it, and one new `v<n>/` folder.
// Decided from the list of changed paths alone, before any byte of the submission is fetched, so a hostile pull request costs one API call. Every name that later becomes a
// path is checked against the same grammar the signer reads with (apps/hub/src/signer/community.ts), so what the bot admits is what the signer can read.

export type Kind = "soul" | "skill" | "app";
export const KIND_OF_FOLDER: Readonly<Record<string, Kind>> = { souls: "soul", skills: "skill", apps: "app" };

export const ID = /^(?=.{1,48}$)[a-z][a-z0-9]*(?:-[a-z0-9]+){0,15}$/u;
export const VERSION = /^v([1-9][0-9]{0,5})$/u;
export const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
export const MAX_DEPTH = 6;
export const MAX_CHANGED_FILES = 200;
export const WITHDRAWN = "community/withdrawn.json";

export interface ChangedFile {
  readonly path: string;
  /** GitHub's word: `added`, `modified`, `removed`, `renamed`, `copied`, `changed`. */
  readonly status: string;
}

export type Refusal = { readonly ok: false; readonly code: "out-of-scope" | "withdrawal"; readonly says: string };

export interface InScope {
  readonly ok: true;
  readonly kind: Kind;
  readonly id: string;
  readonly version: number;
  /** `community/<kind>s/<id>`. */
  readonly entryPath: string;
  /** `community/<kind>s/<id>/v<n>`. */
  readonly versionPath: string;
}

export type Scope = InScope | Refusal;

const refuse = (says: string): Refusal => ({ ok: false, code: "out-of-scope", says });

/** A file name the bot or the signer must never see in a pull request: the bot writes these itself, after the merge. */
export const isBotFile = (name: string): boolean => name === "owners.json" || /^report\./u.test(name);

/** The scope of a pull request from what it changes. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one rule per branch, each its own refusal
export function classify(files: readonly ChangedFile[], truncated = false): Scope {
  if (truncated || files.length > MAX_CHANGED_FILES) {
    return refuse(`it changes more than ${MAX_CHANGED_FILES} files`);
  }
  if (files.length === 0) {
    return refuse("it changes no file");
  }
  if (files.some((file) => file.path === WITHDRAWN)) {
    return files.length === 1 && files[0]?.status === "modified"
      ? { ok: false, code: "withdrawal", says: "a change to the list of withdrawn versions is merged by a maintainer only" }
      : refuse("a change to the list of withdrawn versions is a pull request of its own");
  }
  let target: { kind: Kind; id: string; folder: string } | undefined;
  let version: number | undefined;
  for (const file of files) {
    const parts = file.path.split("/");
    const [root, folder, id, ...rest] = parts;
    const kind = folder === undefined ? undefined : KIND_OF_FOLDER[folder];
    if (root !== "community" || folder === undefined || kind === undefined || id === undefined || !ID.test(id) || rest.length === 0) {
      return refuse("it changes a file outside one entry's folder under community/");
    }
    // A version's files nest at most `MAX_DEPTH` folders below it, as the signer reads them.
    if (parts.some((part) => !SEGMENT.test(part)) || rest.length > MAX_DEPTH + 2) {
      return refuse("it holds a file name outside the allowed characters, or nested too deep");
    }
    if (target !== undefined && (target.kind !== kind || target.id !== id)) {
      return refuse("it changes more than one entry");
    }
    target = { kind, id, folder };
    if (parts.slice(3).some(isBotFile)) {
      return refuse("it changes owners.json or a report, which the bot writes after the merge");
    }
    const first = rest[0] as string;
    if (!VERSION.test(first)) {
      if (rest.length !== 1) {
        return refuse("an entry's own files sit directly in its folder, and its versions in v<n> folders");
      }
      if (file.status !== "added" && file.status !== "modified") {
        return refuse(`${file.status} is not allowed for an entry's own file`);
      }
      continue;
    }
    if (rest.length < 2) {
      return refuse("a version is a folder of files");
    }
    if (file.status !== "added") {
      return refuse("a version is written once: its files are added, never changed, renamed or removed");
    }
    const number = Number(first.slice(1));
    if (version !== undefined && version !== number) {
      return refuse("it adds more than one version");
    }
    version = number;
  }
  if (target === undefined || version === undefined) {
    return refuse("it adds no version folder");
  }
  const entryPath = `community/${target.folder}/${target.id}`;
  return { ok: true, kind: target.kind, id: target.id, version, entryPath, versionPath: `${entryPath}/v${version}` };
}
