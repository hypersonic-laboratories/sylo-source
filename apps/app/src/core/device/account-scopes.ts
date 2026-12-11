// The scopes every account lists an epoch of, made sure of on an account made before one of them was: this device signs one head adding an
// epoch of each scope the bundle lacks, every other member as it was, and stores it with the backend. When another device's head took that
// place first (backend API spec, rule 22's `head_conflict`), it takes the backend's chain and looks again, so two devices doing this at once
// add each scope once, whoever lands first.
import { type BackendTarget, BackendUnreachable, fetchChain, postHead } from "../recovery/backend.ts";
import { type AddedHead, asCode } from "./app-device.ts";

/** What adding the missing scopes needs of the device: the crypto core's work, which the tests can stand in for. */
export interface ScopesDevice {
  missingScopes(): readonly string[];
  headAddingEpochs(scopes: readonly string[]): AddedHead | undefined;
  /** Drops the web entries that lapsed in a head of their own, which this one would be refused without (crypto objects spec, rule 251). */
  dropLapsedAt(target: BackendTarget): Promise<boolean>;
  adoptChain(heads: readonly Uint8Array[]): Promise<boolean>;
}

/**
 * Whether the bundle now lists every scope, and whether this device's head added them, or why not, a content-free code: `head` (the core
 * signed none), `post:<code>` (the backend refused it), `chain:not_adopted` (its chain doesn't extend this device's), `chain:conflict` (other
 * heads kept landing first), `network` or `threw:<class>`.
 */
export type ScopesOutcome = { readonly ok: true; readonly added: boolean } | { readonly ok: false; readonly failure: string };

/** Another device's head landing between a fetch and a post: the backend's chain taken and looked at again, this many times at most. */
const ATTEMPTS = 3;

export async function completeScopes(device: ScopesDevice, target: BackendTarget): Promise<ScopesOutcome> {
  try {
    return await complete(device, target);
  } catch (error) {
    return { ok: false, failure: error instanceof BackendUnreachable ? "network" : asCode(`threw:${error instanceof Error ? error.name : "NonError"}`) };
  }
}

async function complete(device: ScopesDevice, target: BackendTarget): Promise<ScopesOutcome> {
  let added = false;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const missing = device.missingScopes();
    if (missing.length === 0) {
      return { ok: true, added };
    }
    if (!(await device.dropLapsedAt(target))) {
      return { ok: false, failure: "lapsed" };
    }
    const next = device.headAddingEpochs(missing);
    if (next === undefined) {
      return { ok: false, failure: "head" };
    }
    const posted = await postHead(target, next.head);
    if (posted === "stored") {
      await next.keep();
      added = true;
    } else if (posted !== "conflict") {
      return { ok: false, failure: asCode(`post:${posted.refused}`) };
    } else if (!(await device.adoptChain(await fetchChain(target)))) {
      return { ok: false, failure: "chain:not_adopted" };
    }
  }
  return device.missingScopes().length === 0 ? { ok: true, added } : { ok: false, failure: "chain:conflict" };
}
