// Which of a person's session folders a text names: shared by the edge's lane matching and the loop's intake, so both read "the billing page" the same way.

/** Folder names too generic to say which work an ask is about. */
const GENERIC_FOLDERS = ["src", "app", "apps", "web", "code", "dev", "developer", "projects", "repos", "work", "home", "tmp"] as const;

/** The last segment of a folder, when it is long enough and specific enough to name work. */
export function folderName(folder: string): string | undefined {
  const segment = folder.replace(/\/+$/u, "").split("/").at(-1) ?? "";
  return Array.from(segment).length >= 4 && !(GENERIC_FOLDERS as readonly string[]).includes(segment.toLowerCase()) ? segment : undefined;
}

/** Whether `word` is a whole word of `text`, ignoring case: not part of a longer name. */
export function hasWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped}(?![\\p{L}\\p{N}_-])`, "iu").test(text);
}

/** Folder parts too generic to say which work an ask is about; a part that is only digits is dropped too. `tests` is not among them. */
const GENERIC_PARTS: readonly string[] = Object.freeze(["test", "tmp", "scratch", "wip", "new", "old", "copy"]);

/** A last folder part that says what kind of thing the folder holds, not which one. */
const KIND_PARTS: readonly string[] = Object.freeze(["site", "page", "app"]);

/** A word without its trailing s, lower case, so "prices" and "price" meet. */
const stem = (word: string): string => word.toLowerCase().replace(/s$/u, "");

/**
 * Whether every part of a folder's name that is not generic is a word of `text` (case and a trailing s ignored). At least one remaining part must say which work
 * it is (four or more characters, not a generic folder name): `my-app` is no session's name in "open my app".
 */
export function hasParts(text: string, name: string): boolean {
  const all = name.split(/[-_.]+/u).filter((part) => part !== "" && !GENERIC_PARTS.includes(part.toLowerCase()) && !/^\d+$/u.test(part));
  // A trailing kind part ("-site") is not a word people say of a session, but cannot be the only part matched.
  const last = all.at(-1)?.toLowerCase();
  const parts = all.length > 1 && last !== undefined && KIND_PARTS.includes(last) ? all.slice(0, -1) : all;
  if (!parts.some((part) => folderName(part) !== undefined)) {
    return false;
  }
  const words = new Set((text.match(/[\p{L}\p{N}]+/gu) ?? []).map(stem));
  return parts.every((part) => words.has(stem(part)));
}
