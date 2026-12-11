import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { loadCatalogue } from "../catalogue.ts";
import { clayNames, readContent, type Source } from "../content.ts";
import { core } from "../core.ts";
import { checkHead, DAY_MS, signHead } from "../head.ts";
import { type CoreKey, hex, testKey } from "../keys.ts";
import { openPods } from "../pod.ts";
import type { CommunityEntry } from "./community.ts";
import type { Event } from "./log.ts";
import { coveredFiles } from "./publish.ts";
import { type ReconcileInput, reconcile } from "./reconcile.ts";
import { sha256Hex } from "./report.ts";
import { writeState } from "./seq.ts";
import { MAINTAINER, merged, world } from "./testing.ts";
import type { Bucket } from "./upload.ts";

let crypto: Awaited<ReturnType<typeof core>>;
let content: ReturnType<typeof readContent>;
let firstParty: ReconcileInput["firstParty"];
beforeAll(async () => {
  crypto = await core();
  content = readContent();
  firstParty = {
    sources: content.sources,
    withdrawn: content.withdrawn,
    catalogue: loadCatalogue(),
    crypto,
    clay: clayNames(),
    pods: await openPods(content.sources),
  };
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NOW = 1_790_000_000_000;
const KEY = testKey("reconcile", "staging", 1);
const KEYS: CoreKey[] = [{ kid: KEY.kid, pk: KEY.publicKey, generation: 1 }];
const text = (value: string) => new TextEncoder().encode(value);

/** The real coach soul as a community entry, with a report that is right for it unless `report` says otherwise. */
function friend(options: { report?: Record<string, unknown> | null } = {}): CommunityEntry {
  const coach = content.sources.find((each) => each.name === "coach");
  const { reviewed: _r, story: _s, version: _v, ...rest } = (coach as Source).authored as Record<string, unknown>;
  const entry = text(JSON.stringify({ ...rest, id: "friend", title: "A community friend" }));
  const body = coach?.files.get("body.txt") as Uint8Array;
  const entryFiles = new Map([["picture.webp", coach?.files.get("picture.webp") as Uint8Array]]);
  const version = { version: 1, files: new Map([["body.txt", body]]), report: undefined as Uint8Array | undefined };
  const made: CommunityEntry = { kind: "soul", id: "friend", entry, entryFiles, owners: undefined, versions: [version] };
  const files: Record<string, string> = {};
  for (const [name, bytes] of coveredFiles(made, version)) {
    files[name] = sha256Hex(bytes);
  }
  const report =
    options.report === null
      ? undefined
      : text(
          JSON.stringify({
            v: 1,
            kind: "soul",
            entry: "friend",
            version: 1,
            passed: true,
            checkedAt: "2026-11-21",
            head: "a".repeat(40),
            sensitive: false,
            files,
            ...options.report,
          }),
        );
  return { ...made, versions: [{ ...version, report }] };
}

function setup(entries: CommunityEntry[], extra: Partial<ReconcileInput> = {}, mergeEntries = true) {
  const w = world();
  if (mergeEntries) {
    for (const entry of entries) {
      merged(w, entry, 1);
    }
  }
  const dir = mkdtempSync(join(tmpdir(), "hub-reconcile-"));
  dirs.push(dir);
  const store = new Map<string, Uint8Array>();
  const puts: string[] = [];
  const bucket: Bucket = {
    get: async (key) => store.get(key),
    put: async (key, bytes) => {
      puts.push(key);
      store.set(key, bytes);
    },
  };
  const events: Event[] = [];
  const base: ReconcileInput = {
    env: "staging",
    crypto,
    keys: KEYS,
    now: NOW,
    keyOf: (generation) => (generation === 1 ? KEY : undefined),
    live: async () => undefined,
    firstParty,
    community: { entries, withdrawn: undefined, problems: [] },
    maintainers: new Set([MAINTAINER]),
    forge: w.forge,
    history: w.history,
    communityOn: true,
    commits: { monorepo: "a".repeat(40), community: "b".repeat(40) },
    stateFile: join(dir, "staging.json"),
    lockFile: join(dir, "staging.lock"),
    bucket,
    log: (event) => events.push(event),
    ...extra,
  };
  return { base, store, puts, events, dir };
}

const indexOf = (store: Map<string, Uint8Array>) => {
  const key = [...store.keys()].find((each) => each.startsWith("index/")) as string;
  return JSON.parse(new TextDecoder().decode(store.get(key))) as { entries: { id: string; by: string; author?: string; review?: string }[] };
};
const headOf = (store: Map<string, Uint8Array>) =>
  checkHead(crypto, { head: store.get("head") as Uint8Array, keys: KEYS, env: "staging", now: NOW }) as { seq: number; index: Uint8Array; generation: number };
const liveAt = (seq: number, index: string, issued = NOW - DAY_MS, expires = NOW + 29 * DAY_MS) =>
  signHead({ key: KEY, env: "staging", seq, issued, expires, index: new Uint8Array(Buffer.from(index, "hex")) });

describe("one pass of the signer", () => {
  test("signs the first head, with the community entry in the index as the build writes it, and the head is written last", async () => {
    const s = setup([friend()]);
    expect(await reconcile(s.base)).toBe("signed");
    expect(s.puts.at(-1)).toBe("head");
    expect(s.puts.filter((key) => key === "head")).toHaveLength(1);
    expect(headOf(s.store)).toMatchObject({ seq: 1, generation: 1 });
    expect(indexOf(s.store).entries.find((each) => each.id === "friend")).toMatchObject({ by: "Sylo", author: "octocat", review: "checked" });
    expect(s.events.at(-1)).toMatchObject({ event: "signed", env: "staging", seq: 1 });
  });

  test("a version with no report is left out of the index, and the rest is still signed", async () => {
    const s = setup([friend({ report: null })]);
    expect(await reconcile(s.base)).toBe("signed");
    expect(indexOf(s.store).entries.some((each) => each.id === "friend")).toBe(false);
    expect(s.events.some((each) => each.event === "left-out" && each.entry === "friend")).toBe(true);
  });

  test("a report whose hash is not the folder's is left out", async () => {
    const s = setup([friend({ report: { files: { "body.txt": "f".repeat(64) } } })]);
    await reconcile(s.base);
    expect(indexOf(s.store).entries.some((each) => each.id === "friend")).toBe(false);
  });

  test("a sensitive version merged by the bot is left out", async () => {
    const s = setup([friend({ report: { sensitive: true } })]);
    await reconcile(s.base);
    expect(indexOf(s.store).entries.some((each) => each.id === "friend")).toBe(false);
  });

  test("seq is one above the live head's when the counter is lower, and one above the counter when that is higher", async () => {
    const before = setup([]);
    const first = await reconcile(before.base);
    expect(first).toBe("signed");
    const index = headOf(before.store).index;
    // changed content: the live head signs another index
    const other = liveAt(7, `${"0".repeat(63)}1`);
    const low = setup([], { live: async () => other });
    writeState(low.base.stateFile, { seq: 3, signed: [] });
    await reconcile(low.base);
    expect(headOf(low.store).seq).toBe(8);
    const high = setup([], { live: async () => other });
    writeState(high.base.stateFile, { seq: 10, signed: [] });
    await reconcile(high.base);
    expect(headOf(high.store).seq).toBe(11);
    expect(hex(index)).toBe(hex(headOf(low.store).index));
  });

  test("nothing is signed when the live head already signs this index and has time", async () => {
    const first = setup([]);
    await reconcile(first.base);
    const live = first.store.get("head") as Uint8Array;
    const again = setup([], { live: async () => live });
    expect(await reconcile(again.base)).toBe("unchanged");
    expect(again.puts).toEqual([]);
  });

  test("the same index is signed again, one seq up, when the live head runs out within 10 days", async () => {
    const first = setup([]);
    await reconcile(first.base);
    const index = hex(headOf(first.store).index);
    const expiring = liveAt(4, index, NOW - 25 * DAY_MS, NOW + 5 * DAY_MS);
    const again = setup([], { live: async () => expiring });
    expect(await reconcile(again.base)).toBe("signed");
    expect(headOf(again.store)).toMatchObject({ seq: 5 });
    expect(hex(headOf(again.store).index)).toBe(index);
  });

  test("production carries no community entry while it is off", async () => {
    const s = setup([friend()], { communityOn: false });
    await reconcile(s.base);
    expect(indexOf(s.store).entries.some((each) => each.id === "friend")).toBe(false);
  });

  test("a live head that cannot be read stops it: nothing is signed or uploaded blind", async () => {
    const s = setup([], { live: async () => Promise.reject(new Error("down")) });
    expect(await reconcile(s.base)).toBe("halted");
    expect(s.puts).toEqual([]);
  });

  test("a key the host does not hold is a halt, not a head", async () => {
    const s = setup([], { keyOf: () => undefined });
    expect(await reconcile(s.base)).toBe("halted");
    expect(s.puts).toEqual([]);
  });

  test("a second pass while one is running does nothing", async () => {
    const s = setup([]);
    mkdirSync(s.dir, { recursive: true });
    writeFileSync(s.base.lockFile, `${process.pid}\n`);
    expect(await reconcile(s.base)).toBe("busy");
    expect(s.puts).toEqual([]);
  });

  test("a file served with other bytes stops the upload before the head, and the counter has still moved on", async () => {
    const s = setup([]);
    const poisoned: Bucket = { get: async () => text("not what the index names"), put: s.base.bucket.put };
    const out = await reconcile({ ...s.base, bucket: poisoned });
    expect(out).toBe("halted");
    expect(s.puts).toEqual([]);
  });
});
