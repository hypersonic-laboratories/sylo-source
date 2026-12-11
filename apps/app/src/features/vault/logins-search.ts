// Searching the Logins page: over the labels a login is found by, never its password or note (which stay in the crypto core).
import type { VaultCode, VaultLogin } from "./types.ts";

/** The words a login is found by: its site, its account as typed and its title, lowercase. Labels only. */
function wordsOf(login: VaultLogin): string {
  return login.find ?? `${login.site.domain} ${login.account}`.toLowerCase();
}

/** The logins whose labels hold every word of `query`, in the list's order; all of them for an empty query. */
export function loginsMatching(logins: readonly VaultLogin[], query: string): readonly VaultLogin[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return logins;
  }
  return logins.filter((login) => {
    const found = wordsOf(login);
    return words.every((word) => found.includes(word));
  });
}

/** Up to this many logins a delete and an Undo animate the rows: the list draws a window of them, and moving each of thousands is not a beat. */
export const ANIMATE_UP_TO = 200;

/** The codes whose site or account holds every word of `query`, in the list's order; all of them for an empty query. */
export function codesMatching(codes: readonly VaultCode[], query: string): readonly VaultCode[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return codes;
  }
  return codes.filter((code) => {
    const found = `${code.site.domain} ${code.account} ${code.title ?? ""}`.toLowerCase();
    return words.every((word) => found.includes(word));
  });
}

/** Whether a row animates in: only a row added since the list was shown, never one that scrolling brought into the window. */
export function rowEnters(animate: boolean, known: ReadonlySet<string>, id: string): boolean {
  return animate && !known.has(id);
}
