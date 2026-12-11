// The pairing routes as the app sends them: a joiner's with no credential at all and its ticket in the body, an approver's with the
// person's backend token and a proof over exactly the bytes sent, the edge's place token, and every answer read by the spec's schemas.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { PRODUCTION_LINK_HOST, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import type { FetchFn } from "../device/enroll.ts";
import { approvalRequest, approverBackend, joinerBackend, linkHostFor, type ProvenRequest } from "./backend.ts";

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

function server(answer: (seen: Seen) => Response): { readonly fetch: FetchFn; readonly seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const one: Seen = { url, method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>) }, body: init.body as string | undefined };
    seen.push(one);
    return answer(one);
  };
  return { fetch: fetchFn, seen };
}

const ID = new Uint8Array(16).fill(1);
const SHARE = new Uint8Array(32).fill(2);
const TICKET = new Uint8Array(32).fill(3);
const PLACE = { country: "MX", region: "Mexico City", city: "Mexico City", at: 1, key: "edge-1", sig: "A".repeat(86) };

describe("a joiner's requests", () => {
  it("carry no credential, and tie themselves to the pairing by the ticket in the body", async () => {
    const { fetch, seen } = server((one) => {
      if (one.url.endsWith("/v1/pairings")) {
        return Response.json({ id: encodeBase64url(ID), lookup: "K7MP", exp: 60_000 });
      }
      if (one.url.endsWith("/poll")) {
        return Response.json({ state: "answered", share: encodeBase64url(SHARE) });
      }
      return Response.json({});
    });
    const backend = joinerBackend({ apiOrigin: "https://api.example.com", edgeOrigin: "https://edge.example.com", fetch });
    expect(await backend.post({ id: ID, kind: "device", exp: 60_000, share: SHARE, ticket: TICKET })).toEqual({
      ok: true,
      value: { lookup: "K7MP", exp: 60_000 },
    });
    expect(await backend.poll(ID, TICKET)).toEqual({ ok: true, value: { state: "answered", share: SHARE } });
    expect(await backend.offer(ID, { ticket: TICKET, offer: new Uint8Array([9]), place: PLACE, share: SHARE })).toEqual({ ok: true, value: {} });
    expect(seen.map((one) => `${one.method} ${one.url}`)).toEqual([
      "POST https://api.example.com/v1/pairings",
      `POST https://api.example.com/v1/pairings/${encodeBase64url(ID)}/poll`,
      `POST https://api.example.com/v1/pairings/${encodeBase64url(ID)}/offer`,
    ]);
    for (const one of seen) {
      expect(Object.keys(one.headers)).toEqual(["content-type"]);
      expect(JSON.parse(one.body ?? "{}").ticket).toBe(encodeBase64url(TICKET));
    }
    expect(JSON.parse(seen[2]?.body ?? "{}")).toEqual({ ticket: encodeBase64url(TICKET), offer: "CQ", place: PLACE, share: encodeBase64url(SHARE) });
  });

  it("asks the edge for its place token, and reads a claim's transfer and session", async () => {
    const session = { session: encodeBase64url(new Uint8Array(32)), backendToken: "b", edgeToken: "e", expires: 9, user: "user-1" };
    const { fetch, seen } = server((one) =>
      one.url.endsWith("/v1/place") ? Response.json({ place: PLACE }) : Response.json({ state: "claimed", transfer: "CQ", session }),
    );
    const backend = joinerBackend({ apiOrigin: "https://api.example.com", edgeOrigin: "https://edge.example.com", fetch });
    expect(await backend.place()).toEqual({ ok: true, value: PLACE });
    expect(seen[0]?.url).toBe("https://edge.example.com/v1/place");
    expect(await backend.poll(ID, TICKET)).toEqual({ ok: true, value: { state: "claimed", transfer: new Uint8Array([9]), session } });
  });

  it("gives the backend's code for a refusal, `network` for no answer, and `unexpected` for an answer the spec doesn't have", async () => {
    const refusing = joinerBackend({
      apiOrigin: "https://api.example.com",
      edgeOrigin: "https://edge.example.com",
      fetch: async () => Response.json({ error: "pairing_not_found" }, { status: 404 }),
    });
    expect(await refusing.find("K7MP")).toEqual({ ok: false, code: "pairing_not_found" });
    const unreachable = joinerBackend({
      apiOrigin: "https://api.example.com",
      edgeOrigin: "https://edge.example.com",
      fetch: async () => {
        throw new TypeError("offline");
      },
    });
    expect(await unreachable.poll(ID, TICKET)).toEqual({ ok: false, code: "network" });
    const odd = joinerBackend({ apiOrigin: "https://api.example.com", edgeOrigin: "https://edge.example.com", fetch: async () => Response.json({ state: 3 }) });
    expect(await odd.poll(ID, TICKET)).toEqual({ ok: false, code: "unexpected" });
  });

  it("carries a rate_limited's Retry-After in milliseconds, where it gives whole seconds, and no wait otherwise", async () => {
    const answering = (headers: Record<string, string>) =>
      joinerBackend({
        apiOrigin: "https://api.example.com",
        edgeOrigin: "https://edge.example.com",
        fetch: async () => Response.json({ error: "rate_limited" }, { status: 429, headers }),
      });
    expect(await answering({ "retry-after": "42" }).poll(ID, TICKET)).toEqual({ ok: false, code: "rate_limited", retryAfter: 42_000 });
    expect(await answering({ "retry-after": "Fri, 16 Oct 2026 10:17:51 GMT" }).poll(ID, TICKET)).toEqual({ ok: false, code: "rate_limited" });
    expect(await answering({}).find("K7MP")).toEqual({ ok: false, code: "rate_limited" });
    const other = joinerBackend({
      apiOrigin: "https://api.example.com",
      edgeOrigin: "https://edge.example.com",
      fetch: async () => Response.json({ error: "pairing_not_found" }, { status: 404, headers: { "retry-after": "5" } }),
    });
    expect(await other.poll(ID, TICKET)).toEqual({ ok: false, code: "pairing_not_found" });
  });
});

