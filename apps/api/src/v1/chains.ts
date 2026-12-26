// Users' chains held in the core between requests, so each new head is checked alone (rule 21 allows it) and a request proof against the chain
// as held, rather than every request reading and verifying the whole chain again. Chains are public data: holding one holds no person's key.
// The database stays the record: each use checks the held chain against the newest stored head, extends it with any heads stored since, and
// opens it again from the database, pinned to the user's account and newest stored head, on any other difference.
import pg from "pg";
import * as z from "zod";
import type { Core, CoreResult, DecodedHead, HeldChain, Pin } from "../core.ts";

type Queryable = Pick<pg.Pool, "query">;

/** Users whose chains are held at once; the least recently used is dropped past it, or past the byte budget. */
export const HELD_CHAINS = 1_000;

/**
 * What the core may hold for every held chain together, as `chainWeight` counts it: the least recently used is dropped past it. Under a
 * quarter of the memory past which the core replaces its instance (`CORE_LIMITS`), so what the cache keeps never makes it do so.
 */
export const HELD_BYTES = 268_435_456;

/**
 * What a held chain may take of the core's memory, from the bytes of its stored heads. A chain's state is its last head decoded, its heads'
 * ids, and every scope and key any head listed, each of which its heads' bytes hold at least once. Measured with the real core on the costliest
 * chains the caps allow, it took at most 1.92 times its heads' bytes (sixteen devices a head, each new, for 1,000 heads), 1.26 times for 1,024
 * new scopes a head, and about 3 KiB for a ten-head chain: weighed at 2.5 times, and 16 KiB more for each chain.
 */
export function chainWeight(storedBytes: number): number {
  return Math.ceil(2.5 * storedBytes) + 16_384;
}

export interface ChainCacheOptions {
  readonly capacity?: number;
  readonly budget?: number;
  /** The clock the core's memory relief is timed by. */
  readonly now?: () => number;
}

const lastRow = z.strictObject({
  account: z.instanceof(Uint8Array).nullable(),
  seq: z.int().nullable(),
  id: z.instanceof(Uint8Array).nullable(),
  rotated: z.int().nullable(),
});
const headRow = z.strictObject({ head: z.instanceof(Uint8Array) });

interface Newest {
  readonly pin: Pin & { readonly seq: number; readonly head: Uint8Array };
  /** When the backend stored the newest rotation head (rule 201); null for a chain with none. */
  readonly rotatedAt: number | null;
}

/**
 * What a chain's caps count (rules 79 and 200; crypto objects rule 65, step 7), from the newest rotation head, that head included, or from the
 * genesis: its heads, their bytes, and the distinct known keys and scopes they list between them.
 */
export interface ChainCounts {
  readonly heads: number;
  readonly bytes: number;
  readonly keys: number;
  readonly scopes: number;
}

/** A user's chain as stored, held in the core: with what its caps count, and when the backend stored its newest rotation head. */
export interface StoredChain extends HeldChain {
  counts(): ChainCounts;
  /** What `counts` would be with one more head that is no rotation head, the chain left as it is: a plain head's caps before it is taken. */
  countsWith(head: Uint8Array): ChainCounts;
  /** The backend's own clock when it stored the newest rotation head (rule 201); null for a chain no rotation changed. */
  readonly rotatedAt: number | null;
}

// The counts as they grow head by head. A rotation head starts them again (crypto objects rule 338).
class Counted {
  heads = 0;
  bytes = 0;
  readonly keys = new Set<string>();
  readonly scopes = new Set<string>();

  /** The counts with `decoded`, a head that starts no new count, added to them; nothing here changes. */
  with(decoded: Pick<DecodedHead, "keys" | "epochs">, bytes: number): ChainCounts {
    const keys = new Set([...this.keys, ...decoded.keys]);
    const scopes = new Set([...this.scopes, ...decoded.epochs.map((entry) => entry.scope)]);
    return { heads: this.heads + 1, bytes: this.bytes + bytes, keys: keys.size, scopes: scopes.size };
  }

  add(core: Core, head: Uint8Array): void {
    const decoded = core.decodeBundleHead(head);
    if (!decoded.ok) {
      throw new Error("a head the core verified no longer decodes");
    }
    if (decoded.rotation) {
      this.heads = 0;
      this.bytes = 0;
      this.keys.clear();
      this.scopes.clear();
    }
    this.heads += 1;
    this.bytes += head.length;
    for (const key of decoded.keys) {
      this.keys.add(key);
    }
    for (const { scope } of decoded.epochs) {
      this.scopes.add(scope);
    }
  }
}

/** A held chain, the bytes of the stored heads it holds, which weigh it, what its caps count, and whether the cache counts it now. */
interface Entry {
  readonly chain: HeldChain;
  readonly counted: Counted;
  bytes: number;
  kept: boolean;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(b);
}

