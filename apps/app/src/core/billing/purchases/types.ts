// The app's own purchase interface over the App Store. No store library's type crosses it: purchases.ios.ts maps the iPhone's library into these
// and keeps the library's objects to itself, and every other platform takes purchases.ts, which has no App Store.

/** An App Store product id: the build's application id and an offer's suffix (./product-ids.ts), e.g. "im.sylo.app.staging.plus.monthly". */
export type StoreProductId = string;

export type StoreTier = "plus" | "pro";

export interface StoreProduct {
  readonly id: StoreProductId;
  /** From our own id list (./product-ids.ts), never from the store's words. */
  readonly tier: StoreTier;
  /** The product's display name, in the language of the device's storefront. */
  readonly name: string;
  /** The display price, formatted by the App Store for the storefront: the amount billed each period. */
  readonly price: string;
  readonly period: { readonly unit: "day" | "week" | "month" | "year"; readonly count: number };
}

/** A transaction as the App Store signed it. The app reads only what it routes by; `signed` goes to the backend unread. */
export interface StoreTransaction {
  readonly id: string;
  readonly originalId: string;
  readonly productId: StoreProductId;
  /** The JWS (StoreKit's jwsRepresentation), exactly as given. */
  readonly signed: string;
  /** appAccountToken as a lower-case UUID; undefined when the transaction carries none. */
  readonly accountToken: string | undefined;
}

export type StoreError =
  | "unavailable" // no App Store here: Android, the web, the desktop app, Node; or the connection did not open
  | "cancelled" // the person closed Apple's sheet or its sign-in
  | "network"
  | "not_allowed" // purchases are restricted on this device
  | "product_unavailable" // not sold in this storefront, or not found
  | "unverified" // StoreKit could not verify a transaction on the device
  | "unknown";

export type StoreResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: StoreError };

export type PurchaseResult =
  | { readonly kind: "bought"; readonly transaction: StoreTransaction }
  | { readonly kind: "pending" } // Ask to Buy or another approval: the transaction comes later through `listen`
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly error: Exclude<StoreError, "cancelled"> };

export interface Purchases {
  /** Whether the App Store connection opened; false wherever the null implementation runs. */
  available(): Promise<boolean>;
  /** The products with these ids that the App Store sells in this storefront; an id it does not know is left out (no error says so). */
  products(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreProduct[]>>;
  /** Apple's purchase sheet, with `accountToken` (a UUID) as the purchase's appAccountToken. Never finishes the transaction. */
  purchase(id: StoreProductId, accountToken: string): Promise<PurchaseResult>;
  /** AppStore.sync() (Apple's sign-in prompt), then `entitlements(ids)`. Called only from the person's own tap on Restore purchases. */
  restore(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreTransaction[]>>;
  /** The current entitlements for these ids (subscribed or in a grace period), with no prompt. */
  entitlements(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreTransaction[]>>;
  /** Transaction.updates from now on, then the transactions left unfinished; returns the stop. At most one listener per process. */
  listen(onTransaction: (transaction: StoreTransaction) => void): () => void;
  /** Finishes a transaction this process was handed; false for an id it does not hold. */
  finish(transactionId: string): Promise<boolean>;
  /** Apple's manage-subscriptions sheet; resolves when it closes, with the transactions that changed while it was open. */
  manage(): Promise<StoreResult<readonly StoreTransaction[]>>;
  /** The storefront's country (ISO 3166-1 alpha-3, "USA"); undefined when the App Store gives none. */
  storefront(): Promise<string | undefined>;
}
