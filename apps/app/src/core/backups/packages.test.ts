// The backend's listing of the account's package blobs: an app request with the person's backend token, read page by page and strictly.
import { describe, expect, it } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { listPackages } from "./packages.ts";

const P = "AAAAAAAAAAAAAAAAAAAAAA";
const ORIGIN = "https://api.example.com";
const one = (id: string) => ({ id: `pkg-${P}-${id}`, size: 1, at: 1 });

function backend(pages: readonly unknown[], status = 200) {
  const asked: { url: string; authorization: string | undefined; method: string | undefined }[] = [];
  let n = 0;
  const fetch: FetchFn = async (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    asked.push({ url: String(url), authorization: headers.authorization, method: init?.method });
    const body = pages[Math.min(n++, pages.length - 1)];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { target: { origin: ORIGIN, backendToken: async () => "token", fetch }, asked };
}

describe("listing the packages", () => {
  it("reads every page, with the backend token, after the last id given", async () => {
    const { target, asked } = backend([
      { stored: [{ id: `pkg-${P}-0`, size: 10, at: 1 }], next: `pkg-${P}-0` },
      { stored: [{ id: `pkg-${P}-m`, size: 2, at: 3 }] },
    ]);
    expect(await listPackages(target)).toEqual({
      ok: true,
      stored: [
        { id: `pkg-${P}-0`, size: 10, at: 1 },
        { id: `pkg-${P}-m`, size: 2, at: 3 },
      ],
    });
    expect(asked).toEqual([
      { url: `${ORIGIN}/v1/packages?limit=1000`, authorization: "Bearer token", method: "GET" },
      { url: `${ORIGIN}/v1/packages?after=pkg-${P}-0&limit=1000`, authorization: "Bearer token", method: "GET" },
    ]);
  });

  it("is empty when the backend stores none", async () => {
    expect(await listPackages(backend([{ stored: [] }]).target)).toEqual({ ok: true, stored: [] });
  });

  it("says the backend's code for a refusal, and unexpected for an answer that doesn't read", async () => {
    expect(await listPackages(backend([{ error: "rate_limited" }], 429).target)).toEqual({ ok: false, code: "rate_limited" });
    expect(await listPackages(backend([{ error: "Not A Code" }], 500).target)).toEqual({ ok: false, code: "unexpected" });
    expect(await listPackages(backend([{ stored: [{ id: `pkg-${P}-m`, size: 0, at: 1 }] }]).target)).toEqual({ ok: false, code: "unexpected" });
  });

  it("says network when the backend can't be reached", async () => {
    const target = { origin: ORIGIN, backendToken: async () => "token", fetch: (() => Promise.reject(new Error("offline"))) as FetchFn };
    expect(await listPackages(target)).toEqual({ ok: false, code: "network" });
  });

  it("reads a long listing whole: 12,000 packages at the backend's page size of 1000", async () => {
    // rule 168: ids in ascending order, at most `limit` (1 to 1000) after the id `after`, `next` the last id given while more follow
    const ids = Array.from({ length: 12_000 }, (_, i) => `pkg-${P}-${String(i).padStart(6, "0")}`);
    const asked: string[] = [];
    const fetch: FetchFn = async (url) => {
      asked.push(String(url));
      const query = new URL(url).searchParams;
      const after = query.get("after");
      const limit = Number(query.get("limit"));
      const from = after === null ? 0 : ids.findIndex((id) => id > after);
      const items = ids.slice(from, from + Math.min(limit, 1000));
      const more = from + items.length < ids.length;
      return Response.json({ stored: items.map((id, i) => ({ id, size: 10, at: from + i + 1 })), ...(more ? { next: items.at(-1) } : {}) });
    };
    const listed = await listPackages({ origin: ORIGIN, backendToken: async () => "token", fetch });
    expect(listed.ok && listed.stored.map((each) => each.id)).toEqual(ids);
    expect(asked).toHaveLength(12);
  });

  it("refuses a next that does not move on, or comes back, after as few asks as it takes to see it", async () => {
    const same = backend([{ stored: [one("x")], next: "x" }]);
    expect(await listPackages(same.target)).toEqual({ ok: false, code: "unexpected" });
    expect(same.asked.length).toBe(2);
    const back = backend([
      { stored: [one("a")], next: "p5" },
      { stored: [one("b")], next: "p3" },
      { stored: [one("c")], next: "p5" },
    ]);
    expect(await listPackages(back.target)).toEqual({ ok: false, code: "unexpected" });
    expect(back.asked.length).toBe(2);
  });

  it("is unexpected at the first empty page that names a next, and at the page bound for one that never ends", async () => {
    const empty = backend([{ stored: [], next: "p1" }]);
    expect(await listPackages(empty.target)).toEqual({ ok: false, code: "unexpected" });
    expect(empty.asked).toHaveLength(1);
    const asked: string[] = [];
    const fetch: FetchFn = async (url) => {
      asked.push(String(url));
      if (asked.length > 3000) {
        throw new Error("a listing that never ends was still being read");
      }
      const id = `pkg-${P}-${String(asked.length).padStart(6, "0")}`;
      return Response.json({ stored: [{ id, size: 1, at: 1 }], next: id });
    };
    expect(await listPackages({ origin: ORIGIN, backendToken: async () => "token", fetch })).toEqual({ ok: false, code: "unexpected" });
    expect(asked).toHaveLength(1000);
  });
});
