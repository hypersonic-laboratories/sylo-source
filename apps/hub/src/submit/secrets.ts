// The secrets scan of a submission: the key and token rules of the mirror scan over every text file. The mirror scan's
// other rules (an email, an IP, a private host, a path) are about a public folder of first-party text and are left out: a third party's app may name an address.
// A second pass by gitleaks's rules runs in the check image (its binary is pinned by digest there); this one needs no binary and runs everywhere.

import { scan } from "../mirror-scan.ts";
import type { CheckFinding } from "./types.ts";

/** The mirror-scan rules that mean a credential. A finding of any other rule is not a secrets finding. */
const SECRET_RULES: ReadonlySet<string> = new Set([
  "a private key",
  "a token or API key",
  "a long mixed-case secret",
  "a credential in an address",
  "a bearer or basic credential",
  "a secret assigned to a name",
]);

/** A file with a NUL byte in its first 8 KiB is binary (a picture): the rules read text. Everything else is scanned, whatever its name says it is. */
const isBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, 8192).includes(0);

/**
 * A secret in any text file of the submission: the layout's and, in `strays`, the files a zip or a folder holds outside the layout (a `.env`, a `notes.txt`): those
 * are never stored, but the Hub's report must not call a submission clean that carries a key. The finding names the path, the line and the rule, never the text.
 */
export function secretFindings(files: Readonly<Record<string, Uint8Array>>, strays: Readonly<Record<string, Uint8Array>> = {}): CheckFinding[] {
  const all = Object.entries({ ...strays, ...files }).filter(([, bytes]) => !isBinary(bytes));
  // The mirror scan reads a file by its extension; each file is handed over as a `.txt` under a number, and the path is put back.
  const text = new Map(all.map(([, bytes], index): [string, Uint8Array] => [`${index}.txt`, bytes]));
  return scan(text)
    .filter((each) => SECRET_RULES.has(each.rule))
    .map((each): CheckFinding => ({ check: "secrets", rule: each.rule, path: all[Number.parseInt(each.path, 10)]?.[0] ?? "", line: each.line, excerpt: "" }));
}
