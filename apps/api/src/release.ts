import { readFileSync } from "node:fs";

// A commit, or the release a server's image is built as (a version or a short commit, as its proofs name it): 1 to 64 such characters.
const RELEASE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/**
 * The release this build was deployed from, as error events' release: the deploy writes the commit into the upload, a server's image the release it
 * is built as, and the image keeps it beside main.js. Absent or malformed, as in local runs, there is none.
 */
export function readRelease(file: URL): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch {
    return undefined;
  }
  return RELEASE.test(text) ? text : undefined;
}
