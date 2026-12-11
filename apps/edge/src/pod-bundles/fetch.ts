// Fetching a bundle from a link (commands spec rule 242; bundle standard rules 29 to 32): through the guarded fetch, so only public http(s) addresses are reached, every redirect
// is checked again, and the body is capped. A GitHub repository or folder address is turned into its archive's address, a link to a file there into the raw file; any other
// address is fetched as it is and must be a zip. What comes back is hostile bytes: the zip reader and the checker decide what they are.

import { openZip, ZipProblem } from "@sylo/bundle/zip";
import { FetchError, type GuardedFetch } from "@sylo/cli/guarded-fetch";
import type { KeptSource } from "./store.ts";

/** The most bytes an install reads: a repository's archive, not only the bundle in it (spec 2.3). */
export const INSTALL_FETCH_BYTES = 4 * 1024 * 1024;

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/u;
const REPO = /^[A-Za-z0-9._-]{1,100}$/u;
const REF = /^[A-Za-z0-9._/-]{1,200}$/u;
const FILE_NAME = /\.(?:sylo|zip)$/iu;

/** Why an install fetch failed, as a code the model is told in fixed words. */
export type FetchFailure = "not_a_link" | "not_found" | "failed" | "too_large" | "not_a_zip" | "blocked";

export class PodFetchFailed extends Error {
  readonly code: FetchFailure;
  constructor(code: FetchFailure, options?: ErrorOptions) {
    super(`pod fetch failed: ${code}`, options);
    this.name = "PodFetchFailed";
    this.code = code;
  }
}

/** What an address means: where to fetch, whether it is a raw file or an archive, the folder in the archive, and the source to keep. */
export interface Target {
  readonly address: string;
  readonly folder?: string;
  readonly source: KeptSource;
}

/** A link to a Hub page: the entry's id, and nothing to fetch (the files are the signed seed's). */
export interface HubTarget {
  readonly hub: string;
}

const ENTRY_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** The entry a Hub page link names (`https://<host on sylo.im>/hub/page?id=<entry>`, the page link a Hub page shares); undefined for any other address. */
export function hubLinkOf(url: URL): HubTarget | undefined {
  const host = url.hostname.toLowerCase();
  const id = url.searchParams.get("id");
  if (
    (host !== "sylo.im" && !host.endsWith(".sylo.im")) ||
    url.pathname.replace(/\/+$/u, "") !== "/hub/page" ||
    id === null ||
    id.length > 48 ||
    !ENTRY_ID.test(id)
  ) {
    return undefined;
  }
  return { hub: id };
}

function safeSegments(path: string): string[] | undefined {
  const parts = path.split("/").filter((part) => part !== "");
  return parts.every((part) => part !== "." && part !== ".." && /^[A-Za-z0-9._ -]{1,100}$/u.test(part)) ? parts : undefined;
}

/**
 * Reads a link: `github.com/<o>/<r>` is the archive of the default branch, `…/tree/<ref>/<path>` the archive of the ref read from the folder `<path>`, `…/blob/<ref>/<path>` and
 * `raw.githubusercontent.com/…` the file itself; anything else is fetched as it is. Undefined for text that is no https address.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one function reads every address form, each a short guard
export function targetOf(link: string): Target | HubTarget | undefined {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return undefined;
  }
  const hub = hubLinkOf(url);
  if (hub !== undefined) {
    return hub;
  }
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter((part) => part !== "");
  if (host === "raw.githubusercontent.com") {
    return { address: url.href, source: { from: "github", url: url.href } };
  }
  if (host !== "github.com" && host !== "www.github.com") {
    return { address: url.href, source: { from: "url", url: url.href } };
  }
  const owner = parts[0];
  const repo = parts[1]?.replace(/\.git$/u, "");
  if (owner === undefined || repo === undefined || !OWNER.test(owner) || !REPO.test(repo)) {
    return undefined;
  }
  const kind = parts[2];
  if (kind === undefined) {
    return { address: `https://codeload.github.com/${owner}/${repo}/zip/HEAD`, source: { from: "github", url: `https://github.com/${owner}/${repo}` } };
  }
  const ref = parts[3];
  const rest = safeSegments(parts.slice(4).join("/"));
  if ((kind !== "tree" && kind !== "blob") || ref === undefined || !REF.test(ref) || rest === undefined) {
    return undefined;
  }
  const page = `https://github.com/${owner}/${repo}/${kind}/${ref}${rest.length === 0 ? "" : `/${rest.join("/")}`}`;
  const source: KeptSource = { from: "github", url: page, ref };
  if (kind === "blob") {
    return rest.length === 0 || !FILE_NAME.test(rest.at(-1) ?? "")
      ? undefined
      : { address: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${rest.join("/")}`, source };
  }
  return { address: `https://codeload.github.com/${owner}/${repo}/zip/${ref}`, ...(rest.length === 0 ? {} : { folder: rest.join("/") }), source };
}

/** The source line a person reads for an item (the grant sheet's wording, spec 2.6). */
export function labelOf(source: KeptSource): string {
  switch (source.from) {
    case "made":
      return "Made by your Sylo";
    case "github":
      return `From ${source.url
        .replace(/^https:\/\//u, "")
        .split("/")
        .slice(0, 3)
        .join("/")}`;
    case "url":
      return `From ${new URL(source.url).hostname}`;
    case "file":
      return "From a file";
    case "hub":
      return "From the Hub";
  }
}

export interface Fetched {
  readonly files: Record<string, Uint8Array>;
  readonly source: KeptSource;
}

/** The bundle's files from a zip's bytes: a `ZipProblem` says which rule a hostile zip breaks. */
export async function filesOfZip(bytes: Uint8Array, folder?: string): Promise<Record<string, Uint8Array>> {
  if (!ZIP_MAGIC.every((byte, at) => bytes[at] === byte)) {
    throw new PodFetchFailed("not_a_zip");
  }
  return openZip(bytes, folder === undefined ? {} : { path: folder });
}

/** Fetches the bundle a link names. Throws `PodFetchFailed`, or a `ZipProblem` for a zip that breaks the standard's reader. */
export async function fetchBundle(link: string, fetch: GuardedFetch, signal: AbortSignal): Promise<Fetched> {
  const target = targetOf(link);
  if (target === undefined || "hub" in target) {
    throw new PodFetchFailed("not_a_link");
  }
  let result: Awaited<ReturnType<GuardedFetch>>;
  try {
    result = await fetch(target.address, { signal, maxBytes: INSTALL_FETCH_BYTES });
  } catch (error) {
    if (error instanceof FetchError) {
      const refused =
        error.code === "host_not_allowed" || error.code === "address_not_allowed" || error.code === "scheme_not_allowed" || error.code === "credentials_in_url";
      throw new PodFetchFailed(refused ? "blocked" : "failed", { cause: error });
    }
    throw error;
  }
  if (result.status === 404) {
    throw new PodFetchFailed("not_found");
  }
  if (result.status !== 200) {
    throw new PodFetchFailed("failed");
  }
  if (result.truncated) {
    throw new PodFetchFailed("too_large");
  }
  const files = await filesOfZip(result.body, target.folder);
  return { files, source: target.source };
}

export { ZipProblem };
