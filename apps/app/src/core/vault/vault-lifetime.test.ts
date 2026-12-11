// The copy has a lifetime, owned by one vault instance, and the shelf never gets a cursor ahead of the records it holds. Checked at the edges the review of
// #2065 found: a vault disposed mid-read (R2-C, R2-D), a copy closed with flushes queued, a slot that did not open, a pass whose cursor was voided under
// way, growth, shrinkage and relaunch with a kill at every pause (R2-A), and a write that gives the thread back in stretches (S5).
import { describe, expect, it, vi } from "vitest";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import type { VaultKeys } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { type FakeAccount, type FakeVaultBackend, fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { type CopiedRecord, openVaultCopy, sealedVaultCopy, type VaultCopy } from "./vault-copy.ts";
import { VaultCore } from "./vault-core.ts";

vi.setConfig({ testTimeout: 120_000 });
const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);

interface TestShelf extends CacheShelf {
  readonly bytes: Map<string, Uint8Array>;
  readonly texts: Map<string, string>;
  refuse: number;
  writes: number;
  clone(): TestShelf;
}
function shelf(from?: TestShelf): TestShelf {
  const bytes = new Map<string, Uint8Array>(from?.bytes);
  const texts = new Map<string, string>(from?.texts);
  const made: TestShelf = {
    bytes,
    texts,
    refuse: 0,
    writes: 0,
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => {
      if (made.refuse > 0 && key.startsWith("s:")) {
        made.refuse -= 1;
        throw new Error("storage full");
      }
      made.writes += 1;
      bytes.set(key, value);
    },
    getText: (key) => texts.get(key),
    setText: (key, value) => void texts.set(key, value),
    remove: (key) => void bytes.delete(key),
    clear: () => {
      bytes.clear();
      texts.clear();
    },
    clone: () => shelf(made),
  };
  return made;
}
// binds each envelope to its slot, as the device seal does: one slot's bytes never open as another's
const enc = new TextEncoder();
const sealer: CacheSealer = {
  owner: "account.device",
  seal: (slot, plain) => {
    const tag = enc.encode(`${slot}|`);
    const out = new Uint8Array(tag.length + plain.length);
    out.set(tag);
    out.set(plain, tag.length);
    return out;
  },
  open: (slot, envelope) => {
    const tag = enc.encode(`${slot}|`);
    for (let i = 0; i < tag.length; i += 1) {
      if (envelope[i] !== tag[i]) {
        return undefined;
      }
    }
    return envelope.slice(tag.length);
  },
};

const ALPHABET = `${Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).join("")}${Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i)).join("")}0123456789-_`;
const rec = (id: string, version: number): CopiedRecord => ({ kind: "login", id, version, envelope: new Uint8Array([version & 255, (version >> 8) & 255, 7]) });

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** Every id on the shelf as a relaunch reads it, with its version; a duplicate id across slots is reported. */
function shelfState(at: TestShelf): { cursor: number | undefined; held: Map<string, number>; dups: string[] } {
  const found = sealedVaultCopy(at.clone(), sealer);
  const held = new Map<string, number>();
  const dups: string[] = [];
  const slots = found.slots();
  const read = slots.map((slot) => found.readSlot(slot));
  for (const records of read) {
    for (const each of records ?? []) {
      if (held.has(each.id) && held.get(each.id) !== each.version) {
        dups.push(each.id);
      }
      held.set(each.id, each.version);
    }
  }
  // reading may drop an unreadable slot, which unsets the cursor: the relaunch sees the cursor after the reads
  return { cursor: found.cursor(), held, dups };
}

/**
 * The vault as the model knows it: live records and versions, the cursor each sync ends at, the state each cursor covers, and when each id last
 * changed. The rule a relaunch relies on: for a shelf with cursor C, every id that did not change after C is on the shelf exactly as it was at C
 * (absent if absent), so the feed from C brings everything else.
 */
