// No App Store here: Android, the web, the desktop app and Node take this file, and only the iPhone takes purchases.ios.ts, the one file that
// imports the store's library. Metro picks it for an import of "./purchases" without an extension; no .native, .android or .web file may exist.
import type { PurchaseResult, Purchases, StoreResult } from "./types.ts";

const UNAVAILABLE: StoreResult<never> = { ok: false, error: "unavailable" };
const NOT_BOUGHT: PurchaseResult = { kind: "failed", error: "unavailable" };

export const purchases: Purchases = {
  available: () => Promise.resolve(false),
  products: () => Promise.resolve(UNAVAILABLE),
  purchase: () => Promise.resolve(NOT_BOUGHT),
  restore: () => Promise.resolve(UNAVAILABLE),
  entitlements: () => Promise.resolve(UNAVAILABLE),
  listen: () => () => undefined,
  finish: () => Promise.resolve(false),
  manage: () => Promise.resolve(UNAVAILABLE),
  storefront: () => Promise.resolve(undefined),
};
