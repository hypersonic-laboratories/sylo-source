// The package and the storage's layout, in workerd: every table of a person's Sylo has a fixture row (a new table fails here until it has
// one), the layout is the one `STORAGE_VERSION` pins (a changed table fails here until the version goes up and the new layout is saved beside
// the old), and a package of every saved layout, the previous release's included, comes forward into this code's layout with its rows when
// the importer restarts and each desk's own setup runs on what it took.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import { importPackage, packageBlobId, STORAGE_VERSION, writePackage } from "./package.ts";
import layout1 from "./package-fixtures/layout-1.json" with { type: "json" };
import layout2 from "./package-fixtures/layout-2.json" with { type: "json" };
import layout3 from "./package-fixtures/layout-3.json" with { type: "json" };
import layout4 from "./package-fixtures/layout-4.json" with { type: "json" };
import layout5 from "./package-fixtures/layout-5.json" with { type: "json" };
import layout6 from "./package-fixtures/layout-6.json" with { type: "json" };
import layout7 from "./package-fixtures/layout-7.json" with { type: "json" };
import layout8 from "./package-fixtures/layout-8.json" with { type: "json" };
import layout9 from "./package-fixtures/layout-9.json" with { type: "json" };
import layout10 from "./package-fixtures/layout-10.json" with { type: "json" };
import layout11 from "./package-fixtures/layout-11.json" with { type: "json" };
import layout12 from "./package-fixtures/layout-12.json" with { type: "json" };
import layout13 from "./package-fixtures/layout-13.json" with { type: "json" };
import layout14 from "./package-fixtures/layout-14.json" with { type: "json" };
import layout15 from "./package-fixtures/layout-15.json" with { type: "json" };
import layout16 from "./package-fixtures/layout-16.json" with { type: "json" };
import layout17 from "./package-fixtures/layout-17.json" with { type: "json" };
import layout18 from "./package-fixtures/layout-18.json" with { type: "json" };
import layout19 from "./package-fixtures/layout-19.json" with { type: "json" };
import layout20 from "./package-fixtures/layout-20.json" with { type: "json" };
import layout21 from "./package-fixtures/layout-21.json" with { type: "json" };
import layout22 from "./package-fixtures/layout-22.json" with { type: "json" };
import layout23 from "./package-fixtures/layout-23.json" with { type: "json" };
import layout24 from "./package-fixtures/layout-24.json" with { type: "json" };
import layout25 from "./package-fixtures/layout-25.json" with { type: "json" };
import layout26 from "./package-fixtures/layout-26.json" with { type: "json" };
import layout27 from "./package-fixtures/layout-27.json" with { type: "json" };
import layout28 from "./package-fixtures/layout-28.json" with { type: "json" };
import layout29 from "./package-fixtures/layout-29.json" with { type: "json" };
import layout30 from "./package-fixtures/layout-30.json" with { type: "json" };
import layout31 from "./package-fixtures/layout-31.json" with { type: "json" };
import layout32 from "./package-fixtures/layout-32.json" with { type: "json" };
import layout33 from "./package-fixtures/layout-33.json" with { type: "json" };
import layout34 from "./package-fixtures/layout-34.json" with { type: "json" };
import layout35 from "./package-fixtures/layout-35.json" with { type: "json" };
import layout36 from "./package-fixtures/layout-36.json" with { type: "json" };
import layout37 from "./package-fixtures/layout-37.json" with { type: "json" };
import layout38 from "./package-fixtures/layout-38.json" with { type: "json" };
import layout39 from "./package-fixtures/layout-39.json" with { type: "json" };
import layout40 from "./package-fixtures/layout-40.json" with { type: "json" };
import layout41 from "./package-fixtures/layout-41.json" with { type: "json" };
import layout42 from "./package-fixtures/layout-42.json" with { type: "json" };
import { fixtureRows } from "./package-fixtures/rows.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import {
  anyName,
  anyStub,
  Blobs,
  dump,
  fill,
  homePerson,
  homeSigner,
  keysFor,
  layoutOf,
  liveLayout,
  makeEveryTable,
  packagedTables,
  packageKeys,
  partSums,
  resetTo,
  restart,
  type SavedLayout,
  savedLayout,
} from "./test-package.ts";