class World {
  readonly live = new Map<string, number>();
  readonly at = new Map<number, Map<string, number>>();
  readonly lastChange = new Map<string, number>();
  cursor = 0;
  /** A record that would not open was dropped from the copy: no cursor is said until a listing has put every record back. */
  needsWhole = false as boolean;
  readonly next: () => number;
  copy: VaultCopy;
  readonly seed: number;
  failures: string[] = [];
  constructor(seed: number, copy: VaultCopy) {
    this.seed = seed;
    this.next = rng(seed);
    this.copy = copy;
    this.at.set(0, new Map());
  }
  pick(n: number): number {
    return Math.floor(this.next() * n);
  }
  id(): string {
    return `${ALPHABET[this.pick(64)]}${ALPHABET[this.pick(64)]}${this.pick(1e9).toString(36)}`;
  }
  /** A run of changes, then the cursor that covers them. grow: the odds of a put rather than a delete. */
  mutate(ops: number, grow: number): void {
    for (let n = 0; n < ops; n += 1) {
      const r = this.next();
      if (this.live.size > 0 && r > grow) {
        const ids = [...this.live.keys()];
        const gone = ids[this.pick(ids.length)] as string;
        this.live.delete(gone);
        this.copy.remove(gone);
        this.lastChange.set(gone, this.cursor + 1);
      } else if (this.live.size > 0 && r < grow * 0.25) {
        // an edit: a new version of a record already there
        const ids = [...this.live.keys()];
        const edited = ids[this.pick(ids.length)] as string;
        const version = (this.live.get(edited) ?? 0) + 1;
        this.live.set(edited, version);
        this.copy.put(rec(edited, version));
        this.lastChange.set(edited, this.cursor + 1);
      } else {
        const made = this.id();
        this.live.set(made, 1);
        this.copy.put(rec(made, 1));
        this.lastChange.set(made, this.cursor + 1);
      }
    }
    this.cursor += 1;
    this.at.set(this.cursor, new Map(this.live));
    this.copy.setCursor(this.needsWhole ? undefined : this.cursor);
  }
  check(where: TestShelf, label: string): void {
    const { cursor, held, dups } = shelfState(where);
    if (dups.length > 0) {
      this.failures.push(`${label}: duplicate ids with differing versions across slots: ${dups.slice(0, 3)}`);
    }
    if (cursor === undefined) {
      return;
    }
    const state = this.at.get(cursor);
    if (state === undefined) {
      this.failures.push(`${label}: cursor ${cursor} the vault never set`);
      return;
    }
    const ids = new Set([...state.keys(), ...held.keys()]);
    for (const id of ids) {
      if ((this.lastChange.get(id) ?? 0) > cursor) {
        continue;
      }
      if (state.get(id) !== held.get(id)) {
        this.failures.push(
          `${label}: cursor ${cursor}, id ${id} unchanged since, vault had ${state.get(id) ?? "none"} but shelf has ${held.get(id) ?? "none"}`,
        );
        if (this.failures.length > 5) {
          throw new Error(this.failures.join("\n"));
        }
      }
    }
  }
  /** The feed: every id changed after `from`, as it is now. */
  private feed(copy: VaultCopy, from: number): void {
    for (const [id, when] of this.lastChange) {
      const version = this.live.get(id);
      if (when > from && version === undefined) {
        copy.remove(id);
      } else if (when > from && version !== undefined) {
        copy.put(rec(id, version));
      }
    }
  }
  /** A listing: every record there is, and none that is gone. */
  private listing(copy: VaultCopy, held: Map<string, number>): void {
    for (const [id, version] of this.live) {
      if (held.get(id) !== version) {
        copy.put(rec(id, version));
      }
    }
    for (const id of held.keys()) {
      if (!this.live.has(id)) {
        copy.remove(id);
      }
    }
  }
  /** A relaunch from what `where` holds: a new copy on a copy of the shelf, read whole, then brought level as the vault would (feed or listing). */
  relaunch(where: TestShelf): TestShelf {
    const next = where.clone();
    const copy = sealedVaultCopy(next, sealer);
    const held = new Map<string, number>();
    for (const slot of copy.slots()) {
      for (const each of copy.readSlot(slot) ?? []) {
        held.set(each.id, each.version);
      }
    }
    const from = copy.cursor();
    if (from !== undefined) {
      this.feed(copy, from);
    } else {
      this.listing(copy, held);
    }
    // no cursor from the shelf is a listing, which is whole
    copy.setCursor(this.cursor, from === undefined);
    this.needsWhole = false;
    this.copy = copy;
    return next;
  }
}

