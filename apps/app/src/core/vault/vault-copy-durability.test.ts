// The Vault's local copy under failure: each test states an invariant of the copy and its listing, so a failure here is a lost or stale record.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppPresence } from "../app-presence.ts";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import { memoryStore } from "../platform/device-store.ts";
import { flushCopyInBackground } from "./background-flush.ts";
import type { VaultKeys } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { type FakeAccount, type FakeVaultBackend, fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { type CopiedRecord, sealedVaultCopy, type VaultCopy } from "./vault-copy.ts";
import { VaultCore } from "./vault-core.ts";

vi.setConfig({ testTimeout: 60_000 });
const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);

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

type Shelf = CacheShelf & { readonly bytes: Map<string, Uint8Array>; failNext: number; clone(): Shelf };

function shelf(from?: Shelf): Shelf {
  const bytes = new Map<string, Uint8Array>(from?.bytes);
  const texts = new Map<string, string>();
  const held: Shelf = {
    bytes,
    failNext: 0,
    getBytes: (key: string) => bytes.get(key),
    setBytes: (key: string, value: Uint8Array) => {
      if (held.failNext > 0 && key.startsWith("s:")) {
        held.failNext -= 1;
        throw new Error("disk full");
      }
      bytes.set(key, value);
    },
    getText: (key: string) => texts.get(key) ?? from?.getText(key),
    setText: (key: string, value: string) => void texts.set(key, value),
    remove: (key: string) => void bytes.delete(key),
    clear: () => {
      bytes.clear();
      texts.clear();
    },
    clone: () => shelf(held),
  };
  return held;
}
const sealer: CacheSealer = { owner: "account.device", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

/** Keys whose label opening fails while `broken()` says so (a transient refusal: an epoch not adopted yet, a busy core). */
function flaky(keys: VaultKeys, broken: () => boolean): VaultKeys {
  return new Proxy(keys, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver);
      if (name === "openLabels" || name === "openSeedLabels") {
        return (...args: unknown[]) => (broken() ? { ok: false, code: "open_failed" } : (value as (...a: unknown[]) => unknown).apply(target, args));
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function device(backend: FakeVaultBackend, keys: VaultKeys, copy?: VaultCopy) {
  return new VaultCore({
    keys: async () => keys,
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => NOW,
    ...(copy === undefined ? {} : { copy: async () => copy }),
    slice: { budgetMs: 8, clock: () => performance.now(), pause: async () => undefined },
  });
}

afterEach(() => vi.useRealTimers());

describe("a record that fails to open once is never lost for good", () => {
  it("feed path: a never-fill site added elsewhere that fails to open once is back (or the list is 'not known') after a relaunch", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 50);
    const kept = shelf();
    const first = device(backend, keys, sealedVaultCopy(kept, sealer));
    await first.refresh();
    expect(first.neverFillRead()).toBe(true);
    // another device adds a never-fill site
    const other = device(backend, keys);
    await other.refresh();
    expect((await other.addNeverFill("bank.example.test")).ok).toBe(true);
    // this device hears it through the feed, but its core refuses to open it this once
    let broken = true;
    const flakyFirst = device(
      backend,
      flaky(keys, () => broken),
      sealedVaultCopy(kept, sealer),
    );
    first.dispose();
    await flakyFirst.refresh();
    expect(flakyFirst.neverFillRead()).toBe(false); // fail-closed in this process: good
    flakyFirst.flushCopy();
    flakyFirst.dispose();
    broken = false;
    // relaunch with healthy keys
    const relaunch = device(backend, keys, sealedVaultCopy(kept, sealer));
    await relaunch.refresh();
    const knows = relaunch.getSnapshot().neverFill.some((site) => site.host === "bank.example.test");
    // either the site is back, or the list is not trusted: never "read" and missing the site
    expect(knows || !relaunch.neverFillRead()).toBe(true);
  });

  it("feed path: a login added elsewhere that fails to open once comes back on the next read once it opens", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 50);
    let broken = false;
    const core = device(
      backend,
      flaky(keys, () => broken),
      sealedVaultCopy(shelf(), sealer),
    );
    await core.refresh();
    const other = device(backend, keys);
    await other.refresh();
    const added = await other.addLogin({ site: "late.example.test" }, { username: "me@example.test", password: "s3cret-pass" });
    expect(added.ok).toBe(true);
    broken = true;
    await core.refresh();
    broken = false;
    await core.refresh();
    expect(core.getSnapshot().logins.some((login) => login.site === "late.example.test")).toBe(true);
  });

  it("listing path: a login that fails to open in a full listing comes back on the next read once it opens", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    const ids = fill(account, backend, 50);
    const victim = ids[7] ?? "";
    let broken = true as boolean;
    const real = keys.openLabels.bind(keys);
    const picky = new Proxy(keys, {
      get(target, name, receiver) {
        if (name === "openLabels") {
          return (record: { id: string }, ...rest: unknown[]) =>
            broken && record.id === victim ? { ok: false, code: "open_failed" } : (real as (...a: unknown[]) => unknown)(record, ...rest);
        }
        const value = Reflect.get(target, name, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const core = device(backend, picky, sealedVaultCopy(shelf(), sealer));
    await core.refresh();
    expect(core.getSnapshot().logins).toHaveLength(49);
    broken = false;
    await core.refresh();
    expect(core.getSnapshot().logins).toHaveLength(50);
  });
});

const rec = (id: string, version = 1): CopiedRecord => ({ kind: "login", id, version, envelope: new Uint8Array([1, 2, 3, version]) });

describe("the copy's cursor never runs ahead of its records on the shelf", () => {
  it("a put and a cursor set while a flush pauses between slots", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    copy.put(rec("Aone"));
    copy.put(rec("Bone"));
    copy.setCursor(1);
    await copy.flush(async () => undefined);
    copy.put(rec("Atwo"));
    copy.put(rec("Btwo"));
    let paused = false;
    await copy.flush(async () => {
      if (!paused) {
        paused = true;
        // the vault holds a record in a new slot, then sets the cursor it is as new as, while this flush is between slots
        copy.put(rec("Cnew"));
        copy.setCursor(2);
      }
    });
    // the process ends here (no further flush): what does the next launch see?
    const next = sealedVaultCopy(kept, sealer);
    const ids = next.slots().flatMap((slot) => (next.readSlot(slot) ?? []).map((record) => record.id));
    expect(next.cursor() !== 2 || ids.includes("Cnew")).toBe(true);
  });

  it("a slot write that failed, then a later cursor", async () => {
    const kept = shelf();
    const copy = sealedVaultCopy(kept, sealer);
    copy.put(rec("Aone"));
    copy.put(rec("Bone"));
    copy.setCursor(1);
    await copy.flush(async () => undefined);
    copy.put(rec("Atwo"));
    kept.failNext = 1; // the shelf refuses one slot (storage full)
    await copy.flush(async () => undefined);
    // a later sync sets a newer cursor, and nothing in slot A changes again
    copy.put(rec("Btwo"));
    copy.setCursor(5);
    await copy.flush(async () => undefined);
    const next = sealedVaultCopy(kept, sealer);
    const ids = next.slots().flatMap((slot) => (next.readSlot(slot) ?? []).map((record) => record.id));
    expect(next.cursor() !== 5 || ["Aone", "Atwo", "Bone", "Btwo"].every((id) => ids.includes(id))).toBe(true);
  });
});

describe("signing out leaves nothing of the Vault on the shelf", () => {
  it("a copy write pending when the vault is disposed does not land after the wipe", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 300);
    const kept = shelf();
    const core = device(backend, keys, sealedVaultCopy(kept, sealer));
    await core.refresh(); // the copy write is now pending (600 ms)
    // SessionBridge: the vault's effect cleanup (dispose) and closeCache({ wipe: true }) in the same commit
    core.dispose();
    kept.clear();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(kept.bytes.size).toBe(0);
  });
});

