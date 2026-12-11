import { runGit } from "../deploy/changes.ts";

export const WRANGLER_PATH = "apps/edge/wrangler.jsonc";

/** The text of the list whose `[` is just before `open`, up to its closing bracket. A migration list holds tags and class names only, so no string has a bracket. */
function listBody(text: string, open: number): string {
  let depth = 1;
  let at = open;
  for (; at < text.length && depth > 0; at += 1) {
    if (text[at] === "[") {
      depth += 1;
    } else if (text[at] === "]") {
      depth -= 1;
    }
  }
  return text.slice(open, at);
}

/** The tags of each `"migrations": [...]` list in a wrangler.jsonc, in order, one list per place the file has one (the top level and each environment). */
export function migrationTags(text: string): string[][] {
  return [...text.matchAll(/"migrations"\s*:\s*\[/g)].map((start) =>
    [...listBody(text, start.index + start[0].length).matchAll(/"tag"\s*:\s*"([^"]+)"/g)].map((match) => match[1] as string),
  );
}

/** What is wrong with the head's migration tags given the base's: a duplicate tag, or a base list that is not a prefix of the head's (a tag removed, renamed or reordered). */
export function migrationProblems(base: string, head: string): string[] {
  const problems: string[] = [];
  const before = migrationTags(base);
  const after = migrationTags(head);
  if (after.length < before.length) {
    problems.push(`${WRANGLER_PATH} lost a migrations list (${before.length} at the base, ${after.length} at the head)`);
  }
  after.forEach((tags, list) => {
    const seen = new Set<string>();
    for (const tag of tags) {
      if (seen.has(tag)) {
        problems.push(`migrations list ${list + 1} names the tag ${tag} twice`);
      }
      seen.add(tag);
    }
    const old = before[list] ?? [];
    old.forEach((tag, index) => {
      if (tags[index] !== tag) {
        problems.push(`migrations list ${list + 1}: the base's tag ${index + 1} (${tag}) is ${tags[index] ?? "gone"} at the head; tags only append`);
      }
    });
  });
  return problems;
}

/** Reads the file at both commits and lists the problems; a file the base lacks has nothing to preserve. */
export function checkMigrations(base: string, head: string, git = runGit): string[] {
  const at = (rev: string): string => {
    try {
      return git(["show", `${rev}:${WRANGLER_PATH}`]);
    } catch {
      return "";
    }
  };
  return migrationProblems(at(base), at(head));
}