async function churn(seed: number): Promise<string[]> {
  let kept = shelf();
  const world = new World(seed, sealedVaultCopy(kept, sealer));
  // grow past several cuts, then shrink back down past several, with kills, refusals, a flush cut short, and relaunches between
  const plan: [number, number][] = [
    ...Array.from({ length: 10 }, () => [300, 0.95] as [number, number]),
    ...Array.from({ length: 10 }, () => [320, 0.03] as [number, number]),
    ...Array.from({ length: 4 }, () => [60, 0.6] as [number, number]),
  ];
  let round = 0;
  for (const [ops, grow] of plan) {
    round += 1;
    world.mutate(1 + world.pick(ops), grow);
    if (world.next() < 0.3) {
      kept.refuse = 1 + world.pick(4);
    }
    const shelfNow = kept;
    const pending: Promise<void>[] = [];
    const clock = { now: 0 };
    const pace = { budgetMs: 2, clock: () => (clock.now += 1) };
    const pauser = (tag: string) => async () => {
      const actions: [number, () => void][] = [
        [0.3, () => world.check(shelfNow, `seed ${seed} round ${round} ${tag} pause`)],
        [0.3, () => world.mutate(1 + world.pick(30), grow)],
        // the app hidden mid-write: a takeover that is itself sliced
        [0.05, () => void pending.push(world.copy.flushNow(pauser("flushNow"), pace))],
        // the timer queues another flush behind
        [0.05, () => void pending.push(world.copy.flush(pauser("queued"), pace))],
        // a cursor said to be of no known point mid-write
        [0.1, () => world.copy.setCursor(undefined)],
        // a record that would not open: the vault forgets it, the copy drops it, and no cursor is said until a whole listing
        [0.08, () => forget()],
      ];
      for (const [odds, act] of actions) {
        if (world.next() < odds) {
          act();
        }
      }
      await Promise.resolve();
    };
    const forget = () => {
      if (world.live.size > 0) {
        const ids = [...world.live.keys()];
        world.copy.remove(ids[world.pick(ids.length)] as string);
        world.copy.setCursor(undefined);
        world.needsWhole = true;
      }
    };
    await world.copy.flush(pauser("flush"), pace);
    for (let n = 0; n < pending.length; n += 1) {
      await pending[n];
    }
    if (world.needsWhole) {
      // the next read lists the Vault whole: every record put again, then the cursor with whole
      for (const [id, version] of world.live) {
        world.copy.put(rec(id, version));
      }
      world.needsWhole = false;
      world.copy.setCursor(world.cursor, true);
    }
    world.check(kept, `seed ${seed} round ${round} end`);
    if (world.next() < 0.35) {
      kept = world.relaunch(kept);
      world.check(kept, `seed ${seed} round ${round} relaunched`);
    }
  }
  kept.refuse = 0;
  await world.copy.flushNow();
  await world.copy.flush(async () => undefined);
  const end = shelfState(kept);
  if (end.cursor !== world.cursor) {
    world.failures.push(`seed ${seed}: final cursor ${end.cursor} not ${world.cursor}`);
  }
  if (end.held.size !== world.live.size || [...world.live].some(([id, v]) => end.held.get(id) !== v)) {
    world.failures.push(`seed ${seed}: final shelf ${end.held.size} records, vault ${world.live.size}`);
  }
  return world.failures;
}

describe("R2-A: the shelf's cursor, through growth and shrinkage, kills at every pause, refusals, unopened records, flushes cut short and relaunches", () => {
  it("never claims a deleted record, a stale version or a missing one (30 seeds)", async () => {
    const all: string[] = [];
    for (let seed = 1; seed <= 30; seed += 1) {
      all.push(...(await churn(seed * 7919)));
    }
    expect(all.slice(0, 10)).toEqual([]);
  });
});

function fill(account: FakeAccount, backend: FakeVaultBackend, count: number, from = 0): string[] {
  const keys = fakeVaultKeys(account);
  const ids: string[] = [];
  for (let at = from; at < from + count; at += 1) {
    const sealed = keys.sealVault({
      id: null,
      version: 1,
      contents: { kind: "login", origins: [`https://site${at}.example.test`], username: `u${at}@example.test`, password: `p${at}` },
      now: NOW,
    });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    backend.records.set(`login ${sealed.id}`, { version: 1, envelope: sealed.envelope });
    ids.push(sealed.id);
  }
  return ids;
}

function core(backend: FakeVaultBackend, keys: VaultKeys, copy?: VaultCopy, pause: () => Promise<void> = async () => undefined, budgetMs = 1) {
  return new VaultCore({
    keys: async () => keys,
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => NOW,
    ...(copy === undefined ? {} : { copy: async () => copy }),
    slice: { budgetMs, clock: () => performance.now(), pause },
  });
}

/** A copy that tells what it was asked after `after()` says so. */
function spy(inner: VaultCopy, after: () => boolean): VaultCopy & { late: string[] } {
  const late: string[] = [];
  const note = (what: string) => {
    if (after()) {
      late.push(what);
    }
  };
  return {
    late,
    slots: () => inner.slots(),
    readSlot: (slot) => inner.readSlot(slot),
    cursor: () => inner.cursor(),
    put: (record) => {
      note(`put ${record.id}`);
      inner.put(record);
    },
    remove: (id) => {
      note(`remove ${id}`);
      inner.remove(id);
    },
    setCursor: (cursor, whole) => {
      note(`setCursor ${cursor}`);
      inner.setCursor(cursor, whole);
    },
    flush: (pause, pace) => {
      note("flush");
      return inner.flush(pause, pace);
    },
    flushNow: (pause, pace) => {
      note("flushNow");
      return inner.flushNow(pause, pace);
    },
    close: (pause, pace) => inner.close(pause, pace),
    released: inner.released,
    wipe: () => inner.wipe(),
  };
}

