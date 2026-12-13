// The iPhone's purchases as the Plan screen runs them, each ending in a closed result the screen draws with its own words. The plan always comes from
// the backend (`GET /billing`, or the state it answered a transaction with), never from StoreKit.
import { APPLE_PRODUCT_SUFFIXES, type BillingOffer, type BillingState, type OpenBillingState } from "@sylo/protocol/api/billing";
import type { BillingApi } from "../billing-api.ts";
import type { AppleRefusal, BillingProblem } from "../billing-client.ts";
import type { Purchases, StoreError, StoreProduct, StoreProductId, StoreResult, StoreTransaction } from "../purchases/types.ts";
import type { AppleInbox, Settlement } from "./inbox.ts";

/** What the flows run on: the signed-in account's billing, the process's inbox, the App Store, and this build's product ids. */
export interface AppleDeps {
  readonly api: Pick<BillingApi, "state" | "stateFromApple" | "appleBegin" | "appleTransaction">;
  readonly inbox: Pick<AppleInbox, "add" | "tokenOf" | "answered">;
  readonly purchases: Purchases;
  /** This build's App Store product ids (../purchases/product-ids.ts); none where the build has no application id. */
  readonly ids: readonly StoreProductId[];
}

type StoreFailure = Exclude<StoreError, "cancelled">;

/** How Subscribe (or Switch to Pro) ended. A `state` is the backend's answer to draw; undefined, the screen reads `GET /billing` again. */
export type SubscribeResult =
  | { readonly kind: "bought"; readonly state: BillingState | undefined }
  | { readonly kind: "pending" } // Ask to Buy or a bank's own check: the transaction comes later, on its own
  | { readonly kind: "cancelled" } // the person closed Apple's sheet
  | { readonly kind: "refused"; readonly code: AppleRefusal } // refused for good by the backend, and finished
  | { readonly kind: "later" } // Apple charged and the backend wasn't reached: kept unfinished, and posted again
  | { readonly kind: "failed"; readonly error: StoreFailure } // the App Store's own error
  | { readonly kind: "not-begun"; readonly problem: BillingProblem }; // the backend wouldn't start, and Apple's sheet never opened

/** How Restore purchases ended. */
export type RestoreResult =
  | { readonly kind: "restored"; readonly state: BillingState | undefined } // the backend accepted one found on this Apple account
  | { readonly kind: "nothing" } // this Apple account holds no subscription of ours
  | { readonly kind: "refused"; readonly code: AppleRefusal } // each one found was refused for good (another Sylo account's, or not one taken)
  | { readonly kind: "later" } // the backend wasn't reached
  | { readonly kind: "cancelled" } // the person closed Apple's sign-in
  | { readonly kind: "failed"; readonly error: StoreFailure };

/** How the way back from Apple's manage sheet ended. */
export type ManageResult =
  | { readonly kind: "read"; readonly state: BillingState } // the state once the backend asked Apple again
  | { readonly kind: "unread"; readonly problem: BillingProblem } // that read failed: the screen keeps what it shows
  | { readonly kind: "failed"; readonly error: StoreError }; // the sheet didn't open

/** The products as the App Store sells them here: one or both, none (not sold in this storefront, or ids it doesn't know), or its error. */
export type ProductsRead =
  | { readonly kind: "loaded"; readonly products: readonly StoreProduct[] }
  | { readonly kind: "none" }
  | { readonly kind: "failed"; readonly error: StoreError };

/**
 * Whose Sylo subscription this iPhone's Apple account pays for, as far as it decides what the screen may sell: none; this account's ("own": its token is
 * this account's, or the backend accepted it here); "taken": one this account doesn't hold (its token names another account, the backend refused it as
 * another account's, or its post got no answer yet); "unknown": StoreKit couldn't read them, or whose one is can't be told.
 */
export type AppleHeld = "nothing" | "own" | "taken" | "unknown";

export interface StoreRead {
  /** The storefront's country, three letters ("USA"); undefined when the App Store gives none. */
  readonly storefront: string | undefined;
  readonly products: ProductsRead;
  readonly held: AppleHeld;
}

/** Subscribe (or Switch to Pro): the account's token from the backend, Apple's sheet with it, then the transaction posted under this account. */
export async function subscribe(deps: AppleDeps, offer: BillingOffer): Promise<SubscribeResult> {
  const id = deps.ids.find((candidate) => candidate.endsWith(`.${APPLE_PRODUCT_SUFFIXES[offer]}`));
  if (id === undefined) {
    return { kind: "failed", error: "product_unavailable" };
  }
  const begun = await deps.api.appleBegin(offer);
  if (!begun.ok) {
    return { kind: "not-begun", problem: begun.problem };
  }
  const bought = await deps.purchases.purchase(id, begun.value);
  if (bought.kind !== "bought") {
    return bought;
  }
  // its owner is the account `begin` answered for: if another signed in meanwhile, it waits for this one
  const settled = await deps.inbox.add(bought.transaction, begun.value);
  return settled.kind === "accepted" ? { kind: "bought", state: settled.state } : laterOrRefused(settled);
}

