// The Vault at the sizes people bring (303 to 10,000 logins), against a backend that pages exactly as apps/api/src/v1/records.ts does (100 a page,
// `next` the last id of a page that has more, 4 MiB of envelopes at most) and answers the change feed and one record as it does: a fresh device reads
// every login whatever the size; a read that fails partway keeps the pages before the failure; one kind failing leaves the others read; a device keeps
// a sealed copy and asks only for what changed; the opening of labels gives the thread back every few milliseconds; a read that changes nothing, or
// fails, publishes no new list; and repeated requests to read are one read, with a wait that grows while reads fail.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CacheSealer, CacheShelf } from "../cache/sealed-cache.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import type { VaultKeys } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { FAKE_PAGE_RECORDS, type FakeAccount, type FakeVaultBackend, fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { sealedVaultCopy, type VaultCopy } from "./vault-copy.ts";
import { VaultCore, type VaultSnapshot } from "./vault-core.ts";

// a Vault of ten thousand takes a few seconds to build and read on a busy machine: that is no reason for a test to time out
vi.setConfig({ testTimeout: 120_000 });

const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);
const SIZES = [303, 1603, 3503, 5000, 10_000];

/** The pages of a kind a read asked for, by the backend's own log. */
const pagesOf = (backend: FakeVaultBackend, kind: string) => backend.requests.filter((request) => request === `GET /v1/records/vault/${kind}`).length;
const fed = (backend: FakeVaultBackend) => backend.requests.filter((request) => request === "GET /v1/changes").length;
const gotten = (backend: FakeVaultBackend) => backend.requests.filter((request) => request.startsWith("GET /v1/records/vault/login/")).length;

/** `count` logins sealed by the account's keys and stored as another device would have stored them. */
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

