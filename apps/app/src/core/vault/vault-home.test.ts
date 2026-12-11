// The Vault while the person's Sylo lives on their computer: the vault stays at the backend (backend API spec, rule 161), whose change feed for
// that account also holds the Sylo's other scopes (the cloud's records left behind, the computer's deletes of them). From 1.45 the backend answers
// an app's feed with the vault's changes alone (rule 161, step 4), so a device keeps its cursor and asks only for what changed, as in the cloud;
// before, it refused the feed `home_account`, and a device listed the whole Vault at every sync.
import { describe, expect, it } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { vaultRecords } from "./records.ts";
import { type FakeAccount, type FakeVaultBackend, fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
/** The most changesets a page of the feed reads (rule 46). */
const FEED_CHANGESETS = 1000;

interface FeedRow {
  readonly cursor: number;
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly deleted: boolean;
}

/** A home account's backend: the vault's records as `fakeVaultBackend` keeps them, and one change feed for every scope, as the real backend's. */
interface HomeBackend {
  readonly vault: FakeVaultBackend;
  readonly target: BackendTarget;
  /** Every request's method and path, the feed's included. */
  readonly requests: string[];
  /** A changeset of the Sylo's scopes in the feed: what the cloud left, or the computer's deletes of it (rule 166). */
  left(scope: string, ids: readonly string[], deleted: boolean): void;
}

/** `feed`: how the backend answers an app's `get_changes` for a home account, from 1.45 or before it. */
function homeBackend(account: FakeAccount, feed: "vault" | "refused"): HomeBackend {
  const vault = fakeVaultBackend(account);
  const send = vault.target.fetch as FetchFn;
  const rows: FeedRow[] = [];
  const requests: string[] = [];
  let latest = 0;
  const answer = (status: number, json: unknown) => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  // Rule 46: whole changesets in cursor order, stopping before the changes answered would pass `limit` unless the first alone does; the
  // changesets left out are still read, so `next` and `latest` are the feed's own.
  const changes = (query: URLSearchParams) => {
    const after = Number(query.get("after") ?? 0);
    const limit = Number(query.get("limit") ?? 1000);
    if (after > latest) {
      return answer(409, { error: "cursor_expired" });
    }
    const served: FeedRow[] = [];
    let read = after;
    for (let cursor = after + 1; cursor <= Math.min(latest, after + FEED_CHANGESETS); cursor += 1) {
      const shown = rows.filter((row) => row.cursor === cursor && row.scope === "vault");
      if (served.length > 0 && served.length + shown.length > limit) {
        break;
      }
      served.push(...shown);
      read = cursor;
    }
    return answer(200, {
      changes: served.map(({ cursor, scope, kind, id, version, deleted }) => ({
        cursor,
        scope,
        kind,
        id,
        version,
        at: 1,
        ...(deleted ? { deleted: true } : {}),
      })),
      latest,
      ...(read < latest ? { next: read } : {}),
    });
  };
  const fetch = (async (url: string, init: RequestInit) => {
    const path = url.slice("https://api.example.com".length);
    const method = init.method ?? "GET";
    requests.push(`${method} ${path.split("?")[0]}`);
    if (method === "GET" && path.startsWith("/v1/changes")) {
      return feed === "refused" ? answer(409, { error: "home_account" }) : changes(new URLSearchParams(path.split("?")[1] ?? ""));
    }
    const response = await send(url, init);
    if (method === "POST" && path === "/v1/changesets" && response.status === 200) {
      const body = JSON.parse(String(init.body)) as { changes: { op: string; scope: string; kind: string; id: string; version: number }[] };
      latest += 1;
      for (const change of body.changes) {
        rows.push({ cursor: latest, scope: change.scope, kind: change.kind, id: change.id, version: change.version, deleted: change.op === "delete" });
      }
    }
    return response;
  }) as FetchFn;
  return {
    vault,
    target: { ...vault.target, fetch },
    requests,
    left: (scope, ids, deleted) => {
      latest += 1;
      for (const id of ids) {
        rows.push({ cursor: latest, scope, kind: "memory", id, version: deleted ? 2 : 1, deleted });
      }
    },
  };
}

/** `count` logins sealed by the account's keys and stored as another device stored them before the Sylo moved. */
function fill(account: FakeAccount, home: HomeBackend, count: number): string[] {
  const keys = fakeVaultKeys(account);
  return Array.from({ length: count }, (_, at) => {
    const sealed = keys.sealVault({
      id: null,
      version: 1,
      contents: { kind: "login", origins: [`https://site${at}.example.test`], username: `u${at}@example.test`, password: `p${at}` },
      now: NOW,
    });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    home.vault.records.set(`login ${sealed.id}`, { version: 1, envelope: sealed.envelope });
    return sealed.id;
  });
}

function device(account: FakeAccount, home: HomeBackend): VaultCore {
  return new VaultCore({
    keys: async () => fakeVaultKeys(account),
    records: vaultRecords(home.target),
    target: home.target,
    store: memoryStore(),
    now: () => NOW,
    slice: { budgetMs: 8, clock: () => performance.now(), pause: async () => undefined },
  });
}

/** Another device of the person's: a login added and one deleted, through the backend, while the computer deletes what the cloud left. */
async function changedElsewhere(account: FakeAccount, home: HomeBackend, deleted: string): Promise<void> {
  const sealed = fakeVaultKeys(account).sealVault({
    id: null,
    version: 1,
    contents: { kind: "login", origins: ["https://added-at-home.example.test"], username: "home@example.test", password: "q" },
    now: NOW,
  });
  if (!sealed.ok) {
    throw new Error(sealed.code);
  }
  const elsewhere = vaultRecords(home.target);
  expect((await elsewhere.change({ op: "put", kind: "login", id: sealed.id, version: 1, envelope: sealed.envelope }, () => new Uint8Array())).ok).toBe(true);
  home.left("core", ["left-1", "left-2"], true);
  expect((await elsewhere.change({ op: "delete", kind: "login", id: deleted, version: 2 }, () => new Uint8Array())).ok).toBe(true);
}

const listings = (home: HomeBackend) => home.requests.filter((request) => request === "GET /v1/records/vault/login").length;
const feedReads = (home: HomeBackend) => home.requests.filter((request) => request === "GET /v1/changes").length;

describe("the Vault of a Sylo that lives on the person's computer", () => {
  it("keeps its cursor from the feed, which answers the vault's changes alone, and asks only for what changed", async () => {
    const account = fakeAccount(1);
    const home = homeBackend(account, "vault");
    // What the cloud left in the feed before the move, between the vault's own changesets.
    home.left("core", ["left-1", "left-2"], false);
    const ids = fill(account, home, 120);
    home.left("conversation", ["left-3"], false);
    const core = device(account, home);
    await core.refresh();
    expect(core.getSnapshot().status).toBe("ready");
    expect(core.getSnapshot().logins).toHaveLength(120);
    const listed = listings(home);
    expect(listed).toBe(2);
    await changedElsewhere(account, home, ids[7] ?? "");
    await core.refresh();
    // The feed, not a second listing: the login added is fetched by id, the one deleted is forgotten.
    expect(listings(home)).toBe(listed);
    expect(feedReads(home)).toBeGreaterThanOrEqual(2);
    expect(home.requests.filter((request) => request.startsWith("GET /v1/records/vault/login/"))).toHaveLength(1);
    expect(core.getSnapshot().logins).toHaveLength(120);
    expect(core.getSnapshot().logins.some((login) => login.site === "added-at-home.example.test")).toBe(true);
    expect(core.getSnapshot().logins.some((login) => login.id === ids[7])).toBe(false);
    // Nothing changed since: one read of the feed, and nothing listed or fetched.
    const fetched = home.requests.length;
    await core.refresh();
    expect(home.requests.slice(fetched)).toEqual(["GET /v1/changes"]);
  });

  it("lists the whole Vault at every sync while the backend refuses the feed (before 1.45), and still shows what changed", async () => {
    const account = fakeAccount(1);
    const home = homeBackend(account, "refused");
    home.left("core", ["left-1"], false);
    const ids = fill(account, home, 120);
    const core = device(account, home);
    await core.refresh();
    expect(listings(home)).toBe(2);
    await changedElsewhere(account, home, ids[7] ?? "");
    await core.refresh();
    expect(listings(home)).toBe(4);
    expect(core.getSnapshot().logins).toHaveLength(120);
    expect(core.getSnapshot().logins.some((login) => login.site === "added-at-home.example.test")).toBe(true);
  });
});
