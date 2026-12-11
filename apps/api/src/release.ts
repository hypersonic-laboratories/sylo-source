import { readFileSync } from "node:fs";

const COMMIT = /^[0-9a-f]{40}$/;

/**
 * The commit this build was deployed from, as error events' release: the deploy writes it into the upload, and the image keeps it beside
 * main.js. Absent or malformed, as in local runs, there is none.
 */
export function readRelease(file: URL): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8").trim();
  } catch {
    return undefined;
  }
  return COMMIT.test(text) ? text : undefined;
}