describe("a non-advancing cursor fails fast", () => {
  it("a backend that serves the same next forever is refused, not looped", async () => {
    let asked = 0;
    const records = vaultRecords({
      origin: "https://api.invalid",
      backendToken: async () => "t",
      fetch: (async () => {
        asked += 1;
        return new Response(JSON.stringify({ records: [], next: "AAAA" }), { status: 200 });
      }) as never,
    } as never);
    await expect(records.read("login", () => undefined)).rejects.toMatchObject({ code: "list:cursor" });
    expect(asked).toBe(2);
  });
});

describe("a change made elsewhere while a full listing is under way is not lost", () => {
  it("a login added mid-listing, in ids already passed, arrives on the next read", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    const existing = fill(account, backend, 450).sort();
    const candidates = Array.from({ length: 80 }, () =>
      keys.sealVault({ id: null, version: 1, contents: { kind: "login", origins: ["https://mid.example.test"], password: "p" }, now: NOW }),
    ).flatMap((each) => (each.ok ? [each] : []));
    const sealed = candidates.sort((a, b) => (a.id < b.id ? -1 : 1))[0];
    if (sealed === undefined || !(sealed.id < (existing[150] ?? ""))) {
      throw new Error("no low id");
    }
    const send = backend.target.fetch as NonNullable<typeof backend.target.fetch>;
    let pages = 0;
    let wrote = false;
    const target = {
      ...backend.target,
      fetch: (async (url: string, init: RequestInit) => {
        if (url.includes("/v1/records/vault/login?") && ++pages === 3 && !wrote) {
          wrote = true;
          await vaultRecords(backend.target).change({ op: "put", kind: "login", id: sealed.id, version: 1, envelope: sealed.envelope }, () => new Uint8Array());
        }
        return send(url, init);
      }) as typeof send,
    };
    const core = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(target),
      target,
      store: memoryStore(),
      now: () => NOW,
      slice: { budgetMs: 8, clock: () => performance.now(), pause: async () => undefined },
    });
    await core.refresh();
    expect(wrote).toBe(true);
    await core.refresh();
    expect(core.getSnapshot().logins.some((login) => login.site === "mid.example.test")).toBe(true);
  });
});

