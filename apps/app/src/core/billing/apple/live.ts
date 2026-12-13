// The iPhone's purchases as the app runs them: the process's one inbox, over the platform's App Store (purchases.ts, which has none, off the iPhone),
// and what the Plan screen's flows run on for the signed-in session's billing. The session owner starts the inbox and attaches each account to it.
import { ownApplicationId } from "../../config/build-identity.ts";
import type { BillingApi } from "../billing-api.ts";
import { storeProductIds } from "../purchases/product-ids.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes purchases.ios.ts on iPhone and purchases.ts elsewhere.
import { purchases } from "../purchases/purchases";
import type { AppleDeps } from "./apple-billing.ts";
import { AppleInbox } from "./inbox.ts";

export const appleInbox = new AppleInbox(purchases);

/** The flows' parts for this session's billing (`useSession((s) => s.billing)`), the account the inbox has attached. */
export function appleDeps(api: BillingApi): AppleDeps {
  return { api, inbox: appleInbox, purchases, ids: storeProductIds(ownApplicationId()) };
}