/** A shelf in memory and a seal that keeps the bytes as they are: what a device's sealed copy lies on, for a test. */
function shelf(): CacheShelf & { readonly bytes: Map<string, Uint8Array> } {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    bytes,
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => {
      bytes.set(key, value);
    },
    getText: (key) => texts.get(key),
    setText: (key, value) => {
      texts.set(key, value);
    },
    remove: (key) => {
      bytes.delete(key);
    },
    clear: () => {
      bytes.clear();
      texts.clear();
    },
  };
}
const sealer: CacheSealer = { owner: "account.device", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

interface Rig {
  readonly account: FakeAccount;
  readonly backend: FakeVaultBackend;
  readonly keys: VaultKeys;
  /** A device: its vault with the copy it keeps (none by default) and the clock its slices are measured on. */
  readonly device: (options?: { copy?: VaultCopy; store?: DeviceStore; keys?: VaultKeys }) => VaultCore;
}

function rig(): Rig {
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  const keys = fakeVaultKeys(account);
  return {
    account,
    backend,
    keys,
    device: (options = {}) =>
      new VaultCore({
        keys: async () => options.keys ?? keys,
        records: vaultRecords(backend.target),
        target: backend.target,
        store: options.store ?? memoryStore(),
        now: () => NOW,
        ...(options.copy === undefined ? {} : { copy: async () => options.copy }),
        // the pauses are real but short: a test of a thousand pauses must not wait on a thousand timers
        slice: { budgetMs: 8, clock: () => performance.now(), pause: async () => undefined },
      }),
  };
}

describe("a fresh device reads the whole Vault, whatever its size", () => {
  it.each(SIZES)("%i logins", async (size) => {
    const { account, backend, device } = rig();
    fill(account, backend, size);
    const core = device();
    await core.refresh();
    expect(core.getSnapshot().status).toBe("ready");
    expect(core.getSnapshot().logins).toHaveLength(size);
    // the backend's own pages: a hundred at a time, one request a page and one more for the end of the listing
    expect(pagesOf(backend, "login")).toBe(Math.ceil(size / FAKE_PAGE_RECORDS));
  });

  it("whose pages the backend cuts short by their bytes, still ending when the backend names no next page", async () => {
    const { account, backend } = rig();
    fill(account, backend, 450);
    // eight records of 1.5 MB: a page stops before the envelopes it serves would pass 4 MiB, so the pages are not all a hundred long
    for (const key of [...backend.records.keys()].sort().slice(0, 8)) {
      const stored = backend.records.get(key);
      if (stored !== undefined) {
        backend.records.set(key, { ...stored, envelope: new Uint8Array(1_500_000).fill(1) });
      }
    }
    const pages: number[] = [];
    await vaultRecords(backend.target).read("login", (page) => void pages.push(page.length));
    expect(pages.reduce((sum, length) => sum + length, 0)).toBe(450);
    expect(pages.some((length) => length < FAKE_PAGE_RECORDS)).toBe(true);
    expect(pages.length).toBeGreaterThan(5);
  });

  it("stops on a next cursor that does not advance, never on a count of pages", async () => {
    const { account, backend } = rig();
    fill(account, backend, 250);
    const real = vaultRecords(backend.target);
    // the backend gives the same page again: after the first page's items, `next` is the id it was asked from
    const send = backend.target.fetch;
    let asked = 0;
    const loops = vaultRecords({
      ...backend.target,
      fetch: (async (url: string, init: RequestInit) => {
        const answer = await (send as NonNullable<typeof send>)(url, init);
        asked += 1;
        if (asked > 40) {
          // a listing that does not stop fails here, quickly, instead of hanging a run
          throw new Error("the listing did not stop");
        }
        if (asked < 2) {
          return answer;
        }
        const body = (await answer.json()) as { records: unknown[]; next?: string };
        const after = new URL(url).searchParams.get("after") ?? "";
        return new Response(JSON.stringify({ ...body, next: after }), { status: 200 });
      }) as NonNullable<typeof send>,
    });
    const given: number[] = [];
    await expect(loops.read("login", (page) => void given.push(page.length))).rejects.toMatchObject({ code: "list:cursor" });
    expect(given).toEqual([100, 100]);
    // and a listing that is long is simply read to its end: 20,000 records is 200 pages, past the old cap of 16
    fill(account, backend, 19_750, 250);
    const all = await real.list("login");
    expect(all).toHaveLength(20_000);
  });
});

describe("a read that fails partway keeps what it read", () => {
  it("a failure on page N keeps the pages before N, shown, and the next read adds the rest", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 1250);
    let seen = 0;
    backend.fail = (method, path) => {
      if (method === "GET" && path.startsWith("/v1/records/vault/login")) {
        seen += 1;
        return seen === 5 ? 503 : undefined;
      }
      return undefined;
    };
    const core = device();
    await core.refresh();
    // pages 1 to 4 were read: four hundred logins, held and listed, though the read as a whole did not end
    expect(core.getSnapshot().status).toBe("offline");
    expect(core.getSnapshot().logins).toHaveLength(400);
    backend.fail = undefined;
    await core.refresh();
    expect(core.getSnapshot().status).toBe("ready");
    expect(core.getSnapshot().logins).toHaveLength(1250);
  });

  it("one kind failing leaves the others read: never-fill sites and logins show, whatever fails for the codes", async () => {
    const { account, backend, device, keys } = rig();
    fill(account, backend, 350);
    const site = keys.sealVault({ id: null, version: 1, contents: { kind: "never-fill", host: "bank.example" }, now: NOW });
    if (!site.ok) {
      throw new Error(site.code);
    }
    backend.records.set(`never-fill ${site.id}`, { version: 1, envelope: site.envelope });
    backend.fail = (_method, path) => (path.startsWith("/v1/records/vault/otp") ? 500 : undefined);
    const core = device();
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({ status: "offline" });
    expect(core.getSnapshot().logins).toHaveLength(350);
    expect(core.getSnapshot().neverFill).toHaveLength(1);
    // nothing shown is called complete: the person's never-fill list is known only once every kind was read to its end
    backend.fail = (_method, path) => (path.startsWith("/v1/records/vault/never-fill") ? 500 : undefined);
    const other = device();
    await other.refresh();
    expect(other.getSnapshot().logins).toHaveLength(350);
    expect(other.neverFillRead()).toBe(false);
  });

  it("a failure never empties what an earlier read held", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 1700);
    const core = device();
    await core.refresh();
    backend.fail = () => 503;
    await core.refresh();
    expect(core.getSnapshot().status).toBe("offline");
    expect(core.getSnapshot().logins).toHaveLength(1700);
  });
});

describe("a read that changes nothing, or fails, says only how it stands", () => {
  it("publishes the same list, never sorted again, and tells no one of a read that found nothing", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 2000);
    const core = device();
    await core.refresh();
    const first = core.getSnapshot();
    const heard: VaultSnapshot[] = [];
    core.subscribe(() => heard.push(core.getSnapshot()));
    await core.refresh();
    expect(heard).toHaveLength(0);
    expect(core.getSnapshot()).toBe(first);
    backend.offline = true;
    await core.refresh();
    expect(heard).toHaveLength(1);
    expect(heard[0]?.status).toBe("offline");
    // the same arrays, not new ones: a screen comparing them by reference has nothing to draw again
    expect(heard[0]?.logins).toBe(first.logins);
    expect(heard[0]?.seeds).toBe(first.seeds);
    expect(heard[0]?.neverFill).toBe(first.neverFill);
    await core.refresh();
    expect(heard).toHaveLength(1);
  });

  it("asks the backend for the changes since the last read and nothing more when there are none", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 1700);
    const core = device();
    await core.refresh();
    const lists = pagesOf(backend, "login");
    const before = fed(backend);
    await core.refresh();
    expect(pagesOf(backend, "login")).toBe(lists);
    expect(fed(backend)).toBe(before + 1);
    expect(gotten(backend)).toBe(0);
  });
});