describe("R2-C: a vault disposed mid-read leaves its copy alone", () => {
  it.each([2, 4, 8, 16])("no put, remove or cursor reaches the copy after dispose (disposed at pause %i)", async (at) => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 1200);
    const kept = shelf();
    let disposed = false;
    const copy = spy(sealedVaultCopy(kept, sealer), () => disposed);
    let pauses = 0;
    let puts = 0;
    const counting: VaultCopy = {
      ...copy,
      put: (record) => {
        puts += 1;
        copy.put(record);
      },
    };
    const vault: VaultCore = core(
      backend,
      keys,
      counting,
      async () => {
        pauses += 1;
        if (pauses === at) {
          vault.dispose();
          disposed = true;
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
      0,
    );
    await vault.refresh();
    expect(puts).toBeGreaterThan(0);
    expect(disposed).toBe(true);
    expect(copy.late.filter((what) => what.startsWith("put")).length).toBe(0);
    expect(copy.late.filter((what) => what.startsWith("setCursor") && what !== "setCursor undefined")).toEqual([]);
  });
});

describe("R2-D: a cursor set after dispose never reaches the shelf without its records", () => {
  it("a feed read cut by dispose, then a flush the timer had queued before it", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 50);
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    let pauses = 0;
    let disposeAt = Number.POSITIVE_INFINITY;
    const a: VaultCore = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => NOW,
      copy: async () => copy,
      slice: {
        budgetMs: 0,
        clock: () => performance.now(),
        pause: async () => {
          pauses += 1;
          if (pauses === disposeAt) {
            a.dispose();
          }
          await new Promise((resolve) => setTimeout(resolve, 0));
        },
      },
    });
    await a.refresh();
    await copy.flushNow();
    expect(sealedVaultCopy(kept.clone(), sealer).cursor()).toBeDefined();
    // 40 logins added on another device: the next read is the change feed
    const other = core(backend, keys);
    await other.refresh();
    for (let n = 0; n < 40; n += 1) {
      const added = await other.addLogin({ site: `late${n}.example.test` }, { username: `me${n}@example.test`, password: `s3cret-pass-${n}` });
      expect(added.ok).toBe(true);
    }
    // a timer flush under way (paused between slots) and another queued behind it, as a long write and a second timer leave them
    const slot = copy.slots()[0] as string;
    const again = (copy.readSlot(slot) ?? [])[0] as CopiedRecord;
    copy.put(again);
    copy.put({ ...again });
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f1 = copy.flush(() => blocked);
    await Promise.resolve();
    await Promise.resolve();
    copy.put({ ...again });
    const f2 = copy.flush(async () => undefined);
    disposeAt = pauses + 3;
    await a.refresh();
    release();
    await f1;
    await f2;
    await copy.released;
    // the next launch, from what is on the shelf: the cursor on it is the one the shelf's records are as new as, so the feed brings the other 40
    const b = core(backend, keys, sealedVaultCopy(kept.clone(), sealer));
    await b.refresh();
    expect(b.getSnapshot().status).toBe("ready");
    expect(b.getSnapshot().logins).toHaveLength(90);
  });
});

/** `n` ids spread evenly over the slots (their first characters cycle through all sixty-four). */
const spread = (n: number): string[] => Array.from({ length: n }, (_, at) => `${ALPHABET[at % 64]}${ALPHABET[(at * 7) % 64]}x${at}`);
const tick = async (times = 3) => {
  for (let at = 0; at < times; at += 1) {
    await Promise.resolve();
  }
};
/** The key of a slot of the copy on `at` (its sealed bytes start with the slot's name, as the test seal writes them). */
function keyOfSlot(at: TestShelf, slot: string): string {
  for (const [key, value] of at.bytes) {
    if (new TextDecoder().decode(value.slice(0, slot.length + 1)) === `${slot}|`) {
      return key;
    }
  }
  throw new Error(`no slot ${slot}`);
}

