// What the paths every request takes read at 10,000 documents (Drive spec D5: the 600-item cap is gone for a flipped account, so each scan of every document is a bill and a
// wait that grows with the account). The object's storage bills each row a statement reads; `rowsRead` of its cursor is that count, and a key-value read is one row. Each bound is a
// few rows where the path used to read all ten thousand (usage, room, localBytes and the Drive's room question, a message window's documents, the move's own questions), and
// the totals are the reason: if a scan comes back, a bound here fails.
import { describe, expect, it } from "vitest";
import { FilesDesk } from "./files-desk.ts";
import { inDocsWorld } from "./test-docs-world.ts";

const DOCUMENTS = 10_000;
const MESSAGES = 30;

/** Counts the rows each operation reads: every statement's `rowsRead`, and a key-value read as the one row it is. */
function meter(storage: DurableObjectStorage): (op: () => Promise<unknown> | unknown) => Promise<number> {
  const { sql, kv } = storage;
  let rowsRead = 0;
  const exec = sql.exec.bind(sql);
  const cursors: { readonly rowsRead: number }[] = [];
  Object.defineProperty(sql, "exec", {
    configurable: true,
    value: (...args: Parameters<typeof exec>) => {
      const cursor = exec(...args);
      cursors.push(cursor);
      return cursor;
    },
  });
  const get = kv.get.bind(kv);
  Object.defineProperty(kv, "get", {
    configurable: true,
    value: (key: string) => {
      rowsRead += 1;
      return get(key);
    },
  });
  return async (op) => {
    cursors.length = 0;
    rowsRead = 0;
    await op();
    return rowsRead + cursors.reduce((sum, cursor) => sum + cursor.rowsRead, 0);
  };
}

/** Ten thousand documents by rows alone: a third of the way through with a thumbnail, every other body and every sixth thumbnail verified, three thousand hung on messages. */
function seedRows(storage: DurableObjectStorage): void {
  const { sql } = storage;
  storage.transactionSync(() => {
    for (let i = 0; i < DOCUMENTS; i++) {
      seedOne(sql, i);
    }
  });
}

function seedOne(sql: SqlStorage, i: number): void {
  const id = `s${i}`;
  sql.exec(
    "INSERT INTO artifacts (id, at, changed, version, state, kept, bytes, seq, run_id, thread, record, rev, sealed, picture, app, copied) VALUES (?, ?, ?, 1, 'ready', 0, ?, ?, NULL, NULL, ?, 1, X'00', ?, NULL, 1)",
    id,
    1_000_000 + i,
    1_000_000 + i,
    300 + (i % 5000),
    i < 3000 ? 1 + (i % 1000) : null,
    `x-${id}`,
    i % 3 === 2 ? 1 : 0,
  );
  sql.exec(
    "INSERT INTO artifact_bodies (id, record, rev, sealed, blob, blob_ok) VALUES (?, ?, 1, X'00', ?, ?)",
    id,
    `X-${id}`,
    i % 2 === 0 ? `b${i}` : null,
    i % 2 === 0 ? 1 : 0,
  );
  if (i % 3 === 0) {
    sql.exec(
      "INSERT INTO artifact_thumbs (id, made_of, r, kind, bytes, record, rev, sealed, blob, blob_ok) VALUES (?, '1', 1, 'image', ?, ?, 1, X'00', ?, ?)",
      id,
      200 + (i % 7),
      `T-${id}`,
      i % 6 === 0 ? `t${i}` : null,
      i % 6 === 0 ? 1 : 0,
    );
  }
}

describe("rows read at 10,000 documents", () => {
  it("scale.rows-read: every per-request path on documents reads a bounded number of rows", async () => {
    await inDocsWorld(async (rig) => {
      const { world } = rig;
      const { sql, kv } = world.storage;
      // The account is flipped: no caps, as the 10,000 documents say.
      world.store.bindDocs({ state: () => "flipped", read: (blob) => rig.move.read(blob), changed: () => undefined });
      const rows = meter(world.storage);
      seedRows(world.storage);
      // Sixty real documents on thirty messages, to be read back with their words.
      for (let m = 0; m < MESSAGES; m++) {
        for (let k = 0; k < 2; k++) {
          const id = `real${m}x${k}`;
          await world.store.artifacts.create({ id, title: `real ${m}`, text: "body words", state: "ready", now: 9_000_000 + m * 2 + k, outside: false });
          await world.store.artifacts.attach([id], 5001 + m);
        }
      }
      // Rows that came by a path that is not a write of the store (this seed, a restore) are counted once, as an object's first start counts what it already holds.
      world.rows.recount();
      const desk = new FilesDesk({ ...world.host, localBytes: () => world.rows.localBytes() });
      const window = Array.from({ length: MESSAGES }, (_, k) => 5001 + k);

      expect(await rows(() => world.store.artifacts.usage())).toBeLessThanOrEqual(3);
      expect((await world.store.artifacts.usage()).count).toBe(DOCUMENTS + 60);
      expect(await rows(() => world.store.artifacts.room(1000, 1))).toBeLessThanOrEqual(3);
      expect(await rows(() => world.rows.localBytes())).toBeLessThanOrEqual(5);
      const found = await world.store.artifacts.forMessages(window);
      expect(found.size).toBe(MESSAGES);
      expect([...found.values()].every((refs) => refs.length === 2)).toBe(true);
      expect(await rows(() => world.store.artifacts.forMessages(window))).toBeLessThanOrEqual(400);
      // The Drive's room question: the count that a refusal always takes, and the one an "ok" may take from the last.
      expect(await rows(() => desk.growthRoom(100, 100))).toBeLessThanOrEqual(30);
      expect(await rows(() => desk.growthRoom(100, 100))).toBeLessThanOrEqual(30);
      let made = 0;
      expect(
        await rows(() => world.store.artifacts.create({ id: `new${made++}`, title: "new", text: "new body", state: "ready", now: 9_500_000, outside: false })),
      ).toBeLessThanOrEqual(60);
      const got = await world.store.artifacts.get("real0x0");
      expect(await rows(() => world.store.artifacts.revise("real0x0", { text: "another body" }, got?.ref.version ?? 1, 9_600_000))).toBeLessThanOrEqual(80);
      // The Library's pages cost their own rows however deep they are.
      expect(await rows(() => world.store.artifacts.list({ limit: 50 }))).toBeLessThanOrEqual(120);
      expect(await rows(() => world.store.artifacts.list({ limit: 50, before: { changedAt: 1_000_000 + 5_000, id: "s5000" } }))).toBeLessThanOrEqual(120);
      // Settled and flipped: the move asks at each write whether anything waits, and nothing is read to answer it.
      sql.exec("UPDATE artifact_bodies SET blob = 'b', blob_ok = 1 WHERE blob_ok = 0");
      sql.exec("UPDATE artifact_thumbs SET blob = 't', blob_ok = 1 WHERE blob_ok = 0");
      sql.exec("UPDATE artifacts SET copied = 1 WHERE copied IS NULL");
      kv.put("drive_docs", { state: "flipped", since: 1, hold: false, flippedAt: rig.clock.at });
      world.rows.recount();
      expect(await rows(() => world.store.docsAccess.wordsToCopy(32))).toBeLessThanOrEqual(3);
      expect(await rows(() => rig.move.due())).toBeLessThanOrEqual(10);
      expect(await rows(() => rig.move.step())).toBeLessThanOrEqual(40);
    });
  }, 300_000);
});