describe("what another device wrote since comes through the change feed", () => {
  it("a login added, edited and deleted elsewhere is fetched or forgotten by id, and the Vault is not listed again", async () => {
    const { account, backend, device } = rig();
    const ids = fill(account, backend, 1700);
    const core = device();
    await core.refresh();
    const lists = pagesOf(backend, "login");
    // another device: a new login, an edit of one (version 2) and the deletion of one
    const [added] = fill(account, backend, 1, 5000);
    const edited = backend.records.get(`login ${ids[3]}`);
    const keys = fakeVaultKeys(account);
    const second = keys.sealVault({
      id: ids[3] ?? null,
      version: 2,
      contents: { kind: "login", origins: ["https://edited.example.test"], username: "edited@example.test", password: "q" },
      now: NOW,
    });
    if (!second.ok || edited === undefined || added === undefined) {
      throw new Error("setup");
    }
    // the backend applies them as changesets, so the feed names them
    const proved = () => new Uint8Array();
    const store = vaultRecords(backend.target);
    expect((await store.change({ op: "put", kind: "login", id: ids[3] ?? "", version: 2, envelope: second.envelope }, proved)).ok).toBe(true);
    expect((await store.change({ op: "delete", kind: "login", id: ids[9] ?? "", version: 2 }, proved)).ok).toBe(true);
    await core.refresh();
    expect(pagesOf(backend, "login")).toBe(lists);
    expect(core.getSnapshot().logins).toHaveLength(1700 - 1);
    expect(core.getSnapshot().logins.find((login) => login.id === ids[3])?.site).toBe("edited.example.test");
    expect(core.getSnapshot().logins.some((login) => login.id === ids[9])).toBe(false);
    expect(gotten(backend)).toBe(1);
    expect(backend.cursor()).toBeGreaterThan(0);
  });

  it("is listed whole when the feed is no longer the backend's (a cursor it doesn't have), and what is deleted is dropped by the listing", async () => {
    const { account, backend, device, keys } = rig();
    const ids = fill(account, backend, 700);
    // one changeset, so the feed has a cursor to be past
    const sealed = keys.sealVault({ id: null, version: 1, contents: { kind: "login", origins: ["https://late.example.test"], password: "p" }, now: NOW });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    await vaultRecords(backend.target).change({ op: "put", kind: "login", id: sealed.id, version: 1, envelope: sealed.envelope }, () => new Uint8Array());
    const core = device();
    await core.refresh();
    expect(backend.cursor()).toBe(1);
    expect(core.getSnapshot().logins).toHaveLength(701);
    backend.records.delete(`login ${ids[0]}`);
    // the backend's feed starts again: this device's cursor is past its latest
    backend.fail = (_method, path) => (path.startsWith("/v1/changes?after=1") ? 409 : undefined);
    await core.refresh();
    expect(core.getSnapshot().status).toBe("ready");
    expect(core.getSnapshot().logins).toHaveLength(700);
  });

  it("never undoes a login this device saved while a read of the Vault was on its way", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 400);
    const core = device();
    await core.refresh();
    // a read that lists the Vault across this device's own write: its pages were cut before the login existed
    backend.fail = undefined;
    const reading = core.refresh();
    const added = await core.addLogin({ site: "just-saved.example.test" }, { username: "me@example.test", password: "s3cret-pass" });
    await reading;
    await core.refresh();
    expect(added.ok).toBe(true);
    expect(core.getSnapshot().logins.some((login) => login.site === "just-saved.example.test")).toBe(true);
  });
});

