// A scripted App Store for the tests of what sits on the purchase interface: what it sells, what each purchase does, what the person already
// holds, what Restore and the manage sheet find, and an update that arrives later. It keeps the interface's promises as the iPhone's does:
// `finish` knows only transactions it handed out, a bought transaction reaches the listener as well as the caller, and one listener at a time.
import type { PurchaseResult, Purchases, StoreProduct, StoreProductId, StoreResult, StoreTier, StoreTransaction } from "./types.ts";

export interface FakeScript {
  available: boolean;
  /** Everything the store sells, or its error: `products(ids)` answers the ones asked for and leaves the rest out, as StoreKit does. */
  products: StoreResult<readonly StoreProduct[]>;
  /** The answers of the next purchases, in turn; once they run out a purchase buys, with a transaction made for it. */
  purchases: PurchaseResult[];
  /** The current entitlements, or the error reading them; `entitlements(ids)` keeps the ones asked for. */
  entitlements: StoreResult<readonly StoreTransaction[]>;
  /** How Restore's sign-in and sync end: `ok` goes on to read the entitlements, an error is Restore's answer. */
  sync: StoreResult<null>;
  /** What the manage sheet changed while it was open, or its error. */
  manage: StoreResult<readonly StoreTransaction[]>;
  storefront: string | undefined;
  /** A bought transaction also reaches the listener, before the purchase returns, as the iPhone's library delivers it. */
  echo: boolean;
}

const ok = <T>(value: T): StoreResult<T> => ({ ok: true, value });

/** A transaction as a test needs one; `signed` is an opaque stand-in, which is all the app ever does with it. */
export function fakeTransaction(fields: Partial<StoreTransaction> & { readonly productId: StoreProductId }): StoreTransaction {
  const id = fields.id ?? "1000";
  return { id, originalId: fields.originalId ?? id, signed: fields.signed ?? `header.payload-${id}.signature`, accountToken: fields.accountToken, ...fields };
}

export function fakeProduct(id: StoreProductId, tier: StoreTier, price = tier === "plus" ? "$22.99" : "$114.99"): StoreProduct {
  return { id, tier, name: tier === "plus" ? "Plus" : "Pro", price, period: { unit: "month", count: 1 } };
}

export class FakePurchases implements Purchases {
  script: FakeScript;
  /** Every purchase asked for, in order. */
  readonly purchased: { readonly id: StoreProductId; readonly accountToken: string }[] = [];
  /** Every `finish` call's id, in order, whether it held the transaction or not. */
  readonly finishCalls: string[] = [];
  /** How many times Restore ran the store's sync, and the manage sheet was opened. */
  readonly opened = { restore: 0, manage: 0 };
  private readonly held = new Map<string, StoreTransaction>();
  private readonly waiting: StoreTransaction[] = [];
  private listener: ((transaction: StoreTransaction) => void) | undefined;
  private made = 0;

  constructor(script: Partial<FakeScript> = {}) {
    this.script = {
      available: true,
      products: ok([]),
      purchases: [],
      entitlements: ok([]),
      sync: ok(null),
      manage: ok([]),
      storefront: "USA",
      echo: true,
      ...script,
    };
  }

  /** Whether a listener is attached now. */
  get listening(): boolean {
    return this.listener !== undefined;
  }

  /** A transaction from StoreKit's updates (an approved Ask to Buy, a renewal): delivered now, or at the next `listen`, as the drain would. */
  emit(transaction: StoreTransaction): void {
    this.held.set(transaction.id, transaction);
    if (this.listener === undefined) {
      this.waiting.push(transaction);
    } else {
      this.listener(transaction);
    }
  }

  available(): Promise<boolean> {
    return Promise.resolve(this.script.available);
  }

  products(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreProduct[]>> {
    const sold = this.script.products;
    return Promise.resolve(sold.ok ? ok(sold.value.filter((product) => ids.includes(product.id))) : sold);
  }

  purchase(id: StoreProductId, accountToken: string): Promise<PurchaseResult> {
    this.purchased.push({ id, accountToken });
    this.made += 1;
    const result = this.script.purchases.shift() ?? {
      kind: "bought",
      transaction: fakeTransaction({ id: `${2000 + this.made}`, productId: id, accountToken: accountToken.toLowerCase() }),
    };
    if (result.kind === "bought") {
      this.held.set(result.transaction.id, result.transaction);
      if (this.script.echo) {
        this.listener?.(result.transaction);
      }
    }
    return Promise.resolve(result);
  }

  restore(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreTransaction[]>> {
    this.opened.restore += 1;
    const synced = this.script.sync;
    return synced.ok ? this.entitlements(ids) : Promise.resolve(synced);
  }

  entitlements(ids: readonly StoreProductId[]): Promise<StoreResult<readonly StoreTransaction[]>> {
    const current = this.script.entitlements;
    return Promise.resolve(current.ok ? ok(this.keep(current.value.filter((transaction) => ids.includes(transaction.productId)))) : current);
  }

  listen(onTransaction: (transaction: StoreTransaction) => void): () => void {
    if (this.listener !== undefined) {
      return () => undefined;
    }
    this.listener = onTransaction;
    for (const transaction of this.waiting.splice(0)) {
      onTransaction(transaction);
    }
    return () => {
      if (this.listener === onTransaction) {
        this.listener = undefined;
      }
    };
  }

  finish(transactionId: string): Promise<boolean> {
    this.finishCalls.push(transactionId);
    return Promise.resolve(this.held.delete(transactionId));
  }

  manage(): Promise<StoreResult<readonly StoreTransaction[]>> {
    this.opened.manage += 1;
    const changed = this.script.manage;
    return Promise.resolve(changed.ok ? ok(this.keep(changed.value)) : changed);
  }

  storefront(): Promise<string | undefined> {
    return Promise.resolve(this.script.storefront);
  }

  /** The transactions this hands out, which `finish` then knows. */
  private keep(transactions: readonly StoreTransaction[]): readonly StoreTransaction[] {
    for (const transaction of transactions) {
      this.held.set(transaction.id, transaction);
    }
    return transactions;
  }
}
