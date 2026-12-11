// The sealed copy's one rule: a cursor on the shelf never runs ahead of the records on it. Checked by killing the process (reading the shelf as it stands)
// at every pause of a flush, with slot writes that fail and records that arrive between the slots, and by a wipe that comes while a write is under way.
import { describe, expect, it } from "vitest";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import { type CopiedRecord, sealedVaultCopy, type VaultCopy } from "./vault-copy.ts";

interface TestShelf extends CacheShelf {
  readonly bytes: Map<string, Uint8Array>;
  readonly texts: Map<string, string>;
  /** Slot writes (keys `s:n`) to refuse before writes work again. */
  refuse: number;
  writes: number;
  /** A copy of the shelf as it is now: a process killed here leaves this. */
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
const sealer: CacheSealer = { owner: "account.device", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

const ALPHABET = [
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)),
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i)),
  ..."0123456789-_",
].join("");
const record = (id: string, version = 1): CopiedRecord => ({ kind: "login", id, version, envelope: new Uint8Array([1, 2, 3, version]) });
const idsOf = (copy: VaultCopy): string[] => copy.slots().flatMap((slot) => (copy.readSlot(slot) ?? []).map((each) => each.id));

/** A small deterministic generator, so a failing run can be run again. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

/** What the vault does to a copy, and what each cursor it sets covers: every record it had put when it set it. */
class Model {
  readonly live = new Set<string>();
  readonly covered = new Map<number, Set<string>>();
  cursor = 0;
  readonly #next: () => number;
  readonly #seed: number;
  readonly copy: VaultCopy;

  constructor(seed: number, copy: VaultCopy) {
    this.#seed = seed;
    this.#next = random(seed);
    this.copy = copy;
  }

  chance(odds: number): boolean {
    return this.#next() < odds;
  }

  pick(count: number): number {
    return Math.floor(this.#next() * count);
  }

  #id(): string {
    return `${ALPHABET[this.pick(64)]}${ALPHABET[this.pick(64)]}${this.#seed}${this.pick(1_000_000)}`;
  }

  #drop(): void {
    const gone = [...this.live][this.pick(this.live.size)] as string;
    this.live.delete(gone);
    this.copy.remove(gone);
    for (const set of this.covered.values()) {
      set.delete(gone);
    }
  }

  /** A run of puts and removes, then the cursor it makes. */
  mutate(): void {
    for (let at = 1 + this.pick(40); at > 0; at -= 1) {
      if (this.live.size > 0 && this.chance(0.2)) {
        this.#drop();
      } else {
        const made = this.#id();
        this.live.add(made);
        this.copy.put(record(made));
      }
    }
    this.cursor += 1;
    this.covered.set(this.cursor, new Set(this.live));
    this.copy.setCursor(this.cursor);
  }

  /** A process killed now: the shelf as it stands holds every record its cursor covers. */
  check(at: TestShelf): void {
    const found = sealedVaultCopy(at.clone(), sealer);
    const held = new Set(idsOf(found));
    const claimed = found.cursor();
    for (const each of claimed === undefined ? [] : (this.covered.get(claimed) ?? [])) {
      expect(held.has(each), `seed ${this.#seed}: cursor ${claimed} without ${each}`).toBe(true);
    }
  }
}

async function churn(seed: number): Promise<void> {
  const kept = shelf();
  const model = new Model(seed, sealedVaultCopy(kept, sealer));
  // enough to cut the slots finer more than once
  for (let round = 0; round < 12; round += 1) {
    model.mutate();
    if (model.chance(0.3)) {
      kept.refuse = 1 + model.pick(3);
    }
    await model.copy.flush(async () => {
      model.check(kept);
      if (model.chance(0.5)) {
        model.mutate();
      }
    });
    model.check(kept);
  }
  await model.copy.flushNow();
  model.check(kept);
  // nothing refused any more: the next flush brings the shelf level with the vault and the cursor with it
  await model.copy.flush(async () => undefined);
  const final = sealedVaultCopy(kept.clone(), sealer);
  expect(final.cursor()).toBe(model.cursor);
  expect(new Set(idsOf(final))).toEqual(model.live);
}