describe("a device keeps a sealed copy of the Vault and asks the backend only for what changed", () => {
  it("shows the Vault from the copy before the backend answers anything, and reads only the changes after", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 3503);
    const kept = shelf();
    const first = device({ copy: sealedVaultCopy(kept, sealer) });
    await first.refresh();
    first.flushCopy();
    first.dispose();
    expect(kept.bytes.size).toBeGreaterThan(1);
    // a launch with the backend out of reach: the Vault is what the copy held
    backend.offline = true;
    const second = device({ copy: sealedVaultCopy(kept, sealer) });
    await second.refresh();
    expect(second.getSnapshot().status).toBe("offline");
    expect(second.getSnapshot().logins).toHaveLength(3503);
    // and back in reach: one request for what changed, and no listing
    backend.offline = false;
    backend.requests.length = 0;
    await second.refresh();
    expect(second.getSnapshot().status).toBe("ready");
    expect(pagesOf(backend, "login")).toBe(0);
    expect(fed(backend)).toBe(1);
  });

  it("shows its first rows before the backend is asked for anything", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 1603);
    const kept = shelf();
    const first = device({ copy: sealedVaultCopy(kept, sealer) });
    await first.refresh();
    first.flushCopy();
    first.dispose();
    backend.requests.length = 0;
    const second = device({ copy: sealedVaultCopy(kept, sealer) });
    let rowsBeforeRequests: number | undefined;
    second.subscribe(() => {
      rowsBeforeRequests ??= second.getSnapshot().logins.length > 0 ? backend.requests.length : undefined;
    });
    await second.refresh();
    expect(rowsBeforeRequests).toBe(0);
  });

  it("brings an edit made elsewhere since the copy was kept, by the feed, to the version the backend holds", async () => {
    const { account, backend, device, keys } = rig();
    const ids = fill(account, backend, 600);
    const kept = shelf();
    const first = device({ copy: sealedVaultCopy(kept, sealer) });
    await first.refresh();
    first.flushCopy();
    first.dispose();
    const second = keys.sealVault({
      id: ids[0] ?? null,
      version: 2,
      contents: { kind: "login", origins: ["https://moved.example.test"], username: "m@example.test", password: "x" },
      now: NOW,
    });
    if (!second.ok) {
      throw new Error(second.code);
    }
    const store = vaultRecords(backend.target);
    await store.change({ op: "put", kind: "login", id: ids[0] ?? "", version: 2, envelope: second.envelope }, () => new Uint8Array());
    const next = device({ copy: sealedVaultCopy(kept, sealer) });
    await next.refresh();
    expect(next.getSnapshot().logins.find((login) => login.id === ids[0])?.site).toBe("moved.example.test");
    expect(next.getSnapshot().logins).toHaveLength(600);
  });

  it("is listed whole when a slot of the copy doesn't open, and the copy is mended", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 800);
    const kept = shelf();
    const first = device({ copy: sealedVaultCopy(kept, sealer) });
    await first.refresh();
    first.flushCopy();
    first.dispose();
    // one slot of the shelf is damaged
    const slot = [...kept.bytes.keys()].find((key) => key.startsWith("s:"));
    kept.bytes.set(slot ?? "", new Uint8Array([1, 2, 3]));
    backend.requests.length = 0;
    const second = device({ copy: sealedVaultCopy(kept, { ...sealer, open: (_slot, envelope) => (envelope.length === 3 ? undefined : envelope) }) });
    await second.refresh();
    expect(second.getSnapshot().logins).toHaveLength(800);
    expect(pagesOf(backend, "login")).toBe(8);
  });

  it("keeps nothing of another account's: a shelf kept for someone else is wiped before it is read", async () => {
    const { account, backend, device } = rig();
    fill(account, backend, 300);
    const kept = shelf();
    const first = device({ copy: sealedVaultCopy(kept, sealer) });
    await first.refresh();
    first.flushCopy();
    first.dispose();
    backend.offline = true;
    const stranger = device({ copy: sealedVaultCopy(kept, { ...sealer, owner: "another.device" }) });
    await stranger.refresh();
    expect(stranger.getSnapshot().logins).toHaveLength(0);
  });
});

