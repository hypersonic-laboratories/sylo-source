// A person's bucket as a volume through the computer's keeper (the home spec, rule 76): the volume's own words for what the keeper answers, a place that
// does not answer as `away`, and only a place's id and a blob's id in what the runtime sends (guards N1 and N11).
import { readAll, streamOf } from "@sylo/protocol/volume";
import { describe, expect, it } from "vitest";
import { FakeKeeper } from "../test-keeper.ts";
import { keeperVolume } from "./keeper-volume.ts";

const NAME = "bl/blob-1";

async function digestOf(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

function volumeOf(keeper: FakeKeeper, capacity = 1000) {
  const bucket = keeper.add("AAAAAAAAAAAAAAAAAAAAAA", { capacity });
  return { bucket, volume: keeperVolume({ id: bucket.id, keeper, room: { capacity, used: () => 0 } }) };
}

describe("keeperVolume", () => {
  it("puts, reads, measures and removes an object, and names none of them but by the place's id and the blob's id", async () => {
    const keeper = new FakeKeeper();
    const { bucket, volume } = volumeOf(keeper);
    const bytes = new TextEncoder().encode("sealed bytes");
    expect((await volume.put(NAME, streamOf(bytes), bytes.length, await digestOf(bytes))).ok).toBe(true);
    expect([...bucket.objects.keys()]).toEqual(["blob-1"]);
    const read = await volume.get(NAME);
    expect(read.ok && (await readAll(read.value))).toEqual(bytes);
    const head = await volume.head(NAME);
    expect(head).toMatchObject({ ok: true, value: { size: bytes.length } });
    expect(await volume.head("bl/blob-2")).toMatchObject({ ok: true, value: null });
    expect((await volume.delete(NAME)).ok).toBe(true);
    expect(bucket.objects.size).toBe(0);
    // N11: every path is /place/<id>/<blob id>, and nothing the runtime sends is a key, an address, a bucket or a folder.
    for (const call of keeper.seen) {
      expect(call.path).toMatch(/^\/place\/AAAAAAAAAAAAAAAAAAAAAA\/[A-Za-z0-9_-]+$/);
      expect(call.headers.filter((header) => !["x-sylo-sha256", "range", "content-type", "content-length"].includes(header))).toEqual([]);
    }
  });

  it("refuses a name that is not a blob's, bytes that are not the digest, and a put the room cannot take, before the keeper hears of it", async () => {
    const keeper = new FakeKeeper();
    const { volume } = volumeOf(keeper, 10);
    const bytes = new Uint8Array(8).fill(7);
    expect(await volume.put("../escape", streamOf(bytes), bytes.length, await digestOf(bytes))).toMatchObject({ ok: false, failure: { code: "invalid_name" } });
    expect(await volume.put("xx/blob-1", streamOf(bytes), bytes.length, await digestOf(bytes))).toMatchObject({ ok: false, failure: { code: "invalid_name" } });
    expect(await volume.put(NAME, streamOf(bytes), bytes.length, await digestOf(new Uint8Array(8)))).toMatchObject({
      ok: false,
      failure: { code: "digest_mismatch" },
    });
    const big = new Uint8Array(11);
    expect(await volume.put(NAME, streamOf(big), big.length, await digestOf(big))).toMatchObject({ ok: false, failure: { code: "full" } });
    expect(keeper.seen).toEqual([]);
  });

  it("is away when the keeper or the bucket does not answer, ready again when it does, and says what the keeper refused in the volume's words", async () => {
    const keeper = new FakeKeeper();
    const { bucket, volume } = volumeOf(keeper);
    const bytes = new TextEncoder().encode("x");
    const digest = await digestOf(bytes);
    bucket.away = true;
    expect(await volume.get(NAME)).toMatchObject({ ok: false, failure: { code: "unavailable" } });
    expect((await volume.space()).state).toBe("away");
    bucket.away = false;
    expect(await volume.get(NAME)).toMatchObject({ ok: false, failure: { code: "not_found" } });
    expect((await volume.space()).state).toBe("ready");
    expect((await volume.put(NAME, streamOf(bytes), bytes.length, digest)).ok).toBe(true);
    expect(await volume.put(NAME, streamOf(bytes), bytes.length, digest)).toMatchObject({ ok: false, failure: { code: "exists" } });
    bucket.full = true;
    expect(await volume.put("bl/blob-2", streamOf(bytes), bytes.length, digest)).toMatchObject({ ok: false, failure: { code: "full" } });
  });

  it("asks for a range with the inclusive end the keeper takes, and refuses a wrong one itself", async () => {
    const keeper = new FakeKeeper();
    const { volume } = volumeOf(keeper);
    expect(await volume.get(NAME, { start: 5, end: 2 })).toMatchObject({ ok: false, failure: { code: "range" } });
    await volume.get(NAME, { start: 2, end: 6 });
    expect(keeper.seen).toHaveLength(1);
    expect(keeper.seen[0]?.headers).toContain("range");
  });
});