describe("a copy's lifetime belongs to the vault that closes it", () => {
  it("writes what it held once, drops the flushes queued behind, and takes nothing after", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(300)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(4);
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = copy.flush(() => blocked);
    await tick();
    copy.put(rec("Zlate", 1));
    copy.setCursor(9);
    const queued = copy.flush(async () => undefined);
    const closed = copy.close();
    // everything asked after the close began is refused, whatever it is
    copy.put(rec("Zlater", 1));
    copy.remove("Zlate");
    copy.setCursor(11);
    const after = copy.flush(async () => undefined);
    release();
    await Promise.all([first, queued, closed, after, copy.released]);
    const writes = kept.writes;
    copy.put(rec("Zlatest", 1));
    copy.setCursor(12);
    await copy.flush(async () => undefined);
    await copy.flushNow();
    await copy.close();
    expect(kept.writes).toBe(writes);
    const end = shelfState(kept);
    expect(end.cursor).toBe(9);
    expect(end.held.size).toBe(301);
    expect(end.held.has("Zlate")).toBe(true);
    expect(end.held.has("Zlater")).toBe(false);
  });

  it("finishes its own last write in stretches whatever is asked of it meanwhile", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(300)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(4);
    let asked = 0;
    const closed = copy.close(
      async () => {
        asked += 1;
        if (asked === 1) {
          // a timer's flush, the app going to the background and a second close, all while the last write has the thread given back
          void copy.flush(async () => undefined);
          void copy.flushNow();
          void copy.close();
        }
      },
      { budgetMs: 0, clock: () => 0 },
    );
    await closed;
    await copy.released;
    expect(asked).toBeGreaterThan(2);
    const end = shelfState(kept);
    expect(end.cursor).toBe(4);
    expect(end.held.size).toBe(300);
  });

  it("is let go of by a flush queued before a takeover, whatever the cursor says by then", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(300)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(4);
    let release: () => void = () => undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = copy.flush(() => blocked);
    await tick();
    const queued = copy.flush(async () => undefined);
    await copy.flushNow();
    // a cursor told after the takeover, with a record that is not in the slots written: the queued flush would write it with the cursor
    copy.put(rec("Zlate", 1));
    copy.setCursor(9);
    release();
    await Promise.all([running, queued]);
    expect(shelfState(kept).cursor).toBe(4);
  });

  it("does not write a cursor that was voided while its pass was under way", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(300)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(4);
    let voided = false;
    await copy.flush(async () => {
      if (!voided) {
        voided = true;
        copy.setCursor(undefined);
      }
    });
    expect(voided).toBe(true);
    expect(shelfState(kept).cursor).toBeUndefined();
  });
});

describe("a slot that did not open is out of the copy until a listing has put its records back", () => {
  it("takes no cursor from the change feed, and one from a whole listing", async () => {
    const kept = shelf();
    const ids = spread(400);
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of ids) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(1);
    await copy.flushNow();
    const next = kept.clone();
    const slots = sealedVaultCopy(next.clone(), sealer).slots();
    next.bytes.set(keyOfSlot(next, slots[0] as string), new Uint8Array([0, 1, 2]));
    const relaunched = sealedVaultCopy(next, sealer);
    for (const slot of relaunched.slots()) {
      relaunched.readSlot(slot);
    }
    expect(relaunched.cursor()).toBeUndefined();
    // the feed says nothing of the records the slot held
    relaunched.setCursor(7);
    expect(relaunched.cursor()).toBeUndefined();
    await relaunched.flushNow();
    expect(shelfState(next).cursor).toBeUndefined();
    // a listing puts every record again and says so
    for (const id of ids) {
      relaunched.put(rec(id, 1));
    }
    relaunched.setCursor(8, true);
    await relaunched.flushNow();
    const end = shelfState(next);
    expect(end.cursor).toBe(8);
    expect(end.held.size).toBe(400);
  });
});

describe("a slot held is never read again over what changed since", () => {
  it("answers a record put or removed since from what is held, not from the shelf", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(400)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(1);
    await copy.flushNow();
    const relaunched = sealedVaultCopy(kept.clone(), sealer);
    const slot = relaunched.slots()[0] as string;
    const [edited, removed] = (relaunched.readSlot(slot) ?? []) as [CopiedRecord, CopiedRecord];
    relaunched.put(rec(edited.id, 2));
    relaunched.remove(removed.id);
    const again = relaunched.readSlot(slot) ?? [];
    expect(again.find((each) => each.id === edited.id)?.version).toBe(2);
    expect(again.some((each) => each.id === removed.id)).toBe(false);
    // and a slot that is not on the shelf at all is none, not a slot dropped
    expect(relaunched.readSlot("vault-copy:9:9")).toBeUndefined();
    expect(relaunched.cursor()).toBe(1);
  });
});

describe("a relaunch cut short does not forget the slots it had not read", () => {
  it("the app hidden after half the slots were read, then relaunched again, still holds every record", async () => {
    const kept = shelf();
    const ids = spread(400);
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of ids) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(1);
    await copy.flushNow();
    const next = kept.clone();
    const relaunched = sealedVaultCopy(next, sealer);
    const slots = relaunched.slots();
    expect(slots.length).toBeGreaterThanOrEqual(8);
    for (const slot of slots.slice(0, 2)) {
      relaunched.readSlot(slot);
    }
    await relaunched.flushNow();
    const end = shelfState(next);
    expect(end.held.size).toBe(400);
    expect(end.cursor).toBe(1);
  });
});