/** Lets the event loop run what waits, between two heads of a catch-up. */
function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export class ChainCache {
  readonly #core: Core;
  readonly #capacity: number;
  readonly #budget: number;
  readonly #now: () => number;
  // Insertion order is use order: a use moves the user's entry to the end.
  readonly #held = new Map<string, Entry>();
  #weight = 0;
  readonly #busy = new Map<string, Promise<unknown>>();

  constructor(core: Core, options: ChainCacheOptions = {}) {
    this.#core = core;
    this.#capacity = options.capacity ?? HELD_CHAINS;
    this.#budget = options.budget ?? HELD_BYTES;
    this.#now = options.now ?? Date.now;
  }

  /** What the held chains weigh together, by `chainWeight`. */
  get weight(): number {
    return this.#weight;
  }

  /** How many chains are held. */
  get size(): number {
    return this.#held.size;
  }

  /**
   * Runs `use` with the user's chain as stored now (none before a genesis is stored, or the core's refusal of the stored chain), one use per
   * user at a time in this process. `use` may extend the chain with a head it is storing; if storing it then fails, the next use finds the
   * held chain ahead of the database and opens it again. Once no use is running, the core may give its memory back.
   *
   * Given the pool, a use takes its connection before it waits for its turn, never during it: a request in `asUser` waits here holding a connection
   * and the user's row, the rest of the pool can be waiting on that row, and a turn that waited on the pool would hold them all until it gave up.
   */
  async with<T>(db: Queryable, userId: string, use: (chain: CoreResult<{ readonly chain: StoredChain }> | undefined) => Promise<T>): Promise<T> {
    if (!(db instanceof pg.Pool)) {
      return this.#inTurn(db, userId, use);
    }
    const client = await db.connect();
    try {
      return await this.#inTurn(client, userId, use);
    } finally {
      client.release();
    }
  }

  async #inTurn<T>(db: Queryable, userId: string, use: (chain: CoreResult<{ readonly chain: StoredChain }> | undefined) => Promise<T>): Promise<T> {
    const before = this.#busy.get(userId) ?? Promise.resolve();
    const run = before.then(async () => use(await this.#current(db, userId)));
    const settled = run.catch(() => undefined);
    this.#busy.set(userId, settled);
    try {
      return await run;
    } finally {
      if (this.#busy.get(userId) === settled) {
        this.#busy.delete(userId);
      }
      if (this.#busy.size === 0 && this.#core.relieve(this.#now())) {
        // Every held chain died with the instance; each opens again on its next use.
        this.#held.clear();
        this.#weight = 0;
      }
    }
  }

  async #current(db: Queryable, userId: string): Promise<CoreResult<{ readonly chain: StoredChain }> | undefined> {
    const newest = await this.#newest(db, userId);
    // A chain whose core instance was replaced is gone with it, and opened again like one never held.
    const found = this.#take(userId);
    const held = found?.chain.alive === true ? found : undefined;
    if (newest === undefined) {
      held?.chain.drop();
      return undefined;
    }
    let kept: Entry | undefined;
    try {
      kept = held === undefined ? undefined : await this.#catchUp(db, userId, held, newest);
    } catch (error) {
      // Neither kept nor given out: freed here, or the core would hold it for good.
      held?.chain.drop();
      throw error;
    }
    if (kept === undefined) {
      held?.chain.drop();
      const heads = await this.#heads(db, userId, 0);
      const opened = await this.#core.openChain(heads, newest.pin);
      if (!opened.ok) {
        return opened;
      }
      const counted = new Counted();
      try {
        for (const head of heads) {
          counted.add(this.#core, head);
        }
      } catch (error) {
        opened.chain.drop();
        throw error;
      }
      kept = { chain: opened.chain, counted, bytes: heads.reduce((sum, head) => sum + head.length, 0), kept: false };
    }
    this.#keep(userId, kept);
    return { ok: true, chain: this.#weighed(kept, newest.rotatedAt) };
  }

  // The user's account and newest stored head, which pin the chain the cache opens; undefined before a genesis is stored.
  async #newest(db: Queryable, userId: string): Promise<Newest | undefined> {
    const { rows } = await db.query(
      `SELECT u.account, u.chain_rotated AS rotated, h.seq, h.id FROM api.users u
       LEFT JOIN LATERAL (SELECT seq, id FROM api.bundle_heads WHERE user_id = u.id ORDER BY seq DESC LIMIT 1) h ON true WHERE u.id = $1`,
      [userId],
    );
    const row = rows.length === 0 ? undefined : lastRow.parse(rows[0]);
    if (row === undefined || row.seq === null || row.id === null) {
      return undefined;
    }
    if (row.account === null) {
      throw new Error("a user with stored heads has no account");
    }
    return { pin: { account: new Uint8Array(row.account), seq: row.seq, head: new Uint8Array(row.id) }, rotatedAt: row.rotated };
  }

  // The held chain brought to the stored newest head, or undefined when it isn't a prefix of the stored chain or died on the way.
  async #catchUp(db: Queryable, userId: string, held: Entry, newest: Newest): Promise<Entry | undefined> {
    const { chain } = held;
    const { pin } = newest;
    if (!same(chain.account, pin.account) || chain.seq > pin.seq) {
      return undefined;
    }
    if (chain.seq === pin.seq) {
      return same(chain.head, pin.head) ? held : undefined;
    }
    const { rows } = await db.query("SELECT id FROM api.bundle_heads WHERE user_id = $1 AND seq = $2", [userId, chain.seq]);
    const at = rows.length === 0 ? undefined : z.strictObject({ id: z.instanceof(Uint8Array) }).parse(rows[0]);
    if (at === undefined || !same(at.id, chain.head)) {
      return undefined;
    }
    const heads = await this.#heads(db, userId, chain.seq + 1);
    for (const head of heads) {
      if (!chain.alive || !chain.extend(head).ok) {
        return undefined;
      }
      held.bytes += head.length;
      held.counted.add(this.#core, head);
      await turn();
    }
    return chain.alive && same(chain.head, pin.head) ? held : undefined;
  }

  async #heads(db: Queryable, userId: string, from: number): Promise<Uint8Array[]> {
    const { rows } = await db.query("SELECT head FROM api.bundle_heads WHERE user_id = $1 AND seq >= $2 ORDER BY seq", [userId, from]);
    return rows.map((row: unknown) => new Uint8Array(headRow.parse(row).head));
  }

  #take(userId: string): Entry | undefined {
    const entry = this.#held.get(userId);
    if (entry !== undefined) {
      this.#held.delete(userId);
      this.#weight -= chainWeight(entry.bytes);
      entry.kept = false;
    }
    return entry;
  }

  // The chain `use` gets: each head it adds weighs the entry.
  #weighed(entry: Entry, rotatedAt: number | null): StoredChain {
    const cache = this;
    const { chain, counted } = entry;
    return {
      rotatedAt,
      counts: () => ({ heads: counted.heads, bytes: counted.bytes, keys: counted.keys.size, scopes: counted.scopes.size }),
      countsWith(head) {
        const decoded = cache.#core.decodeBundleHead(head);
        if (!decoded.ok) {
          throw new Error("a head counted before it was decoded");
        }
        return counted.with(decoded, head.length);
      },
      get account() {
        return chain.account;
      },
      get seq() {
        return chain.seq;
      },
      get head() {
        return chain.head;
      },
      get alive() {
        return chain.alive;
      },
      extend(head) {
        const extended = chain.extend(head);
        if (extended.ok) {
          cache.#weight += entry.kept ? chainWeight(entry.bytes + head.length) - chainWeight(entry.bytes) : 0;
          entry.bytes += head.length;
          counted.add(cache.#core, head);
        }
        return extended;
      },
      verifyRequestProof: (proof, request, need, now) => chain.verifyRequestProof(proof, request, need, now),
      verifyIntent: (check) => chain.verifyIntent(check),
      verifyActivationRequest: (check) => chain.verifyActivationRequest(check),
      verifyCancel: (cancel, now) => chain.verifyCancel(cancel, now),
      keyDevice: (kid) => chain.keyDevice(kid),
      epochs: () => chain.epochs(),
      links: () => chain.links(),
      trust: () => chain.trust(),
      lineState: () => chain.lineState(),
      verifyOwnCard: (card) => chain.verifyOwnCard(card),
      verifyOwnTalkCard: (card) => chain.verifyOwnTalkCard(card),
      verifyOwnLine: (check) => chain.verifyOwnLine(check),
      home: () => chain.home(),
      homeKey: () => chain.homeKey(),
      leftHome: () => chain.leftHome(),
      backgroundKey: (device) => chain.backgroundKey(device),
      verifyHomeMove: (move, now) => chain.verifyHomeMove(move, now),
      verifyReceipt: (receipt, keyreleasePk) => chain.verifyReceipt(receipt, keyreleasePk),
      sealLogEntry: (event, now) => chain.sealLogEntry(event, now),
      drop: () => chain.drop(),
    };
  }

  #keep(userId: string, entry: Entry): void {
    this.#held.set(userId, entry);
    this.#weight += chainWeight(entry.bytes);
    entry.kept = true;
    for (const [user, oldest] of this.#held) {
      if (this.#held.size <= this.#capacity && this.#weight <= this.#budget) {
        break;
      }
      // Never a chain a use is holding now: that use may still call it.
      if (user !== userId && !this.#busy.has(user)) {
        this.#take(user);
        oldest.chain.drop();
      }
    }
  }
}