describe("a read that left a record unopened records no cursor", () => {
  it("none on the shelf, and the next read lists every record and brings it back", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 50);
    const kept = shelf();
    const first = device(backend, keys, sealedVaultCopy(kept, sealer));
    await first.refresh();
    first.flushCopy();
    expect(sealedVaultCopy(kept.clone(), sealer).cursor()).toBeDefined();
    fill(account, backend, 1, 50);
    let broken = true as boolean;
    const core = device(
      backend,
      flaky(keys, () => broken),
      sealedVaultCopy(kept, sealer),
    );
    first.dispose();
    await core.refresh();
    core.flushCopy();
    expect(sealedVaultCopy(kept.clone(), sealer).cursor()).toBeUndefined();
    broken = false;
    const listed = backend.requests.filter((request) => request.startsWith("GET /v1/records/vault/login")).length;
    await core.refresh();
    expect(backend.requests.filter((request) => request.startsWith("GET /v1/records/vault/login")).length).toBeGreaterThan(listed);
    expect(core.getSnapshot().logins).toHaveLength(51);
    core.flushCopy();
    expect(sealedVaultCopy(kept.clone(), sealer).cursor()).toBeDefined();
  });
});

describe("a vault going away writes the copy first", () => {
  it("disposed with a write waiting, it has written it", async () => {
    vi.useFakeTimers();
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 120);
    const kept = shelf();
    const core = device(backend, keys, sealedVaultCopy(kept, sealer));
    await core.refresh();
    expect(kept.bytes.size).toBe(0);
    core.dispose();
    const found = sealedVaultCopy(kept.clone(), sealer);
    expect(found.cursor()).toBeDefined();
    expect(found.slots().flatMap((slot) => found.readSlot(slot) ?? [])).toHaveLength(120);
  });
});

describe("the copy is written by its own timer, and when the app goes to the background", () => {
  it("a moment after a read, though nothing asks it to", async () => {
    vi.useFakeTimers();
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 120);
    const kept = shelf();
    const core = device(backend, keys, sealedVaultCopy(kept, sealer));
    await core.refresh();
    expect(kept.bytes.size).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    const found = sealedVaultCopy(kept.clone(), sealer);
    expect(found.cursor()).toBeDefined();
    expect(found.slots().flatMap((slot) => found.readSlot(slot) ?? [])).toHaveLength(120);
    core.dispose();
  });

  it("is written at once when the app is hidden, before any timer", async () => {
    vi.useFakeTimers();
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 120);
    const kept = shelf();
    const core = device(backend, keys, sealedVaultCopy(kept, sealer));
    const listeners: ((state: string) => void)[] = [];
    const presence = createAppPresence({
      onState: (listener) => {
        listeners.push(listener);
        return () => undefined;
      },
      later: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    });
    const stop = flushCopyInBackground(core, presence);
    await core.refresh();
    expect(kept.bytes.size).toBe(0);
    for (const listener of listeners) {
      listener("background");
    }
    expect(sealedVaultCopy(kept.clone(), sealer).cursor()).toBeDefined();
    stop();
    core.dispose();
  });
});

describe("a read never undoes a login this device saved", () => {
  it("a whole listing whose pages were cut before the login existed leaves it held the moment the read ends", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    fill(account, backend, 450);
    const send = backend.target.fetch as NonNullable<typeof backend.target.fetch>;
    let onPage: ((n: number) => Promise<void>) | undefined;
    let pages = 0;
    const target = {
      ...backend.target,
      fetch: (async (url: string, init: RequestInit) => {
        if (onPage !== undefined && url.includes("/v1/records/vault/login?")) {
          pages += 1;
          await onPage(pages);
        }
        return send(url, init);
      }) as typeof send,
    };
    const core = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(target),
      target,
      store: memoryStore(),
      now: () => NOW,
      slice: { budgetMs: 8, clock: () => performance.now(), pause: async () => undefined },
    });
    await core.refresh();
    // the feed is refused, so the next read lists the Vault whole; this device saves a login while that listing is between its pages
    backend.fail = (_method, path) => (path.startsWith("/v1/changes?after=") ? 409 : undefined);
    let added: Awaited<ReturnType<typeof core.addLogin>> | undefined;
    onPage = async (n) => {
      if (n === 3 && added === undefined) {
        added = await core.addLogin({ site: "just-saved.example.test" }, { username: "me@example.test", password: "s3cret-pass" });
      }
    };
    await core.refresh();
    expect(added?.ok).toBe(true);
    // right after the read, not after another one: the listing was cut before the login and must not take it back
    expect(core.getSnapshot().logins.some((login) => login.site === "just-saved.example.test")).toBe(true);
  }, 15_000);
});
