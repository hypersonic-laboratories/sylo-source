// The device list's reads (the sealed records, the chain of heads) page to their last page whatever the account holds: no count of pages stops them,
// and a backend whose cursor does not move on, or comes back, is refused rather than followed.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { devicesRoutes } from "./backend.ts";

const ORIGIN = "https://api.example.com";
const EDGE = "https://edge.example.com";
/** `list_records`, `get_bundle` and `edge_heads` serve 100 to a page by default (backend API spec, rules 23, 45 and 94). */
const PAGE = 100;

const recordId = (i: number) => `d${String(i).padStart(6, "0")}`;
const head = (i: number) => encodeBase64url(new Uint8Array([1, i % 256, Math.floor(i / 256)]));

/** A backend holding `records` device records and `heads` chain heads, serving them as the spec says, and every URL it was asked. */
function backend(counts: { records?: number; heads?: number }) {
  const asked: string[] = [];
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    const { pathname, searchParams } = new URL(url);
    if (pathname.startsWith("/v1/records/")) {
      const total = counts.records ?? 0;
      const after = searchParams.get("after");
      const from = after === null ? 0 : Number(after.slice(1)) + 1;
      const last = Math.min(from + PAGE, total);
      const records = Array.from({ length: last - from }, (_, i) => ({
        scope: "core",
        kind: "device",
        id: recordId(from + i),
        version: 1,
        at: 1,
        envelope: encodeBase64url(new Uint8Array([7])),
      }));
      return Response.json({ records, ...(last < total ? { next: recordId(last - 1) } : {}) });
    }
    const total = counts.heads ?? 0;
    const from = Number(searchParams.get("from") ?? "0");
    const last = Math.min(from + PAGE, total);
    return Response.json({ heads: Array.from({ length: Math.max(0, last - from) }, (_, i) => head(from + i)), ...(last < total ? { next: last } : {}) });
  };
  return { asked, routes: devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => "token", fetch }) };
}

/** A backend that answers every ask with one entry and the next cursors given, then the last again. */
function stuck(cursors: readonly (string | number)[], kind: "records" | "heads") {
  const asked: string[] = [];
  let n = 0;
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    const next = cursors[Math.min(n++, cursors.length - 1)];
    const record = { scope: "core", kind: "device", id: recordId(n), version: 1, at: 1, envelope: encodeBase64url(new Uint8Array([7])) };
    return kind === "records" ? Response.json({ records: [record], next }) : Response.json({ heads: [head(n)], next });
  };
  return { asked, routes: devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => "token", fetch }) };
}

/** A backend that never ends: every page holds no entry and names a higher next cursor than the one asked from. */
function endlessEmpty(kind: "records" | "heads") {
  const asked: string[] = [];
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    if (asked.length > 3000) {
      throw new Error("a listing that never ends was still being read");
    }
    const n = asked.length;
    return kind === "records" ? Response.json({ records: [], next: recordId(n) }) : Response.json({ heads: [], next: n });
  };
  return { asked, routes: devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => "token", fetch }) };
}

/** A backend that never ends: every page holds one entry and names a higher next cursor. */
function endlessOne(kind: "records" | "heads") {
  const asked: string[] = [];
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    if (asked.length > 3000) {
      throw new Error("a listing that never ends was still being read");
    }
    const n = asked.length;
    const record = { scope: "core", kind: "device", id: recordId(n), version: 1, at: 1, envelope: encodeBase64url(new Uint8Array([7])) };
    return kind === "records" ? Response.json({ records: [record], next: recordId(n) }) : Response.json({ heads: [head(n)], next: n });
  };
  return { asked, routes: devicesRoutes({ origin: ORIGIN, edgeOrigin: EDGE, backendToken: async () => "token", fetch }) };
}

describe("the device records", () => {
  it("come back whole for an account with 5,000, at the backend's page size of 100", async () => {
    const { routes, asked } = backend({ records: 5000 });
    const read = await routes.records("device");
    expect(read.ok && read.value.map((record) => record.id)).toEqual(Array.from({ length: 5000 }, (_, i) => recordId(i)));
    expect(asked).toHaveLength(50);
  });

  it("are refused when the cursor does not move on, after the second ask", async () => {
    const { routes, asked } = stuck(["d000099"], "records");
    expect(await routes.records("device")).toEqual({ ok: false, code: "unexpected" });
    expect(asked).toHaveLength(2);
  });

  it("are refused when the cursor goes back to one already asked", async () => {
    const { routes, asked } = stuck(["d000200", "d000300", "d000200"], "records");
    expect(await routes.records("device")).toEqual({ ok: false, code: "unexpected" });
    expect(asked).toHaveLength(3);
  });

  it("are refused at the first empty page that names a next, not read on for ever", async () => {
    const { routes, asked } = endlessEmpty("records");
    expect(await routes.records("device")).toEqual({ ok: false, code: "unexpected" });
    expect(asked).toHaveLength(1);
  });

  it("are refused at the page bound by a backend that never ends, one entry a page", async () => {
    const { routes, asked } = endlessOne("records");
    expect(await routes.records("device")).toEqual({ ok: false, code: "unexpected" });
    expect(asked).toHaveLength(1000);
  });
});

describe("the chain of heads", () => {
  it("comes back whole at the spec's most, 1000 heads", async () => {
    const { routes, asked } = backend({ heads: 1000 });
    const read = await routes.chain();
    expect(read.ok && read.value).toHaveLength(1000);
    expect(asked).toHaveLength(10);
  });

  it("is refused past the 1000 heads a chain can hold", async () => {
    expect(await backend({ heads: 1001 }).routes.chain()).toEqual({ ok: false, code: "unexpected" });
  });

  it("is refused when the cursor does not move on", async () => {
    const { routes, asked } = stuck([0], "heads");
    expect(await routes.chain()).toEqual({ ok: false, code: "unexpected" });
    expect(asked).toHaveLength(1);
    const edge = stuck([5], "heads");
    expect(await edge.routes.edgeHeads(new Uint8Array(32), 5)).toEqual({ ok: false, code: "unexpected" });
    expect(edge.asked).toHaveLength(1);
  });

  it("is refused at the first empty page that names a next, by the chain and by the edge", async () => {
    const chain = endlessEmpty("heads");
    expect(await chain.routes.chain()).toEqual({ ok: false, code: "unexpected" });
    expect(chain.asked).toHaveLength(1);
    const edge = endlessEmpty("heads");
    expect(await edge.routes.edgeHeads(new Uint8Array(32), 5)).toEqual({ ok: false, code: "unexpected" });
    expect(edge.asked).toHaveLength(1);
  });

  it("is refused by a backend that never ends, one head a page, at the 1000 heads a chain can hold", async () => {
    const { routes, asked } = endlessOne("heads");
    expect(await routes.chain()).toEqual({ ok: false, code: "unexpected" });
    expect(asked.length).toBeLessThanOrEqual(1001);
  });

  it("comes from the edge, from the head asked for on", async () => {
    const edge = backend({ heads: 450 });
    const read = await edge.routes.edgeHeads(new Uint8Array(32), 150);
    expect(read.ok && read.value).toHaveLength(300);
    expect(edge.asked.map((url) => new URL(url).searchParams.get("from"))).toEqual(["150", "250", "350"]);
  });
});
