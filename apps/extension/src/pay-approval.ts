// The phone's approval of a purchase, checked in the extension itself before it presses anything that pays (the browser-box spec, rule 186; the
// crypto objects spec, rule 155). The cloud passes the approval, the action the phone signed and the account's heads; nothing here takes its word:
// the heads must make a chain of the account the extension paired with that holds the head it pinned then (and the newest it verified since), the
// approval must be one a device of that chain signed with a presence key for exactly this payment request (the merchant's page, the processor
// and its host as the extension saw them itself, the amount the page shows), it must not have run out (its signed `exp`), and an approval that was
// used is refused. The use is kept before anything is pressed.
import type { BundleChain, PaymentRequest, Result, VerifiedApproval } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { PinnedHeads } from "./head-refresh.ts";
import type { LinkStore } from "./link.ts";

/** When this extension's record of approvals began: an approval signed before it is refused, as one it could not have seen used. */
export const SINCE_KEY = "pay.since";
/** The approvals this extension has used (their ids), for as long as they could still be presented. */
export const USES_KEY = "pay.uses";

/** The core's allowance for clocks that differ (crypto objects spec, rule 78): an approval is refused unless it was signed this long after `since`. */
const SKEW_MS = 120_000;
const MAX_USES = 500;

export interface ApprovalInput {
  readonly approval: Uint8Array;
  readonly action: Uint8Array;
  /** The account's heads from its genesis, as the cloud sends them. */
  readonly heads: readonly Uint8Array[];
  readonly request: PaymentRequest;
}

/** Why an approval was refused: the core's code, or one of the extension's own (`not_paired`, `wrong_chain`, `used`, `no_storage`). */
export type ApprovalResult = { readonly ok: true; readonly id: string } | { readonly ok: false; readonly code: string };

export interface ApprovalOptions {
  /** The pinned heads, which check the cloud's chain and open it for the approval. */
  readonly heads: Pick<PinnedHeads, "chain">;
  /** The storage the record of uses is kept in: `chrome.storage.local`. */
  readonly store: LinkStore;
  readonly now?: () => number;
}

/**
 * Checks run one at a time on a store, whichever kind of approval they are for: the record of uses is one record, so two approvals presented at
 * once, a payment's and a sign-in's, cannot both read it before either writes.
 */
const queues = new WeakMap<LinkStore, Promise<unknown>>();

interface Use {
  readonly id: string;
  readonly at: number;
}

/**
 * The record of approvals this extension has used, and the check that keeps each to one use. What an approval must name is the subclass's:
 * `check` runs the core's verification for its kind of approval against the chain the pinned heads open.
 */
export abstract class OneUseApprovals<Input extends { readonly approval: Uint8Array; readonly heads: readonly Uint8Array[] }> {
  readonly #heads: ApprovalOptions["heads"];
  readonly #store: LinkStore;
  readonly #now: () => number;
  constructor(options: ApprovalOptions) {
    this.#heads = options.heads;
    this.#store = options.store;
    this.#now = options.now ?? Date.now;
  }

  /** The core's check of `input` on `chain`, at `now`, for an approval whose record began at `since`. */
  protected abstract check(chain: BundleChain, input: Input, now: number, since: number): Result<VerifiedApproval>;

  /**
   * An approval is about to be offered: the record of approvals begins now if it had not. Its start is set back by the core's allowance, so that the
   * approval of this very request, which the phone signs after the offer, is one signed after the record began.
   */
  async began(): Promise<void> {
    const kept = (await this.#store.get([SINCE_KEY]))[SINCE_KEY];
    if (typeof kept !== "number") {
      await this.#store.set({ [SINCE_KEY]: this.#now() - SKEW_MS });
    }
  }

  verify(input: Input): Promise<ApprovalResult> {
    const run = (queues.get(this.#store) ?? Promise.resolve()).then(() => this.#verify(input));
    queues.set(
      this.#store,
      run.catch(() => undefined),
    );
    return run;
  }

  async #verify(input: Input): Promise<ApprovalResult> {
    const kept = await this.#store.get([SINCE_KEY, USES_KEY]);
    const since = kept[SINCE_KEY];
    if (typeof since !== "number") {
      return { ok: false, code: "no_storage" };
    }
    const now = this.#now();
    const checked = await this.#heads.chain(input.heads, (chain) => this.check(chain, input, now, since));
    if (!checked.ok) {
      return { ok: false, code: checked.code };
    }
    if (!checked.value.ok) {
      return { ok: false, code: checked.value.code };
    }
    const id = encodeBase64url(checked.value.id);
    const uses = usesOf(kept[USES_KEY]);
    if (uses.some((use) => use.id === id)) {
      return { ok: false, code: "used" };
    }
    // Kept before anything acts on it: a press that never happens costs the approval, never the other way about.
    await this.#store.set({ [USES_KEY]: [...uses.slice(-(MAX_USES - 1)), { id, at: now }] });
    return { ok: true, id };
  }
}

/** The phone's approval of a purchase (rule 155): for exactly this payment request, as the extension saw it. */
export class PayApprovals extends OneUseApprovals<ApprovalInput> {
  protected override check(chain: BundleChain, input: ApprovalInput, now: number, since: number): Result<VerifiedApproval> {
    return chain.verifyCardApproval({ approval: input.approval, action: input.action, request: input.request, now, used: 0, since });
  }
}

function usesOf(value: unknown): Use[] {
  return Array.isArray(value)
    ? value.filter((use): use is Use => typeof use === "object" && use !== null && typeof (use as Use).id === "string" && typeof (use as Use).at === "number")
    : [];
}
