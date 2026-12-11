// The connected accounts' listing pages to its last page whatever a person has connected, and refuses a backend whose cursor does not move on.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { type ConnectionsDevice, listConnections } from "./accounts.ts";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const ORIGIN = "https://api.example.com";
/** `list_records` serves 100 to a page by default (backend API spec, rule 45). */
const PAGE = 100;

const connection = (i: number) => `c${String(i).padStart(21, "0")}`;

/** A device that opens an envelope as the connection record it carries: the crypto core's work, stood in for. */
const device: ConnectionsDevice = {
  hasEpoch: () => true,
  headAddingEpoch: () => undefined,
  dropLapsedAt: async () => true,
  adoptChain: async () => true,
  openRecord: (_scope, ctx) =>
    new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        provider: "gmail",
        connection: ctx.id,
        label: `person${ctx.id}@example.com`,
        subject: "1",
        level: "draft",
        scopes: ["openid"],
        connectedAt: NOW,
        generation: 1,
        access: "a",
        accessExpires: NOW + 3_600_000,
      }),
    ),
};

const one = (i: number) => ({
  scope: "connectors",
  kind: "connection",
  id: connection(i),
  version: 1,
  at: NOW,
  envelope: encodeBase64url(new Uint8Array([7])),
});

function backend(total: number) {
  const asked: string[] = [];
  const fetch: FetchFn = async (url) => {
    asked.push(String(url));
    const after = new URL(url).searchParams.get("after");
    const from = after === null ? 0 : Number(after.slice(1)) + 1;
    const last = Math.min(from + PAGE, total);
    const records = Array.from({ length: last - from }, (_, i) => ({
      scope: "connectors",
      kind: "connection",
      id: connection(from + i),
      version: 1,
      at: NOW,
      envelope: encodeBase64url(new Uint8Array([7])),
    }));
    return Response.json({ records, ...(last < total ? { next: connection(last - 1) } : {}) });
  };
  return { asked, target: { origin: ORIGIN, backendToken: async () => "token", fetch } };
}

describe("the connected accounts", () => {
  it("come back whole for a person with 5,000, at the backend's page size of 100", async () => {
    const { target, asked } = backend(5000);
    const views = await listConnections(target, device);
    expect(views).toHaveLength(5000);
    expect(new Set(views.map((view) => view.id)).size).toBe(5000);
    expect(asked).toHaveLength(50);
  });

  it("are refused when the cursor does not move on, after the second ask", async () => {
    const asked: string[] = [];
    const fetch: FetchFn = async (url) => {
      asked.push(String(url));
      return Response.json({ records: [one(asked.length)], next: connection(99) });
    };
    await expect(listConnections({ origin: ORIGIN, backendToken: async () => "token", fetch }, device)).rejects.toMatchObject({
      name: "BackendUnreachable",
      code: "list:cursor",
    });
    expect(asked).toHaveLength(2);
  });

  it("are refused when the cursor goes back", async () => {
    let n = 0;
    const fetch: FetchFn = async () => Response.json({ records: [one(n)], next: connection([200, 300, 200][n++] ?? 200) });
    await expect(listConnections({ origin: ORIGIN, backendToken: async () => "token", fetch }, device)).rejects.toMatchObject({ code: "list:cursor" });
  });

  it("are refused at the first page that holds no record and names a next, not read on for ever", async () => {
    const asked: string[] = [];
    const fetch: FetchFn = async (url) => {
      asked.push(String(url));
      if (asked.length > 3000) {
        throw new Error("a listing that never ends was still being read");
      }
      return Response.json({ records: [], next: connection(asked.length) });
    };
    await expect(listConnections({ origin: ORIGIN, backendToken: async () => "token", fetch }, device)).rejects.toMatchObject({ code: "list:empty" });
    expect(asked).toHaveLength(1);
  });

  it("are read on past a page whose records all fail to open, since the backend held some", async () => {
    const closed: ConnectionsDevice = { ...device, openRecord: () => undefined };
    const asked: string[] = [];
    const fetch: FetchFn = async (url) => {
      asked.push(String(url));
      return Response.json({ records: [one(asked.length)], ...(asked.length < 3 ? { next: connection(asked.length) } : {}) });
    };
    expect(await listConnections({ origin: ORIGIN, backendToken: async () => "token", fetch }, closed)).toEqual([]);
    expect(asked).toHaveLength(3);
  });

  it("are refused at the page bound by a backend that never ends, one record a page", async () => {
    const asked: string[] = [];
    const fetch: FetchFn = async (url) => {
      asked.push(String(url));
      if (asked.length > 3000) {
        throw new Error("a listing that never ends was still being read");
      }
      return Response.json({ records: [one(asked.length)], next: connection(asked.length) });
    };
    await expect(listConnections({ origin: ORIGIN, backendToken: async () => "token", fetch }, device)).rejects.toMatchObject({ code: "list:pages" });
    expect(asked).toHaveLength(1000);
  });
});
