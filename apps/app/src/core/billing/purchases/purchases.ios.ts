// The App Store on the iPhone, through expo-iap's plain functions: the one file that imports the library (tools/src/expo-iap-fence.test.ts), which
// Metro takes over purchases.ts on iOS alone. Nothing here finishes a transaction on its own, and the signed transaction is handed on unread.
// Whatever the library answers is read as unknown and checked field by field: a shape we don't know fails closed, and nothing throws past here.
import {
  fetchProducts,
  finishTransaction,
  getAvailablePurchases,
  getPendingTransactionsIOS,
  getStorefront,
  initConnection,
  type Purchase,
  purchaseUpdatedListener,
  requestPurchase,
  restorePurchases,
  showManageSubscriptionsIOS,
} from "expo-iap";
import { tierOf } from "./product-ids.ts";
import type { PurchaseResult, Purchases, StoreError, StoreProduct, StoreProductId, StoreResult, StoreTransaction } from "./types.ts";

type Fields = Readonly<Record<string, unknown>>;
type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown };
type Unit = StoreProduct["period"]["unit"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A compact JWS: three base64url parts. The library puts the transaction id where StoreKit gave no JWS, which must never be posted as one. */
const JWS = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const COUNTRY = /^[A-Z]{3}$/;
const UNITS: ReadonlySet<string> = new Set<Unit>(["day", "week", "month", "year"]);
/** Ask to Buy and a bank's own check reject the purchase with one of these; the transaction comes later through the updates. */
const PENDING: ReadonlySet<string> = new Set(["deferred-payment", "pending"]);
const UNKNOWN: StoreResult<never> = { ok: false, error: "unknown" };
/** What a call answers while the connection doesn't open, as the library's own calls would before it opened. */
const UNAVAILABLE: StoreResult<never> = { ok: false, error: "unavailable" };

/** The library's objects for the transactions this process was handed, by transaction id: finishing one needs the whole object back. */
const held = new Map<string, Purchase>();
/** The transaction ids `listen` handed on, or a purchase returned: the library emits a bought transaction to the listener as well. */
const forwarded = new Set<string>();
let connecting: Promise<boolean> | undefined;
let listening = false;
/** The listener's way in, while one listens. */
let handTo: ((value: unknown) => void) | undefined;
/** A connection opened and what it left unfinished has not been handed to a listener yet. */
let drainOwed = false;

const fieldsOf = (value: unknown): Fields | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Fields) : undefined);

