import { posix } from "node:path";

/** A repository path a source file names: from the root, whether its literal went on into a glob, and the line (from 1) it is on. */
export interface NamedPath {
  readonly path: string;
  readonly glob: boolean;
  readonly line: number;
}

/** The top-level folders a literal path from the repository's root is found by, unless the caller names others. */
export const ROOT_FOLDERS: readonly string[] = ["apps", "packages", "docs", "crypto", "tools", "patches", ".github"];

export interface NamedPathOptions {
  /** The top-level folders a literal path from the root starts with. */
  readonly roots?: readonly string[];
  /** Also a path from the root written after an interpolation (`${ROOT}.github/x`, `${root}/docs/x`), and a literal that is a root's name alone. */
  readonly loose?: boolean;
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The repository paths a source file names, from its string literals: relative ones leaving its folder, and ones from a top-level folder; never
 * those on a comment line. A literal can't span lines, so each is found on the line it is written on.
 */
export function namedPaths(file: string, text: string, options: NamedPathOptions = {}): NamedPath[] {
  const roots = (options.roots ?? ROOT_FOLDERS).map(escaped).join("|");
  const literals = [new RegExp(`["'\`]((?:\\.\\.\\/)+[^"'\`$\\s]*|(?:${roots})\\/[^"'\`$\\s]*)`, "g")];
  if (options.loose === true) {
    literals.push(new RegExp(`\\}\\/?((?:${roots})\\/[^"'\`$\\s]*)`, "g"), new RegExp(`["'\`]((?:${roots}))["'\`]`, "g"));
  }
  const found: NamedPath[] = [];
  for (const [at, line] of text.split("\n").entries()) {
    if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) {
      continue;
    }
    for (const [, named = ""] of literals.flatMap((literal) => [...line.matchAll(literal)])) {
      const cut = named.replace(/[*{].*$/, "");
      const path = (named.startsWith("../") ? posix.join(posix.dirname(file), cut) : posix.normalize(cut)).replace(/\/$/, "");
      if (path !== "." && path !== "" && !path.startsWith("..")) {
        found.push({ path, glob: cut !== named, line: at + 1 });
      }
    }
  }
  return found;
}

/** The repository paths a source file names, as `namedPaths` finds them from the default top-level folders, without their lines. */
export function pathsNamed(file: string, text: string): { readonly path: string; readonly glob: boolean }[] {
  return namedPaths(file, text).map(({ path, glob }) => ({ path, glob }));
}