describe("a write gives the thread back in stretches", () => {
  /** A shelf whose every write costs `cost` ms of a clock the test holds. */
  function timed(cost: number) {
    const clock = { now: 0 };
    const kept = shelf();
    const set = kept.setBytes.bind(kept);
    (kept as { setBytes: CacheShelf["setBytes"] }).setBytes = (key, value) => {
      clock.now += cost;
      set(key, value);
    };
    return { kept, clock };
  }
  const Budget = 8;
  const Cost = 3;
  async function stretchesOf(how: (copy: VaultCopy, pause: () => Promise<void>, pace: { budgetMs: number; clock: () => number }) => Promise<void>) {
    const { kept, clock } = timed(Cost);
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(3000)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(1);
    const stretches: number[] = [];
    let last = clock.now;
    const pause = async () => {
      stretches.push(clock.now - last);
      await Promise.resolve();
      last = clock.now;
    };
    await how(copy, pause, { budgetMs: Budget, clock: () => clock.now });
    stretches.push(clock.now - last);
    return { stretches, kept };
  }

  it.each([
    ["flushNow", (copy: VaultCopy, pause: () => Promise<void>, pace: { budgetMs: number; clock: () => number }) => copy.flushNow(pause, pace)],
    ["flush", (copy: VaultCopy, pause: () => Promise<void>, pace: { budgetMs: number; clock: () => number }) => copy.flush(pause, pace)],
    ["close", (copy: VaultCopy, pause: () => Promise<void>, pace: { budgetMs: number; clock: () => number }) => copy.close(pause, pace)],
  ] as const)("%s holds the thread for the budget and one slot at most, and still writes everything", async (_name, how) => {
    const { stretches, kept } = await stretchesOf(how);
    // the budget and the slot that crossed it, and the index slot the last stretch ends with
    expect(Math.max(...stretches)).toBeLessThanOrEqual(Budget + 2 * Cost);
    expect(stretches.length).toBeGreaterThan(10);
    const end = shelfState(kept);
    expect(end.cursor).toBe(1);
    expect(end.held.size).toBe(3000);
  });

  it("flushNow with no pause is one stretch, as it was", async () => {
    const { stretches } = await stretchesOf((copy) => copy.flushNow());
    expect(stretches).toHaveLength(1);
    expect(stretches[0]).toBeGreaterThan(Budget * 10);
  });
});

describe("a shelf has one copy at a time", () => {
  const opener = (kept: TestShelf, waitMs?: number, wipes: () => number = () => 0) =>
    openVaultCopy({ shelf: kept, sealer: async () => sealer, wipes, ...(waitMs === undefined ? {} : { waitMs }) });

  it("the next copy is given once the one before has let go, and reads what that one wrote last", async () => {
    const kept = shelf();
    const first = (await opener(kept)) as VaultCopy;
    for (const id of spread(300)) {
      first.put(rec(id, 1));
    }
    first.setCursor(3);
    let next: VaultCopy | undefined;
    const opening = opener(kept).then((copy) => {
      next = copy;
    });
    await tick(10);
    expect(next).toBeUndefined();
    await first.close();
    await opening;
    expect(next?.cursor()).toBe(3);
    expect(next?.slots().length).toBeGreaterThan(0);
  });

  it("is given none, and the shelf is not held for it, when the one before never lets go", async () => {
    const kept = shelf();
    const first = (await opener(kept, 20)) as VaultCopy;
    expect(first).toBeDefined();
    expect(await opener(kept, 20)).toBeUndefined();
    await first.close();
    expect(await opener(kept, 20)).toBeDefined();
  });

  it("a wipe lets go of it too, and a copy born before the wipe takes nothing after", async () => {
    const kept = shelf();
    let wipes = 0;
    const first = (await opener(kept, undefined, () => wipes)) as VaultCopy;
    first.put(rec("Aaone", 1));
    wipes += 1;
    first.put(rec("Aatwo", 1));
    first.setCursor(2);
    await first.flushNow();
    expect(first.slots()).toEqual([]);
    await first.released;
    expect(kept.writes).toBe(0);
    expect(await opener(kept, undefined, () => wipes)).toBeDefined();
  });
});

describe("a vault takes nothing from its copy once it is disposed", () => {
  it("a copy given after the vault went away is closed, never used", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 5);
    const inner = sealedVaultCopy(shelf(), sealer);
    const asked: string[] = [];
    const copy: VaultCopy = {
      ...spy(inner, () => false),
      slots: () => {
        asked.push("slots");
        return inner.slots();
      },
      close: (pause, pace) => {
        asked.push("close");
        return inner.close(pause, pace);
      },
    };
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const store = memoryStore();
    const slow: DeviceStore = {
      ...store,
      get: async (key) => {
        await gate;
        return store.get(key);
      },
    };
    const vault = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: slow,
      now: () => NOW,
      copy: async () => copy,
    });
    const reading = vault.refresh();
    await tick(20);
    vault.dispose();
    open();
    await reading;
    expect(asked).toContain("close");
    expect(asked).not.toContain("slots");
    await inner.released;
  });
});