describe("an approver's requests", () => {
  it("carry the backend token, and a proof over exactly the method, target and bytes sent", async () => {
    const { fetch, seen } = server(() => Response.json({}));
    const proven: ProvenRequest[] = [];
    const prove = async (request: ProvenRequest) => {
      proven.push(request);
      return { ok: true as const, proof: new Uint8Array([7, 7]) };
    };
    const backend = approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch });
    await backend.answer(ID, SHARE, prove);
    const body = { transfer: new Uint8Array([5]), device: new Uint8Array(16).fill(4) };
    await backend.approve(ID, body, prove);
    await backend.decline(ID, prove);
    for (const [index, one] of seen.entries()) {
      expect(one.headers.authorization).toBe("Bearer token-1");
      expect(one.headers["sylo-proof"]).toBe("Bwc");
      const request = proven[index];
      expect(one.url).toBe(`https://api.example.com${request?.target}`);
      expect(one.method).toBe(request?.method);
      expect(new TextEncoder().encode(one.body ?? "")).toEqual(request?.body);
    }
    expect(proven[1]).toEqual(approvalRequest(ID, body));
    expect(seen[2]?.method).toBe("DELETE");
    expect(seen[2]?.body).toBeUndefined();
  });

  it("sends the head that adds the device with the approval, and a proof over exactly what was sent", async () => {
    const { fetch, seen } = server(() => Response.json({}));
    const proven: ProvenRequest[] = [];
    const prove = async (request: ProvenRequest) => {
      proven.push(request);
      return { ok: true as const, proof: new Uint8Array([7, 7]) };
    };
    const backend = approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch });
    const body = { transfer: new Uint8Array([5]), device: new Uint8Array(16).fill(4), head: new Uint8Array([9, 9]) };
    expect(await backend.approve(ID, body, prove)).toEqual({ ok: true, value: {} });
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ transfer: "BQ", device: encodeBase64url(body.device), head: "CQk" });
    expect(proven[0]).toEqual(approvalRequest(ID, body));
    expect(new TextEncoder().encode(seen[0]?.body ?? "")).toEqual(proven[0]?.body);
  });

  it("says `web: true` in the approval of a web computer, inside the proof's bytes, and nowhere else", async () => {
    const { fetch, seen } = server(() => Response.json({}));
    const proven: ProvenRequest[] = [];
    const prove = async (request: ProvenRequest) => {
      proven.push(request);
      return { ok: true as const, proof: new Uint8Array([7, 7]) };
    };
    const backend = approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch });
    const body = { transfer: new Uint8Array([5]), device: new Uint8Array(16).fill(4), head: new Uint8Array([9, 9]), web: true as const };
    await backend.approve(ID, body, prove);
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ transfer: "BQ", device: encodeBase64url(body.device), head: "CQk", web: true });
    expect(new TextEncoder().encode(seen[0]?.body ?? "")).toEqual(proven[0]?.body);
    const { web: _web, ...plain } = body;
    await backend.approve(ID, plain, prove);
    expect(JSON.parse(seen[1]?.body ?? "{}")).not.toHaveProperty("web");
  });

  it("approves a web login with the grant in place of a device, after putting its deposit with a proof over exactly what was sent", async () => {
    const grant = new Uint8Array(40).fill(6);
    const { fetch, seen } = server((one) =>
      one.url.endsWith("/v1/deposits") ? Response.json({ intent: encodeBase64url(new Uint8Array(32)), at: 1 }) : Response.json({}),
    );
    const proven: ProvenRequest[] = [];
    const prove = async (request: ProvenRequest) => {
      proven.push(request);
      return { ok: true as const, proof: new Uint8Array([7, 7]) };
    };
    const backend = approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch });
    expect(await backend.deposit(grant, new Uint8Array([8]), prove)).toEqual({ ok: true, value: {} });
    const body = { transfer: new Uint8Array([5]), grant };
    expect(await backend.approve(ID, body, prove)).toEqual({ ok: true, value: {} });
    expect(seen.map((one) => `${one.method} ${one.url}`)).toEqual([
      "POST https://api.example.com/v1/deposits",
      `POST https://api.example.com/v1/pairings/${encodeBase64url(ID)}/approval`,
    ]);
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({ intent: encodeBase64url(grant), deposit: "CA" });
    expect(JSON.parse(seen[1]?.body ?? "{}")).toEqual({ transfer: "BQ", grant: encodeBase64url(grant) });
    expect(proven[1]).toEqual(approvalRequest(ID, body));
    for (const [index, one] of seen.entries()) {
      expect(new TextEncoder().encode(one.body ?? "")).toEqual(proven[index]?.body);
    }
  });

  it("reads why the backend refused a request proof: the detail of a proof_refused, and the error of any other refusal", async () => {
    const prove = async () => ({ ok: true as const, proof: new Uint8Array([9]) });
    const body = { transfer: new Uint8Array([5]), device: ID, head: new Uint8Array([6]) };
    for (const detail of ["stale_statement", "head_used", "wrong_key_role"]) {
      const { fetch } = server(() => Response.json({ error: "proof_refused", detail }, { status: 401 }));
      const backend = approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch });
      expect(await backend.approve(ID, body, prove)).toEqual({ ok: false, code: detail });
    }
    const bare = server(() => Response.json({ error: "proof_refused" }, { status: 401 }));
    const other = server(() => Response.json({ error: "pairing_not_found", detail: "stale_statement" }, { status: 404 }));
    const ask = (fetch: FetchFn) =>
      approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch }).approve(ID, body, prove);
    expect(await ask(bare.fetch)).toEqual({ ok: false, code: "proof_refused" });
    expect(await ask(other.fetch)).toEqual({ ok: false, code: "pairing_not_found" });
  });

  it("sends nothing when the proof isn't made, and says why", async () => {
    const { fetch, seen } = server(() => Response.json({}));
    const backend = approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch });
    const answer = await backend.approve(ID, { transfer: new Uint8Array([5]), device: ID }, async () => ({ ok: false, code: "cancelled" }));
    expect(answer).toEqual({ ok: false, code: "cancelled" });
    expect(seen).toEqual([]);
  });

  it("reads a pairing with the joiner's share, its offer and its place", async () => {
    const { fetch } = server(() =>
      Response.json({
        id: encodeBase64url(ID),
        kind: "device",
        initiator: "approver",
        exp: 5,
        state: "offered",
        share: encodeBase64url(SHARE),
        offer: "CQ",
        place: { country: "MX", city: "Mexico City" },
      }),
    );
    const backend = approverBackend({ apiOrigin: "https://api.example.com", backendToken: async () => "token-1", fetch });
    expect(await backend.get(ID)).toEqual({
      ok: true,
      value: {
        id: ID,
        kind: "device",
        initiator: "approver",
        exp: 5,
        state: "offered",
        share: SHARE,
        offer: decodeBase64url("CQ"),
        place: { country: "MX", city: "Mexico City" },
      },
    });
  });
});

describe("the link host", () => {
  it("is staging's for a staging build, production's for a production one, and none for a local one or a name it doesn't know", () => {
    expect(linkHostFor("staging")).toBe(STAGING_LINK_HOST);
    expect(linkHostFor("production")).toBe(PRODUCTION_LINK_HOST);
    expect(linkHostFor("local")).toBeUndefined();
    for (const other of ["", "preview", "Production", "constructor", "toString"]) {
      expect(linkHostFor(other), other).toBeUndefined();
    }
  });
});