describe("the copy's cursor never runs ahead of its records", () => {
  it("holds in a process killed at any pause of any flush, with slots refused and records arriving between slots", async () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      await churn(seed);
    }
  }, 120_000);

  it("takes the cursor with the slots it covers: a record put into another slot while the flush pauses is not claimed", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    // two hundred records: cut into slots by the first bits of their ids ('A' to 'P' is one slot, 'Q' to 'f' the next, and so on)
    for (let at = 0; at < 200; at += 1) {
      copy.put(record(`${ALPHABET[(at * 5) % 64]}${ALPHABET[at % 64]}b${at}`));
    }
    copy.setCursor(1);
    await copy.flush(async () => undefined);
    copy.put(record("Aaaa1", 2));
    copy.setCursor(2);
    await copy.flush(async () => {
      // the vault puts a record in another slot, and says the copy is as new as 3, while this flush is between its slots
      copy.put(record("Zzzz9"));
      copy.setCursor(3);
    });
    const found = sealedVaultCopy(kept.clone(), sealer);
    const ids = new Set(idsOf(found));
    expect(found.cursor() !== 3 || ids.has("Zzzz9")).toBe(true);
    // the next flush brings the record and the cursor
    await copy.flush(async () => undefined);
    const level = sealedVaultCopy(kept.clone(), sealer);
    expect(level.cursor()).toBe(3);
    expect(new Set(idsOf(level)).has("Zzzz9")).toBe(true);
  });

  it("keeps a slot the shelf refused queued, and gives the cursor back only once it is kept", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    copy.put(record("Aone"));
    copy.setCursor(1);
    await copy.flush(async () => undefined);
    expect(sealedVaultCopy(kept.clone(), sealer).cursor()).toBe(1);
    copy.put(record("Atwo"));
    copy.setCursor(2);
    kept.refuse = 1;
    await copy.flush(async () => undefined);
    // the refused slot is not on the shelf, so neither is a cursor
    expect(sealedVaultCopy(kept.clone(), sealer).cursor()).toBeUndefined();
    copy.setCursor(3);
    await copy.flush(async () => undefined);
    const next = sealedVaultCopy(kept.clone(), sealer);
    expect(next.cursor()).toBe(3);
    expect(idsOf(next).sort()).toEqual(["Aone", "Atwo"]);
  });
});

describe("a copy that was wiped takes nothing and writes nothing", () => {
  it("wiped between two slots of a write, it leaves nothing on the shelf", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    for (let at = 0; at < 300; at += 1) {
      copy.put(record(`${ALPHABET[at % 64]}${ALPHABET[(at * 7) % 64]}x${at}`));
    }
    copy.setCursor(9);
    let paused = 0;
    await copy.flush(async () => {
      paused += 1;
      if (paused === 2) {
        copy.wipe();
      }
    });
    copy.put(record("Zlate"));
    copy.setCursor(10);
    await copy.flush(async () => undefined);
    await copy.flushNow();
    expect(paused).toBe(2);
    expect(kept.bytes.size).toBe(0);
    expect(copy.slots()).toEqual([]);
    expect(copy.cursor()).toBeUndefined();
  });

  it("whose shelf was wiped under it (the cache's wipe) writes nothing more, whatever it had under way", async () => {
    const kept = shelf();
    let live = true;
    const copy = sealedVaultCopy(kept, sealer, undefined, () => live);
    for (let at = 0; at < 300; at += 1) {
      copy.put(record(`${ALPHABET[at % 64]}${ALPHABET[(at * 7) % 64]}y${at}`));
    }
    copy.setCursor(1);
    const flushing = copy.flush(async () => {
      // sign-out: the shelf is cleared by the cache's wipe, and the copy is told by the count that moved
      live = false;
      kept.clear();
    });
    await flushing;
    await copy.flushNow();
    copy.put(record("Alate"));
    await copy.flushNow();
    expect(kept.bytes.size).toBe(0);
    expect(kept.texts.size).toBe(0);
  });
});

describe("the slots stay a few dozen records however large the Vault is", () => {
  it("cuts finer as the Vault grows, reads back whole, and cuts coarser as it shrinks", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    const ids: string[] = [];
    for (let at = 0; at < 6000; at += 1) {
      const made = `${ALPHABET[(at * 13) % 64]}${ALPHABET[(at * 29 + 3) % 64]}${at}`;
      ids.push(made);
      copy.put(record(made));
    }
    copy.setCursor(1);
    await copy.flush(async () => undefined);
    const grown = sealedVaultCopy(kept.clone(), sealer);
    expect(grown.cursor()).toBe(1);
    expect(idsOf(grown)).toHaveLength(6000);
    expect(grown.slots().length).toBeGreaterThanOrEqual(64);
    for (const slot of grown.slots()) {
      expect((grown.readSlot(slot) ?? []).length).toBeLessThanOrEqual(160);
    }
    for (const gone of ids.slice(100)) {
      copy.remove(gone);
    }
    copy.setCursor(2);
    await copy.flush(async () => undefined);
    const shrunk = sealedVaultCopy(kept.clone(), sealer);
    expect(shrunk.cursor()).toBe(2);
    expect(idsOf(shrunk)).toHaveLength(100);
    expect(shrunk.slots().length).toBeLessThan(grown.slots().length / 4);
    // no slot of the old cut is left on the shelf
    expect(kept.bytes.size).toBeLessThanOrEqual(shrunk.slots().length + 3);
  });
});