/** Restore purchases: Apple's sign-in and sync, then every subscription found posted under this account, whatever account its own token names. */
export async function restore(deps: AppleDeps): Promise<RestoreResult> {
  const token = await deps.inbox.tokenOf(deps.api);
  if (token === undefined) {
    return { kind: "later" };
  }
  const found = await deps.purchases.restore(deps.ids);
  if (!found.ok) {
    return found.error === "cancelled" ? { kind: "cancelled" } : { kind: "failed", error: found.error };
  }
  if (found.value.length === 0) {
    return { kind: "nothing" };
  }
  const settled = await Promise.all(found.value.map((transaction) => deps.inbox.add(transaction, token)));
  const accepted = settled.find((settlement) => settlement.kind === "accepted");
  if (accepted !== undefined) {
    return { kind: "restored", state: accepted.state };
  }
  return laterOrRefused(settled.find((settlement) => settlement.kind === "waiting") ?? settled[0] ?? { kind: "waiting" });
}

/**
 * Apple's manage sheet, and the way back from it: what changed while it was open goes to the inbox by its own token (an upgrade made there among
 * it), then `GET /billing?apple=fresh` is read once, so a cancel or a downgrade made there shows before Apple's notification is in.
 */
export async function manage(deps: AppleDeps): Promise<ManageResult> {
  const changed = await deps.purchases.manage();
  if (!changed.ok) {
    return { kind: "failed", error: changed.error };
  }
  await Promise.all(changed.value.map((transaction) => deps.inbox.add(transaction)));
  const read = await deps.api.stateFromApple();
  return read.ok ? { kind: "read", state: read.value } : { kind: "unread", problem: read.problem };
}

/**
 * What the App Store says as the Plan screen opens. An entitlement of this account's (or of none's) that the backend doesn't show as its Apple plan is
 * posted again, which recovers a lost post, and the read waits for its answer: until then the screen is still asking, so it never offers Subscribe
 * while the answer may be that this Apple account pays for another Sylo account.
 */
export async function readStore(deps: AppleDeps, state: OpenBillingState): Promise<StoreRead> {
  const [storefront, sold, entitled] = await Promise.all([
    deps.purchases.storefront(),
    deps.purchases.products(deps.ids),
    deps.purchases.entitlements(deps.ids),
  ]);
  return { storefront, products: productsOf(sold), held: await heldOf(deps, state, entitled) };
}

/** The order an Apple account's several entitlements are read in: one that may be another account's outweighs one that is this account's. */
const WEIGHT: readonly AppleHeld[] = ["taken", "unknown", "own"];

async function heldOf(deps: AppleDeps, state: OpenBillingState, entitled: StoreResult<readonly StoreTransaction[]>): Promise<AppleHeld> {
  if (!entitled.ok) {
    return "unknown";
  }
  if (entitled.value.length === 0) {
    return "nothing";
  }
  const token = state.apple?.token;
  if (token === undefined) {
    return "unknown";
  }
  // the backend already shows this account's Apple plan: nothing is posted, and one with no token is this account's only if it was accepted here
  const holdsApple = state.subscription?.source === "apple" || state.subscription?.alsoLive === "apple";
  const each = await Promise.all(entitled.value.map((transaction) => entitlementHeld(deps, token, holdsApple, transaction)));
  return WEIGHT.find((held) => each.includes(held)) ?? "nothing";
}

/** Whose one entitlement is: by its token, else by the backend's answer (asked now unless this account's Apple plan already shows), else not known. */
async function entitlementHeld(deps: AppleDeps, token: string, holdsApple: boolean, transaction: StoreTransaction): Promise<AppleHeld> {
  if (transaction.accountToken !== undefined && transaction.accountToken !== token) {
    return "taken";
  }
  const answer = deps.inbox.answered(token, transaction.id) ?? (holdsApple ? undefined : await deps.inbox.add(transaction, token));
  if (answer === undefined) {
    return transaction.accountToken === token ? "own" : "unknown";
  }
  switch (answer.kind) {
    case "accepted":
      return "own";
    case "waiting":
      return "taken";
    default:
      // refused for good for another reason (not verified, a test purchase): no Sylo account holds it, so it marks nothing
      return answer.code === "apple_other_account" ? "taken" : "nothing";
  }
}

function productsOf(sold: Awaited<ReturnType<Purchases["products"]>>): ProductsRead {
  if (!sold.ok) {
    return { kind: "failed", error: sold.error };
  }
  return sold.value.length === 0 ? { kind: "none" } : { kind: "loaded", products: sold.value };
}

function laterOrRefused(settlement: Settlement): { readonly kind: "later" } | { readonly kind: "refused"; readonly code: AppleRefusal } {
  return settlement.kind === "refused" ? { kind: "refused", code: settlement.code } : { kind: "later" };
}