/** Every layout a release had, by its storage version: each change to a table saves the new one here and keeps the old. */
const LAYOUTS: Readonly<Record<number, SavedLayout>> = {
  1: layout1,
  2: layout2,
  3: layout3,
  4: layout4,
  5: layout5,
  6: layout6,
  7: layout7,
  8: layout8,
  9: layout9,
  10: layout10,
  11: layout11,
  12: layout12,
  13: layout13,
  14: layout14,
  15: layout15,
  16: layout16,
  17: layout17,
  18: layout18,
  19: layout19,
  20: layout20,
  21: layout21,
  22: layout22,
  23: layout23,
  24: layout24,
  25: layout25,
  26: layout26,
  27: layout27,
  28: layout28,
  29: layout29,
  30: layout30,
  31: layout31,
  32: layout32,
  33: layout33,
  34: layout34,
  35: layout35,
  36: layout36,
  37: layout37,
  38: layout38,
  39: layout39,
  40: layout40,
  41: layout41,
  42: layout42,
};

const used: DurableObjectStub<Sylo>[] = [];

afterEach(async () => {
  for (const each of used.splice(0)) {
    await restart(each);
  }
});

function stub(): DurableObjectStub<Sylo> {
  const made = anyStub();
  used.push(made);
  return made;
}

/**
 * A package of `saved`'s layout holding the fixture's rows, said to be of storage version `storage`, imported into a fresh object, which is
 * then restarted: its stub, made again.
 */
async function carriedForward(saved: SavedLayout, storage: number): Promise<DurableObjectStub<Sylo>> {
  const person = homePerson();
  const blobs = new Blobs();
  const manifest = await runInDurableObject(stub(), async (_instance, state) => {
    const keys = await keysFor(state.storage, person);
    resetTo(state.storage, saved);
    fill(state.storage);
    const pkg = crypto.getRandomValues(new Uint8Array(16));
    const { parts } = writePackage(state.storage, keys, { storage, package: pkg });
    for (const [index, part] of parts.entries()) {
      await blobs.put(packageBlobId(pkg, index), part);
    }
    const bundle = keys.pinnedHead() as Uint8Array;
    const signed = await homeSigner(person).sign({
      account: person.account,
      bundle,
      package: pkg,
      purpose: "backup",
      seq: 1,
      storage,
      parts: await partSums(parts),
      at: Date.now(),
    });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    return signed.manifest;
  });
  const name = anyName();
  const into = syloStub(env, name);
  await runInDurableObject(into, async (_instance, state) => {
    const keys = await keysFor(state.storage, person);
    const outcome = await importPackage({ storage: state.storage, keys: packageKeys(keys, person), source: blobs, manifest, expected: { purpose: "backup" } });
    expect(outcome).toMatchObject({ ok: true, storage });
    // Every row came: what a desk sweeps at its start (a trace, a paste or a thumbnail past its time) is that desk's to sweep after.
    const held = dump(state.storage);
    expect(saved.tables.filter((table) => held[table.name]?.length !== 1).map((table) => table.name)).toEqual([]);
  });
  // As the object's own hook does once its answer is out: every desk starts again on the storage it took.
  await restart(into);
  const again = syloStub(env, name);
  used.push(again);
  return again;
}

