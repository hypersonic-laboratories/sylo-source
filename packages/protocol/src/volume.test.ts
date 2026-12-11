import { describe, expect, it } from "vitest";
import { done, driveCode, failed, hasRoom, isObjectName, newObjectName, newVolumeId, rangeIsWrong, readAll, scan, streamOf, type Volume } from "./volume.ts";

const random = (length: number): Uint8Array => new Uint8Array(length).fill(7);

describe("an object's name", () => {
  it("is slash-separated base64url segments, none empty, with no dot", () => {
    for (const name of ["a", "cloud/abc_-123", "u1/x/y", "blob-check/AAAA", "a/b/c/d"]) {
      expect(isObjectName(name), name).toBe(true);
    }
    for (const name of ["", "/a", "a/", "a//b", "../a", "a/../b", "a.b", "a b", "a?b", "é", `a/${"b".repeat(200)}`, "a/b/c/d/e"]) {
      expect(isObjectName(name), name).toBe(false);
    }
  });

  it("is at most four segments, so every name a volume takes is one its listing walks to", () => {
    expect(isObjectName("a/b/c/d")).toBe(true);
    expect(isObjectName("a/b/c/d/e")).toBe(false);
  });

  it("is drawn as the volume's prefix and 22 random characters", () => {
    const name = newObjectName("cloud", random);
    expect(name).toMatch(/^cloud\/[A-Za-z0-9_-]{22}$/);
    expect(isObjectName(name)).toBe(true);
    expect(newVolumeId(random)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(() => newObjectName("not a prefix", random)).toThrow();
  });
});

describe("failures", () => {
  it("map to the words Drive's callers hear", () => {
    const failure = (code: Parameters<typeof failed>[0]) => {
      const result = failed(code);
      return result.ok ? undefined : result.failure;
    };
    expect(driveCode(failure("full") ?? { code: "unavailable" })).toBe("drive_full");
    for (const code of ["too_large", "not_found", "rate_limited"] as const) {
      expect(driveCode(failure(code) ?? { code: "unavailable" })).toBe(code);
    }
    for (const code of ["unavailable", "digest_mismatch", "range", "invalid_name"] as const) {
      expect(driveCode(failure(code) ?? { code: "full" })).toBe("unavailable");
    }
  });

  it("carry a code and, when given, a retry time and a status, and nothing else", () => {
    expect(failed("rate_limited", { retryAfter: 3, status: 429 })).toEqual({ ok: false, failure: { code: "rate_limited", retryAfter: 3, status: 429 } });
    expect(failed("full")).toEqual({ ok: false, failure: { code: "full" } });
    expect(done(1)).toEqual({ ok: true, value: 1 });
  });
});

describe("room", () => {
  it("is not limited where the owner keeps no count, and is the limit less the count where it does", async () => {
    expect(await hasRoom(undefined, 10 ** 12)).toBe(true);
    const room = { capacity: 100, used: () => 90 };
    expect(await hasRoom(room, 10)).toBe(true);
    expect(await hasRoom(room, 11)).toBe(false);
  });
});

describe("streams", () => {
  it("read whole, and refuse past a limit", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(await readAll(streamOf(bytes))).toEqual(bytes);
    expect(await readAll(streamOf(new Uint8Array(0)))).toEqual(new Uint8Array(0));
    expect(await readAll(streamOf(bytes), 2)).toBeUndefined();
  });
});

describe("scan", () => {
  it("walks every page and returns the failure that ends it", async () => {
    const names = Array.from({ length: 5 }, (_, index) => `v/n${index}`);
    const volume = {
      async list(options?: { after?: string; limit?: number }) {
        const rest = names.filter((name) => options?.after === undefined || name > options.after).slice(0, 2);
        const more = names.filter((name) => options?.after === undefined || name > options.after).length > 2;
        return done({ objects: rest.map((name) => ({ name, size: 1 })), more });
      },
    } as unknown as Volume;
    const seen: string[] = [];
    const walk = scan(volume);
    for (let next = await walk.next(); !next.done; next = await walk.next()) {
      seen.push(next.value.name);
    }
    expect(seen).toEqual(names);
    const broken = { list: async () => failed("unavailable") } as unknown as Volume;
    const first = await scan(broken).next();
    expect(first).toEqual({ done: true, value: { code: "unavailable" } });
  });
});

describe("a byte range", () => {
  it("is whole numbers, from zero up, with an end past its start", () => {
    for (const range of [{ start: 0 }, { start: 0, end: 1 }, { start: 5, end: 6 }, { start: 2 ** 40, end: 2 ** 40 + 9 }]) {
      expect(rangeIsWrong(range), JSON.stringify(range)).toBe(false);
    }
    for (const range of [
      { start: -1 },
      { start: 0.5 },
      { start: Number.NaN },
      { start: 3, end: 3 },
      { start: 3, end: 2 },
      { start: 0, end: 2.5 },
      { start: 0, end: Number.POSITIVE_INFINITY },
      { start: 0, end: Number.NaN },
    ]) {
      expect(rangeIsWrong(range), String(range.start)).toBe(true);
    }
  });
});
