// The account's package blobs at the backend, with the person's backend token (backend API spec, rule 168: `list_packages`, `GET
// /v1/packages`): the ids, sizes and times of the backups a computer that holds your Sylo keeps there (rule 162; the home spec, rules 45 and
// 46). A device reads it to say whether backups are on and when the last one was made, without asking the computer. It takes no intent and
// opens nothing: the ids and times are all it reads. Nothing here logs.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { PagingRefused, readPages } from "../paging.ts";
import type { BackendTarget } from "../recovery/backend.ts";

/** A package blob as `list_packages` answers it: its id (`pkg-…` or `pkf-…`), its size and when it was stored, in ms. */
export interface StoredPackage {
  readonly id: string;
  readonly size: number;
  readonly at: number;
}

/** The listing whole, or why not: the backend's error code, `network` when it couldn't be reached, `unexpected` for another answer. */
export type Listed = { readonly ok: true; readonly stored: readonly StoredPackage[] } | { readonly ok: false; readonly code: string };

const REQUEST_TIMEOUT_MS = 15_000;
/** The backend's own most per page (rule 168). */
const PAGE_LIMIT = 1000;
const CODE = /^[a-z_]{1,40}$/;

async function page(target: BackendTarget, after: string | undefined): Promise<{ readonly status: number; readonly json: unknown } | undefined> {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const query = after === undefined ? `?limit=${PAGE_LIMIT}` : `?after=${encodeURIComponent(after)}&limit=${PAGE_LIMIT}`;
  try {
    const response = await send(`${target.origin}/v1/packages${query}`, {
      method: "GET",
      headers: { authorization: `Bearer ${await target.backendToken()}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { status: response.status, json: await response.json().catch(() => undefined) };
  } catch {
    return undefined;
  }
}

function errorOf(json: unknown): string {
  const error = typeof json === "object" && json !== null ? Reflect.get(json, "error") : undefined;
  return typeof error === "string" && CODE.test(error) ? error : "unexpected";
}

/** The answer to give for a page that could not be had, carried out of `readPages`. */
class Unlisted extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/**
 * Every package blob the backend stores now for the session's account, page by page to the last (rule 168: ids rise, `next` is the last id given).
 * A person with thousands of backups gets all of them; a `next` that does not move on, or comes back, is `unexpected`.
 */
export async function listPackages(target: BackendTarget): Promise<Listed> {
  try {
    const stored = await readPages<StoredPackage, string>(
      async (after) => {
        const answer = await page(target, after);
        if (answer === undefined) {
          throw new Unlisted("network");
        }
        if (answer.status !== 200) {
          throw new Unlisted(errorOf(answer.json));
        }
        const parsed = responseSchemas.list_packages.safeParse(answer.json);
        if (!parsed.success) {
          throw new Unlisted("unexpected");
        }
        const items = parsed.data.stored.map((blob) => ({ id: blob.id, size: blob.size, at: blob.at }));
        return { items, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
      },
      { order: "rising" },
    );
    return { ok: true, stored };
  } catch (error) {
    if (error instanceof Unlisted) {
      return { ok: false, code: error.code };
    }
    if (error instanceof PagingRefused) {
      return { ok: false, code: "unexpected" };
    }
    throw error;
  }
}

/**
 * Backups as this device reads them for Settings: whether its verified chain says the Sylo lives on a computer (crypto objects spec, rule
 * 265; undefined while this device isn't the session's account's), and the listing.
 */
export interface BackupsSource {
  livesAtHome(): Promise<boolean | undefined>;
  packages(): Promise<Listed>;
}