describe("a launch whose copy lost a slot lists the Vault whole and the copy has its cursor back after", () => {
  it("shows every login, and a relaunch after that is from the copy again, as one with nothing lost", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 400);
    const kept = shelf();
    const first = sealedVaultCopy(kept, sealer);
    const a = core(backend, keys, first);
    await a.refresh();
    a.dispose();
    await first.released;
    expect(shelfState(kept).cursor).toBeDefined();
    // a slot that no longer opens
    const damaged = kept.clone();
    const slot = sealedVaultCopy(damaged.clone(), sealer).slots()[0] as string;
    damaged.bytes.set(keyOfSlot(damaged, slot), new Uint8Array([0, 1, 2]));
    const second = sealedVaultCopy(damaged, sealer);
    const b = core(backend, keys, second);
    await b.refresh();
    expect(b.getSnapshot().status).toBe("ready");
    expect(b.getSnapshot().logins).toHaveLength(400);
    b.dispose();
    await second.released;
    const end = shelfState(damaged);
    expect(end.held.size).toBe(400);
    expect(end.cursor).toBeDefined();
  });
});

describe("a record that would not open is never hidden by a write cut short under the shelf's old cursor", () => {
  it.each(["flushCopy (app hidden)", "timer flush"])("is not hidden after a relaunch from a write cut short (%s)", async (how) => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    const ids = fill(account, backend, 300);
    const kept = shelf();
    // first launch: the Vault read whole and kept, the shelf's cursor written
    const a = core(backend, keys, sealedVaultCopy(kept, sealer));
    await a.refresh();
    a.flushCopy();
    await tick(50);
    const before = sealedVaultCopy(kept.clone(), sealer);
    expect(before.cursor()).toBeDefined();
    // next launch: one record will not open on this device for now (say, an epoch not adopted yet)
    const victim = ids[123] as string;
    const refusing = new Proxy(keys, {
      get(target, prop, receiver) {
        if (prop === "openLabels") {
          return (record: { id: string }, seen: unknown, envelope: unknown) =>
            record.id === victim ? { ok: false, code: "epoch_unknown" } : target.openLabels(record as never, seen as never, envelope as never);
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as VaultKeys;
    const second = sealedVaultCopy(kept, sealer);
    // the shelf as it stands at each give of the thread during this launch's writes: a kill (or a suspension the system ends) at any of them
    const killed: TestShelf[] = [];
    const b = core(
      backend,
      refusing,
      second,
      async () => {
        killed.push(kept.clone());
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
      0,
    );
    await b.refresh();
    expect(b.getSnapshot().logins).toHaveLength(299);
    if (how.startsWith("flushCopy")) {
      b.flushCopy();
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
    killed.push(kept.clone());
    // each killed shelf, relaunched on a device where the record opens again
    const hidden: string[] = [];
    for (const [at, state] of killed.entries()) {
      const c = core(backend, keys, sealedVaultCopy(state, sealer));
      await c.refresh();
      const shown = c.getSnapshot().logins.length;
      if (shown !== 300) {
        hidden.push(`kill ${at}/${killed.length}: ${shown} of 300 shown, cursor on that shelf ${sealedVaultCopy(state.clone(), sealer).cursor()}`);
      }
      c.dispose();
    }
    expect(hidden.slice(0, 5)).toEqual([]);
  });
});

describe("the app going to the background writes the copy in one go, a vault let go of in stretches", () => {
  async function pausesBy(how: (vault: VaultCore) => void | Promise<void>): Promise<{ paused: number; kept: TestShelf }> {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 600);
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    let paused = 0;
    const phase = { counting: false as boolean };
    const vault = core(
      backend,
      keys,
      copy,
      async () => {
        paused += phase.counting ? 1 : 0;
        await Promise.resolve();
      },
      0,
    );
    await vault.refresh();
    phase.counting = true;
    await how(vault);
    await copy.released.catch(() => undefined);
    await tick(20);
    return { paused, kept };
  }

  it("flushCopy gives the thread back never, and has written everything", async () => {
    const { paused, kept } = await pausesBy((vault) => {
      vault.flushCopy();
      vault.dispose();
    });
    expect(paused).toBe(0);
    expect(shelfState(kept).held.size).toBe(600);
  });

  it("a vault disposed with a write waiting writes it in stretches (the control: the budget here is none)", async () => {
    const { paused, kept } = await pausesBy((vault) => vault.dispose());
    expect(paused).toBeGreaterThan(5);
    expect(shelfState(kept).held.size).toBe(600);
  });
});

describe("a copy waits for the one before it as long as that one is writing", () => {
  const opener = (kept: TestShelf, waitMs: number) => openVaultCopy({ shelf: kept, sealer: async () => sealer, wipes: () => 0, waitMs });

  it("is given once a predecessor that keeps writing, for longer than the wait, has let go", async () => {
    const kept = shelf();
    const first = (await opener(kept, 40)) as VaultCopy;
    for (const id of spread(800)) {
      first.put(rec(id, 1));
    }
    first.setCursor(9);
    // a close of 800 records in stretches that each take 15 ms: far longer than the 40 ms wait, but never idle for it
    const closing = first.close(() => new Promise((resolve) => setTimeout(resolve, 15)), { budgetMs: 0, clock: () => 0 });
    const next = await opener(kept, 40);
    expect(next).toBeDefined();
    await closing;
    expect(next?.cursor()).toBe(9);
    expect(next?.slots().flatMap((slot) => next?.readSlot(slot) ?? [])).toHaveLength(800);
  });

  it("is given none when the predecessor writes nothing for the wait, as before", async () => {
    const kept = shelf();
    const first = (await opener(kept, 20)) as VaultCopy;
    first.put(rec("Aaone", 1));
    expect(await opener(kept, 20)).toBeUndefined();
    await first.close();
  });
});

describe("a re-cut of a large copy gives the thread back and loses nothing", () => {
  const Count = 6000;
  /** A clock that moves one tick every time it is read, so a stretch of work is as long as the reads it makes. */
  const ticking = () => {
    const clock = { now: 0 };
    return { clock, pace: { budgetMs: 100, clock: () => (clock.now += 1) } };
  };

  it("pauses many times before the first slot is written, and a record put meanwhile is kept", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(Count)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(5, true);
    const { pace } = ticking();
    let pausesBeforeWrite = 0;
    let put = false;
    await copy.flush(async () => {
      if (kept.writes === 0) {
        pausesBeforeWrite += 1;
        if (!put) {
          put = true;
          // while the cut is made: a record arrives, and another is removed
          copy.put(rec("Zzlate", 1));
          copy.remove(spread(Count)[10] as string);
          copy.setCursor(6, true);
        }
      }
      await Promise.resolve();
    }, pace);
    // cut in stretches of about 100 records: dozens of pauses, not none
    expect(pausesBeforeWrite).toBeGreaterThan(20);
    const end = shelfState(kept);
    expect(end.cursor).toBe(6);
    expect(end.held.size).toBe(Count);
    expect(end.held.has("Zzlate")).toBe(true);
    expect(end.held.has(spread(Count)[10] as string)).toBe(false);
  });

  it("a takeover during the cut writes it once, and the pass it took over from writes nothing", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(Count)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(5, true);
    const { pace } = ticking();
    let taken: Promise<void> | undefined;
    const slow = copy.flush(async () => {
      if (taken === undefined) {
        taken = copy.flushNow();
      }
      await Promise.resolve();
    }, pace);
    await slow;
    await taken;
    const end = shelfState(kept);
    expect(end.cursor).toBe(5);
    expect(end.held.size).toBe(Count);
    expect(end.dups).toEqual([]);
  });

  it("a copy killed at any pause of the cut leaves a cursor no further than its records", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (const id of spread(Count)) {
      copy.put(rec(id, 1));
    }
    copy.setCursor(5, true);
    const { pace } = ticking();
    const killed: TestShelf[] = [];
    await copy.flush(async () => {
      killed.push(kept.clone());
      await Promise.resolve();
    }, pace);
    expect(killed.length).toBeGreaterThan(20);
    for (const [at, state] of killed.entries()) {
      const found = shelfState(state);
      if (found.cursor !== undefined) {
        expect(found.held.size, `kill ${at}`).toBe(Count);
      }
    }
  });
});

describe("a copy that is read in part is not re-cut", () => {
  it("a put into one slot of a copy read from the shelf, however few records it holds, loses none of the others", async () => {
    const kept = shelf();
    const first = sealedVaultCopy(kept, sealer);
    const ids = spread(2000);
    for (const id of ids) {
      first.put(rec(id, 1));
    }
    first.setCursor(4, true);
    await first.flushNow();
    expect(shelfState(kept).held.size).toBe(2000);
    // a relaunch that has read nothing, and then removes nearly everything it has read: far below the cut's shrink bar, yet the slots unread are not its to drop
    const second = sealedVaultCopy(kept, sealer);
    const slot = second.slots()[0] as string;
    const inSlot = (second.readSlot(slot) ?? []).map((each) => each.id);
    for (const id of inSlot) {
      second.remove(id);
    }
    second.setCursor(5);
    await second.flushNow();
    await second.flush(async () => undefined);
    const end = shelfState(kept);
    expect(end.held.size).toBe(2000 - inSlot.length);
  });
});
