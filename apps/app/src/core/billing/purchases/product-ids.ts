// The App Store products a build sells: its own application id, a dot and the offer's suffix ("im.sylo.app.plus.monthly"), so each build has
// products of its own, and the backend checks a transaction's product against its bundle id with the same suffixes, from the protocol's one list.
import { APPLE_PRODUCT_SUFFIXES, BILLING_OFFERS, type BillingOffer } from "@sylo/protocol/api/billing";
import type { StoreProductId, StoreTier } from "./types.ts";

const TIERS = { plus_month: "plus", pro_month: "pro" } as const satisfies Record<BillingOffer, StoreTier>;

/** This build's product ids, one per offer; none where the build has no application id (the web, the desktop app, a test). */
export function storeProductIds(applicationId: string | undefined): readonly StoreProductId[] {
  if (applicationId === undefined || applicationId === "") {
    return [];
  }
  return BILLING_OFFERS.map((offer) => `${applicationId}.${APPLE_PRODUCT_SUFFIXES[offer]}`);
}

/** The tier a product id sells, read from its suffix alone; undefined for an id that is none of ours. */
export function tierOf(id: StoreProductId): StoreTier | undefined {
  const offer = BILLING_OFFERS.find(
    (candidate) => id.endsWith(`.${APPLE_PRODUCT_SUFFIXES[candidate]}`) && id.length > APPLE_PRODUCT_SUFFIXES[candidate].length + 1,
  );
  return offer === undefined ? undefined : TIERS[offer];
}
