// Review guard for #2220 (spec §2: "1,000,000 bytes padded plus the envelope header stays under the backend's 1 MiB envelope limit even if every key falls in
// one bucket"). An app can choose keys that all fall in one bucket (SHA-256 is public) and values whose JSON is all escapes; the bucket's plaintext encodes each
// value's JSON text again, so what the app's room counts is about half of what is sealed. Red on e090ced: 655,516 counted bytes seal to a 1,314,907-byte envelope.
import { expect, it } from "vitest";
import { bucketOf, type KvChange } from "./sealed-app-kv.ts";
import { inKvWorld } from "./test-app-kv.ts";

const ENVELOPE_LIMIT = 1_048_576;

it("store.envelope-bound: whatever the app's room lets one bucket hold, its envelope stays within the backend's 1 MiB, or the commit is refused", async () => {
  await inKvWorld(async (world) => {
    const vjson = JSON.stringify("\\".repeat(8191)); // 16384 bytes, the most a value may be
    const changes = new Map<string, KvChange>();
    let counted = 0;
    for (let i = 0; ; i++) {
      const key = `k${i}`;
      if ((await bucketOf(key)) !== 0) {
        continue;
      }
      if (counted + key.length + vjson.length > 1_000_000) {
        break;
      }
      changes.set(key, { bucket: 0, value: vjson });
      counted += key.length + vjson.length;
    }
    const applied = world.kv.apply("some-app", changes, { keys: 1000, bytes: 1_000_000 });
    if (applied.outcome === "done") {
      const row = world.storage.sql.exec("SELECT coalesce(max(length(envelope)), 0) AS n FROM outbox WHERE kind = 'app-kv'").one();
      expect(Number(row.n)).toBeLessThanOrEqual(ENVELOPE_LIMIT);
    }
  });
});