function text(fields: Fields | undefined, name: string): string | undefined {
  const value = fields?.[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A call's answer or its rejection, a synchronous throw included. */
async function attempt<T>(call: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    return { ok: false, error };
  }
}

/** Our name for the library's error code (its rejections carry it as `code`); a code we don't list, or none, is unknown. */
function storeError(error: unknown): StoreError {
  switch (text(fieldsOf(error), "code")) {
    case "user-cancelled":
      return "cancelled";
    case "network-error":
    case "service-timeout":
      return "network";
    // StoreKit's purchase not allowed (Screen Time, a managed device) and canMakePayments being false both arrive as this.
    case "iap-not-available":
      return "not_allowed";
    case "item-unavailable":
    case "sku-not-found":
      return "product_unavailable";
    case "transaction-validation-failed":
    case "purchase-verification-failed":
      return "unverified";
    case "init-connection":
    case "not-prepared":
    case "connection-closed":
    case "service-disconnected":
    case "billing-unavailable":
    case "feature-not-supported":
      return "unavailable";
    default:
      return "unknown";
  }
}

const failed = (error: unknown): StoreResult<never> => ({ ok: false, error: storeError(error) });

function purchaseFailure(error: unknown): PurchaseResult {
  if (PENDING.has(text(fieldsOf(error), "code") ?? "")) {
    return { kind: "pending" };
  }
  const reason = storeError(error);
  return reason === "cancelled" ? { kind: "cancelled" } : { kind: "failed", error: reason };
}

/** Our transaction from the library's purchase; undefined for a shape we don't know, or one with no JWS to post. */
function toTransaction(value: unknown): StoreTransaction | undefined {
  const fields = fieldsOf(value);
  const id = text(fields, "transactionId");
  const productId = text(fields, "productId");
  const signed = text(fields, "purchaseToken");
  const token = text(fields, "appAccountToken");
  if (id === undefined || productId === undefined || signed === undefined || !JWS.test(signed) || (token !== undefined && !UUID.test(token))) {
    return undefined;
  }
  // The library leaves the original id out when StoreKit's is 0: such a transaction is read as its own original. It hands the account token
  // over upper-cased (Foundation's uuidString) while the JWS holds it lower-cased, as the backend compares it.
  return { id, originalId: text(fields, "originalTransactionIdentifierIOS") ?? id, productId, signed, accountToken: token?.toLowerCase() };
}

/** Maps and keeps the library's object, so `finish` can hand it back. */
function hold(value: unknown): StoreTransaction | undefined {
  const transaction = toTransaction(value);
  if (transaction !== undefined && !held.has(transaction.id)) {
    // `value` passed toTransaction's checks: it is the library's own purchase, kept unchanged for finishTransaction.
    held.set(transaction.id, value as Purchase);
  }
  return transaction;
}

/** The entries of a list the library answered that `keep` takes, mapped and kept; one entry we can't read makes the whole answer unknown. */
function heldList(value: unknown, keep: (transaction: StoreTransaction) => boolean): StoreResult<readonly StoreTransaction[]> {
  if (!Array.isArray(value)) {
    return UNKNOWN;
  }
  const taken: unknown[] = [];
  for (const entry of value as readonly unknown[]) {
    const transaction = toTransaction(entry);
    if (transaction === undefined) {
      return UNKNOWN;
    }
    if (keep(transaction)) {
      taken.push(entry);
    }
  }
  return { ok: true, value: taken.flatMap((entry) => hold(entry) ?? []) };
}

function periodOf(fields: Fields): StoreProduct["period"] | undefined {
  // biome-ignore lint/security/noSecrets: the library's field name, which only looks random to the check.
  const unit = text(fields, "subscriptionPeriodUnitIOS");
  // biome-ignore lint/security/noSecrets: the library's field name, which only looks random to the check.
  const count = Number(text(fields, "subscriptionPeriodNumberIOS"));
  return unit !== undefined && UNITS.has(unit) && Number.isInteger(count) && count > 0 ? { unit: unit as Unit, count } : undefined;
}

/** One of the asked-for subscriptions as the storefront sells it; undefined for anything else, or one missing its name, price or period. */
function toProduct(value: unknown, asked: ReadonlySet<string>): StoreProduct | undefined {
  const fields = fieldsOf(value);
  if (fields === undefined || fields.platform !== "ios" || fields.type !== "subs") {
    return undefined;
  }
  const id = text(fields, "id");
  const tier = id !== undefined && asked.has(id) ? tierOf(id) : undefined;
  const name = text(fields, "displayNameIOS") ?? text(fields, "displayName") ?? text(fields, "title");
  const price = text(fields, "displayPrice");
  const period = periodOf(fields);
  if (id === undefined || tier === undefined || name === undefined || price === undefined || period === undefined) {
    return undefined;
  }
  return { id, tier, name, price, period };
}

/**
 * initConnection, once, before every call that reaches the App Store: a connection that did not open is tried again by the next call, and the one that
 * opens drains what was left unfinished to the listener (now, or as soon as one listens).
 */
function connect(): Promise<boolean> {
  connecting ??= attempt(() => initConnection()).then((answer) => {
    const open = answer.ok && answer.value === true;
    if (open) {
      drainOwed = true;
      void drain();
    } else {
      connecting = undefined;
    }
    return open;
  });
  return connecting;
}

/** What was left unfinished, handed to the listener once per connection that opened: the library's start-up scan keeps it without emitting it. */
async function drain(): Promise<void> {
  const hand = handTo;
  if (!drainOwed || hand === undefined) {
    return;
  }
  drainOwed = false;
  const unfinished = await attempt(() => getPendingTransactionsIOS());
  if (unfinished.ok && Array.isArray(unfinished.value)) {
    for (const entry of unfinished.value as readonly unknown[]) {
      hand(entry);
    }
  }
}

async function products(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreProduct[]>> {
  if (ids.length === 0) {
    return { ok: true, value: [] };
  }
  if (!(await connect())) {
    return UNAVAILABLE;
  }
  const answer = await attempt(() => fetchProducts({ skus: [...ids], type: "subs" }));
  if (!answer.ok) {
    return failed(answer.error);
  }
  const found: unknown = answer.value ?? [];
  if (!Array.isArray(found)) {
    return UNKNOWN;
  }
  // StoreKit leaves out an id it does not sell here, with no error: such an id is simply missing from the answer, as the interface says.
  const asked = new Set(ids);
  return { ok: true, value: found.flatMap((entry: unknown) => toProduct(entry, asked) ?? []) };
}

async function purchase(id: StoreProductId, accountToken: string): Promise<PurchaseResult> {
  // StoreKit takes only a UUID as the account token; the library would refuse anything else after opening nothing.
  if (!UUID.test(accountToken)) {
    return { kind: "failed", error: "unknown" };
  }
  if (!(await connect())) {
    return { kind: "failed", error: "unavailable" };
  }
  const answer = await attempt(() => requestPurchase({ type: "subs", request: { apple: { sku: id, appAccountToken: accountToken } } }));
  if (!answer.ok) {
    return purchaseFailure(answer.error);
  }
  const returned: unknown = answer.value;
  const entries: readonly unknown[] = Array.isArray(returned) ? returned : [returned];
  const bought = entries.find((entry) => toTransaction(entry)?.productId === id);
  const transaction = hold(bought);
  if (transaction === undefined) {
    return { kind: "failed", error: "unknown" };
  }
  // The library emits this transaction to the updates listener too, often before it returns: one sent on already is not sent again, and the
  // caller keeps one per transaction id for the copy that came first.
  forwarded.add(transaction.id);
  return { kind: "bought", transaction };
}

async function entitlements(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreTransaction[]>> {
  if (!(await connect())) {
    return UNAVAILABLE;
  }
  // It throws as a whole when any one entitlement fails StoreKit's verification: that reads as unverified, never as nothing held.
  // biome-ignore lint/style/useNamingConvention: the library's own option.
  const answer = await attempt(() => getAvailablePurchases({ onlyIncludeActiveItemsIOS: true }));
  if (!answer.ok) {
    return failed(answer.error);
  }
  const asked = new Set(ids);
  return heldList(answer.value, (transaction) => asked.has(transaction.productId));
}

async function restore(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreTransaction[]>> {
  if (!(await connect())) {
    return UNAVAILABLE;
  }
  // AppStore.sync(), which may ask the person to sign in: only ever from their tap. The library reads the purchases after it and discards them.
  const synced = await attempt(() => restorePurchases());
  return synced.ok ? entitlements(ids) : failed(synced.error);
}

// Ordering: the updates listener is registered before initConnection, which starts StoreKit's Transaction.updates, so no update is emitted to
// nobody; then the transactions left unfinished are drained (`drain`), on this connection or, if it doesn't open, on the next call's that does. The
// library drops repeats of one transaction id on the listener, but not between the listener and the drain, nor a purchase's own return.
function listen(onTransaction: (transaction: StoreTransaction) => void): () => void {
  if (listening) {
    return () => undefined;
  }
  let stopped = false;
  const hand = (value: unknown): void => {
    if (stopped) {
      return;
    }
    const transaction = hold(value);
    if (transaction !== undefined && !forwarded.has(transaction.id)) {
      forwarded.add(transaction.id);
      onTransaction(transaction);
    }
  };
  let updates: { remove(): void };
  try {
    updates = purchaseUpdatedListener(hand);
  } catch {
    return () => undefined;
  }
  listening = true;
  handTo = hand;
  // a connection that opened before this listener drains now
  void connect().then(drain);
  return () => {
    if (!stopped) {
      stopped = true;
      listening = false;
      handTo = undefined;
      updates.remove();
    }
  };
}

async function finish(transactionId: string): Promise<boolean> {
  const kept = held.get(transactionId);
  if (kept === undefined || !(await connect())) {
    return false;
  }
  const done = await attempt(() => finishTransaction({ purchase: kept, isConsumable: false }));
  if (done.ok) {
    held.delete(transactionId);
  }
  return done.ok;
}

async function manage(): Promise<StoreResult<readonly StoreTransaction[]>> {
  if (!(await connect())) {
    return UNAVAILABLE;
  }
  // The library reads every transaction before and after Apple's sheet and answers those that changed (an upgrade made there among them).
  const answer = await attempt(() => showManageSubscriptionsIOS());
  return answer.ok ? heldList(answer.value, () => true) : failed(answer.error);
}

async function storefront(): Promise<string | undefined> {
  if (!(await connect())) {
    return undefined;
  }
  const answer = await attempt(() => getStorefront());
  const country: unknown = answer.ok ? answer.value : undefined;
  return typeof country === "string" && COUNTRY.test(country) ? country : undefined;
}

export const purchases: Purchases = {
  available: connect,
  products,
  purchase,
  restore,
  entitlements,
  listen,
  finish,
  manage,
  storefront,
};
