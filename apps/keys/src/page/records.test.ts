import { describe, expect, it } from "vitest";
import { type FetchLike, REFETCH_AFTER_MS, VaultRecords } from "./records.ts";
import { NOW, ORIGIN, PASSWORD, RealVault } from "./unlocked.fixture.ts";

function over(vault: RealVault, options: { fetch?: FetchLike; clock?: { now: number } } = {}) {
  const clock = options.clock ?? { now: NOW };
  const records = new VaultRecords(vault.vault, { api: "https://api.example", fetch: options.fetch ?? vault.fetch, now: () => clock.now });
  return { records, clock };
}

describe("the records the key page reads", () => {
  it("reads every kind, a page at a time, and is whole when every one opened", async () => {
    const vault = new RealVault();
    for (let each = 0; each < 103; each += 1) {
      vault.neverFill(`site-${each}.example`);
    }
    vault.login(ORIGIN);
    vault.seed(ORIGIN);
    const { records } = over(vault);
    expect(records.whole).toBe(false);
    expect(await records.load()).toBe(true);
    expect(records.whole).toBe(true);
    expect(vault.requests.filter((request) => request.startsWith("/v1/records/vault/never-fill")).length).toBe(2);
    expect(vault.requests.some((request) => request.includes("after="))).toBe(true);
  });

  it("is not whole until the first read, and says wait until then", async () => {
    const vault = new RealVault();
    vault.login(ORIGIN);
    const { records } = over(vault);
    const request = { field: "password", origin: ORIGIN, top: ORIGIN } as const;
    const using = { match: () => "exact" as const, domainOf: (host: string) => host };
    expect(records.look(request, using)).toBe("wait");
    await records.load();
    expect(records.look(request, using)).not.toBe("wait");
  });

  it("two loads at once make one read", async () => {
    const vault = new RealVault();
    vault.login(ORIGIN);
    const { records } = over(vault);
    await Promise.all([records.load(), records.load()]);
    expect(vault.requests.filter((request) => request.startsWith("/v1/records/vault/login"))).toHaveLength(1);
  });

  it("is stale a minute after the last read, and not before", async () => {
    const vault = new RealVault();
    vault.login(ORIGIN);
    const { records, clock } = over(vault);
    expect(records.stale()).toBe(true);
    await records.load();
    expect(records.stale()).toBe(false);
    clock.now += REFETCH_AFTER_MS;
    expect(records.stale()).toBe(false);
    clock.now += 1;
    expect(records.stale()).toBe(true);
  });

  it("a listing whose cursor does not advance is no read at all", async () => {
    const vault = new RealVault();
    vault.login(ORIGIN);
    const stuck: FetchLike = async () => new Response(JSON.stringify({ records: [], next: "same" }), { status: 200 });
    const { records } = over(vault, { fetch: stuck });
    expect(await records.load()).toBe(false);
    expect(records.whole).toBe(false);
  });

  it("a read that fails keeps what an earlier one found", async () => {
    const vault = new RealVault();
    vault.login(ORIGIN);
    const { records } = over(vault);
    await records.load();
    expect(records.whole).toBe(true);
    vault.offline = true;
    expect(await records.load()).toBe(false);
    expect(records.whole).toBe(true);
  });

  it("drop lets go of everything, and a read still under way keeps nothing", async () => {
    const vault = new RealVault();
    const login = vault.login(ORIGIN);
    const { records } = over(vault);
    const reading = records.load();
    records.drop();
    expect(await reading).toBe(false);
    expect(records.whole).toBe(false);
    expect(records.envelopeOf(login.id)).toBeUndefined();
    expect(await records.load()).toBe(false);
  });

  it("holds the record as read, and the version seen of it", async () => {
    const vault = new RealVault();
    const login = vault.login(ORIGIN);
    const { records } = over(vault);
    await records.load();
    expect(records.envelopeOf(login.id)).toMatchObject({ kind: "login", id: login.id, version: 1 });
    expect(records.seenOf(login.id)).toBe(1);
    expect(records.seenOf("nothing")).toBeNull();
  });

  it("keeps what a card shows of a login and a seed in memory: the username and title, none of the password, and nothing once dropped", async () => {
    const vault = new RealVault();
    const login = vault.login(ORIGIN, { username: "ana@example.com" });
    const seed = vault.seed(ORIGIN);
    const never = vault.neverFill("example.org");
    const { records } = over(vault);
    expect(records.shownOf(login.id)).toBeUndefined();
    await records.load();
    expect(records.shownOf(login.id)).toMatchObject({ kind: "login", username: "ana@example.com" });
    expect(JSON.stringify(records.shownOf(login.id))).not.toContain("correct horse");
    expect(records.shownOf(seed.id)).toMatchObject({ kind: "seed" });
    expect(records.shownOf(never.id)).toBeUndefined();
    records.drop();
    expect(records.shownOf(login.id)).toBeUndefined();
  });
});

describe("the lock's vault item", () => {
  const lock = new Uint8Array(16).fill(1);
  const kid = new Uint8Array(16).fill(2);
  const ls = new Uint8Array(32).fill(3);

  it("is found by its lock and key id among the lock records, opened by the core, and never joins the labels", async () => {
    const vault = new RealVault();
    vault.login(ORIGIN);
    vault.lockItem(new Uint8Array(16).fill(9), kid, new Uint8Array(32).fill(4));
    vault.lockItem(lock, kid, ls);
    const { records } = over(vault);
    expect(await records.load()).toBe(true);
    expect(vault.requests.some((request) => request.startsWith("/v1/records/vault/lock"))).toBe(false);
    const found = await records.findLock({ lock, kid });
    expect(found).toEqual({ lock, kid, ls });
    expect(await records.findLock({ lock, kid: new Uint8Array(16).fill(7) })).toBeUndefined();
    expect(vault.seenSaved.length).toBeGreaterThan(0);
  });

  it("is never found from another kind's record: a login placed among the lock records is passed over, its password nowhere", async () => {
    const vault = new RealVault();
    const login = vault.login(ORIGIN);
    vault.records.lock.push(login);
    const { records } = over(vault);
    expect(await records.findLock({ lock, kid })).toBeUndefined();
    expect(JSON.stringify(vault.given, (_, value) => (value instanceof Uint8Array ? Array.from(value) : value))).not.toContain(PASSWORD);
  });

  it("is not found after the lock, or when the records cannot be read", async () => {
    const vault = new RealVault();
    vault.lockItem(lock, kid, ls);
    const { records } = over(vault);
    vault.offline = true;
    expect(await records.findLock({ lock, kid })).toBeUndefined();
    vault.offline = false;
    records.drop();
    expect(await records.findLock({ lock, kid })).toBeUndefined();
  });
});