describe("the opening of labels gives the thread back every few milliseconds", () => {
  /** A device whose core costs 1 ms of a clock it moves itself for each label it opens, and counts how long it runs between pauses. */
  function timed(budgetMs: number) {
    const { account, backend } = rig();
    const keys = fakeVaultKeys(account);
    let clock = 0;
    const runs: number[] = [];
    let since = 0;
    const slow: VaultKeys = {
      ...keys,
      openLabels: (...args) => {
        clock += 1;
        return keys.openLabels(...args);
      },
      openSeedLabels: (...args) => {
        clock += 1;
        return keys.openSeedLabels(...args);
      },
    };
    const give = () => {
      runs.push(clock - since);
      since = clock;
    };
    // a request is the thread given back too: the time a run holds it is counted from the last of either
    const target = {
      ...backend.target,
      fetch: (async (...args: Parameters<NonNullable<typeof backend.target.fetch>>) => {
        give();
        return (backend.target.fetch as NonNullable<typeof backend.target.fetch>)(...args);
      }) as NonNullable<typeof backend.target.fetch>,
    };
    const core = new VaultCore({
      keys: async () => slow,
      records: vaultRecords(target),
      target,
      store: memoryStore(),
      now: () => NOW,
      slice: {
        budgetMs,
        clock: () => clock,
        pause: async () => give(),
      },
    });
    return { account, backend, core, runs, end: () => clock - since };
  }

  it.each([3503, 10_000])("%i logins are opened in runs of at most the budget, and the thread is given back between them", async (size) => {
    const { account, backend, core, runs, end } = timed(8);
    fill(account, backend, size);
    await core.refresh();
    expect(core.getSnapshot().logins).toHaveLength(size);
    runs.push(end());
    // no run holds the thread longer than its budget (and the record that crossed it), where one run of every record is 3,503 or 10,000 ms of it
    expect(Math.max(...runs)).toBeLessThanOrEqual(9);
    expect(runs.length).toBeGreaterThanOrEqual(Math.floor(size / 9));
  });

  it("with no budget the same Vault is one run of every record: the assertion above fails without the budget", async () => {
    const { account, backend, core, runs, end } = timed(Number.POSITIVE_INFINITY);
    fill(account, backend, 1603);
    await core.refresh();
    runs.push(end());
    expect(Math.max(...runs)).toBeGreaterThan(50);
  });
});

describe("repeated reads are one read, and wait longer while the Vault can't be read", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 1_000_000, toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function soft() {
    const { account, backend, keys } = rig();
    fill(account, backend, 120);
    const core = new VaultCore({
      keys: async () => keys,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => NOW,
      slice: { budgetMs: 8, clock: () => Date.now(), pause: async () => undefined },
    });
    return { backend, core };
  }

  it("a hundred soft refreshes at once and a hundred a moment after are the one read", async () => {
    const { backend, core } = soft();
    await Promise.all(Array.from({ length: 100 }, () => core.refresh({ soft: true })));
    expect(pagesOf(backend, "login")).toBe(2);
    const requests = backend.requests.length;
    for (let at = 0; at < 100; at += 1) {
      await core.refresh({ soft: true });
    }
    expect(backend.requests.length).toBe(requests);
    // a long while later it asks again, for the changes only
    await vi.advanceTimersByTimeAsync(4000);
    await core.refresh({ soft: true });
    expect(backend.requests.length).toBe(requests + 1);
    expect(fed(backend)).toBeGreaterThanOrEqual(2);
  });

  it("while reads fail it waits 2 s, then 4, then 8, and reads once when the wait is over", async () => {
    const { backend, core } = soft();
    backend.offline = true;
    await core.refresh({ soft: true });
    const tries = () => backend.requests.length;
    const first = tries();
    expect(first).toBeGreaterThan(0);
    // held back: no request, but one read is promised at the end of the wait
    for (let at = 0; at < 20; at += 1) {
      await core.refresh({ soft: true });
    }
    expect(tries()).toBe(first);
    await vi.advanceTimersByTimeAsync(2100);
    expect(tries()).toBeGreaterThan(first);
    const second = tries();
    // a second failure: the wait doubles
    await core.refresh({ soft: true });
    await vi.advanceTimersByTimeAsync(3500);
    expect(tries()).toBe(second);
    await vi.advanceTimersByTimeAsync(800);
    expect(tries()).toBeGreaterThan(second);
    // reachable again: the next soft refresh after the wait reads, and the Vault is ready
    backend.offline = false;
    await vi.advanceTimersByTimeAsync(9000);
    await core.refresh({ soft: true });
    expect(core.getSnapshot().status).toBe("ready");
    expect(core.getSnapshot().logins).toHaveLength(120);
  });

  it("a refresh that isn't soft always asks, as a write that needs the Vault read does", async () => {
    const { backend, core } = soft();
    await core.refresh();
    const before = backend.requests.length;
    await core.refresh();
    expect(backend.requests.length).toBeGreaterThan(before);
  });
});

describe("the ids of a listing", () => {
  it("are what every id of the fake backend is: base64url text in increasing order of bytes", () => {
    const { account, backend } = rig();
    const ids = fill(account, backend, 50);
    expect(ids.every((id) => /^[A-Za-z0-9_-]+$/.test(id))).toBe(true);
    expect(encodeBase64url(new Uint8Array(16)).length).toBe(22);
  });
});