describe("the storage's layout", () => {
  it("has a fixture row for every table of a person's Sylo, and the fixture names no table it lacks", async () => {
    const tables = await runInDurableObject(stub(), (_instance, state) => {
      makeEveryTable(state.storage);
      return packagedTables(state.storage);
    });
    const fixture = Object.keys(fixtureRows()).sort();
    expect(
      tables.filter((table) => !fixture.includes(table)),
      "a table with no row in package-fixtures/rows.ts: give it one, so the package's round trip carries it",
    ).toEqual([]);
    expect(
      fixture.filter((table) => !tables.includes(table)),
      "a row in package-fixtures/rows.ts for a table no desk makes any more",
    ).toEqual([]);
  });

  it("is the one STORAGE_VERSION pins, and every version up to it has its saved layout", async () => {
    expect(Object.keys(LAYOUTS).map(Number)).toEqual(Array.from({ length: STORAGE_VERSION }, (_, i) => i + 1));
    const pinned = LAYOUTS[STORAGE_VERSION] as SavedLayout;
    expect(pinned.storage).toBe(STORAGE_VERSION);
    expect(
      await liveLayout(),
      "the storage's layout changed: raise STORAGE_VERSION in package.ts, save the new layout as package-fixtures/layout-<version>.json, add it to LAYOUTS, and keep the old one",
    ).toEqual(await savedLayout(pinned));
  });
});

describe("a package of an earlier layout", { timeout: 30_000 }, () => {
  // One case per saved layout: a loop over all of them in one case grows with every storage version and outran its 30 s on a busy runner.
  it.each(Object.entries(LAYOUTS))("of saved layout %s comes forward into this code's layout with every row", async (version, saved) => {
    const live = await liveLayout();
    const into = await carriedForward(saved, Number(version));
    await runInDurableObject(into, (_instance, state) => {
      expect(layoutOf(state.storage), `layout ${version}`).toEqual(live);
    });
  });

  it("of layout 34 that holds the session log's tables keeps their rows: the step from 34 makes only what the package lacked", async () => {
    const withLog: SavedLayout = { storage: 34, tables: [...layout34.tables, ...layout35.tables.filter((table) => table.name.startsWith("pi_log_"))] };
    expect(withLog.tables.map((table) => table.name).filter((name) => name.startsWith("pi_log_"))).toEqual(["pi_log_meta", "pi_log_rows"]);
    const into = await carriedForward(withLog, 34);
    const live = await liveLayout();
    await runInDurableObject(into, (_instance, state) => {
      expect(layoutOf(state.storage)).toEqual(live);
      expect(state.storage.sql.exec("SELECT seq, size, due FROM pi_log_rows").toArray()).toEqual([{ seq: 1, size: 1, due: 1 }]);
      expect(state.storage.sql.exec("SELECT slot, seq FROM pi_log_meta").toArray()).toEqual([{ slot: "head", seq: 1 }]);
    });
  });

  it("whose tables a desk has since added columns to is brought forward by that desk's own setup, its rows kept", async () => {
    // The outbox before `apart` and the routines before `register_refused`, as objects of an earlier release hold them.
    const older: SavedLayout = {
      storage: 1,
      tables: layout1.tables.map((table) => {
        if (table.name === "outbox") {
          return { ...table, sql: table.sql.replace(/\n\s*apart INTEGER NOT NULL DEFAULT 0 CHECK \(apart IN \(0, 1\)\),/, "") };
        }
        return table.name === "routines" ? { ...table, sql: table.sql.replace(", register_refused TEXT", "") } : table;
      }),
    };
    expect(older.tables.find((table) => table.name === "outbox")?.sql).not.toContain("apart");
    expect(older.tables.find((table) => table.name === "routines")?.sql).not.toContain("register_refused");
    const into = await carriedForward(older, 1);
    const live = await liveLayout();
    await runInDurableObject(into, (_instance, state) => {
      expect(layoutOf(state.storage)).toEqual(live);
      expect(state.storage.sql.exec("SELECT record, apart FROM outbox").toArray()).toEqual([{ record: "canary outbox.record", apart: 0 }]);
      expect(state.storage.sql.exec("SELECT routine, register_refused FROM routines").toArray()).toEqual([
        { routine: "canary routines.routine", register_refused: null },
      ]);
    });
  });
});
