// The people routes against a stand-in backend that decodes each request as the backend's rule 10 does (`decodeRequest`, the spec's own
// schemas and its proof rule), so what the app sends is what the spec takes: the path, the query, the body and the proof's members.
import { decodeRequest } from "@sylo/protocol/api/routes";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { NoCredentials } from "../chat/connection.ts";
import { type PeopleSigner, peopleBackend } from "./backend.ts";

const ORIGIN = "https://api.example.com";
// made-up account ids: b64u of 32 bytes
const ME = new Uint8Array(32).fill(7);
const THEM = `${"Q".repeat(42)}E`;
const OTHER = `${"g".repeat(42)}A`;

interface Signed {
  readonly method: string;
  readonly target: string;
  readonly body: string;
}

/** A device that signs every proof it is asked for as the bytes of what it signed, so the stand-in can read them back. */
function signer(): PeopleSigner & { readonly signed: Signed[] } {
  const signed: Signed[] = [];
  return {
    signed,
    account: () => ME,
    requestProof: (request) => {
      signed.push({ method: request.method, target: request.target, body: new TextDecoder().decode(request.body) });
      return new TextEncoder().encode(`${request.method} ${request.target}`);
    },
  };
}

interface Taken {
  readonly method: string;
  readonly target: string;
  readonly proof: string | undefined;
  readonly body: unknown;
}

function standIn(answer: (taken: Taken) => Response) {
  const taken: Taken[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const target = url.slice(ORIGIN.length);
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer backend-token");
    const proofHeader = headers.get("sylo-proof") ?? undefined;
    const method = init.method ?? "GET";
    const decoded = decodeRequest({
      credentials: "bearer",
      method,
      target,
      body: init.body === undefined ? undefined : String(init.body),
      ...(proofHeader === undefined ? {} : { proof: proofHeader }),
    });
    if (!decoded.ok) {
      return Response.json({ error: decoded.code }, { status: 400 });
    }
    const proof = proofHeader === undefined ? undefined : new TextDecoder().decode(decodeBase64url(proofHeader));
    const one = { method, target, proof, body: decoded.body };
    taken.push(one);
    return answer(one);
  };
  return { taken, fetch };
}

function backend(fetch: (url: string, init: RequestInit) => Promise<Response>, device: PeopleSigner | undefined = signer()) {
  return peopleBackend(async () => device, { origin: ORIGIN, backendToken: async () => "backend-token", fetch });
}

describe("blocks", () => {
  it("lists every page of the person's blocks, following `next`", async () => {
    const stand = standIn((taken) =>
      taken.target.includes("after=")
        ? Response.json({ blocks: [{ account: OTHER, at: 2 }] })
        : Response.json({ blocks: [{ account: THEM, at: 1 }], next: THEM }),
    );
    const listed = await backend(stand.fetch).listBlocks();
    expect(listed).toEqual({
      ok: true,
      value: [
        { account: THEM, at: 1 },
        { account: OTHER, at: 2 },
      ],
    });
    expect(stand.taken.map((t) => [t.method, t.target, t.proof])).toEqual([
      // biome-ignore lint/security/noSecrets: a route's path and query, not a secret.
      ["GET", "/v1/blocks?limit=1000", undefined],
      ["GET", `/v1/blocks?after=${THEM}&limit=1000`, undefined],
    ]);
  });

  it("answers an empty list as empty", async () => {
    const stand = standIn(() => Response.json({ blocks: [] }));
    expect(await backend(stand.fetch).listBlocks()).toEqual({ ok: true, value: [] });
  });

  it("blocks with this device's proof for exactly that request, and no body", async () => {
    const device = signer();
    const stand = standIn(() => Response.json({ account: THEM, at: 5 }));
    expect(await backend(stand.fetch, device).block(THEM)).toEqual({ ok: true, value: { account: THEM, at: 5 } });
    expect(stand.taken).toEqual([{ method: "PUT", target: `/v1/blocks/${THEM}`, proof: `PUT /v1/blocks/${THEM}`, body: null }]);
    expect(device.signed).toEqual([{ method: "PUT", target: `/v1/blocks/${THEM}`, body: "" }]);
  });

  it("unblocks with this device's proof", async () => {
    const stand = standIn(() => Response.json({}));
    expect(await backend(stand.fetch).unblock(THEM)).toEqual({ ok: true, value: null });
    expect(stand.taken.map((t) => [t.method, t.target, t.proof])).toEqual([["DELETE", `/v1/blocks/${THEM}`, `DELETE /v1/blocks/${THEM}`]]);
  });

  it("sends nothing to write when this device can't sign for the account", async () => {
    const stand = standIn(() => Response.json({}));
    const none = peopleBackend(async () => undefined, { origin: ORIGIN, backendToken: async () => "backend-token", fetch: stand.fetch });
    expect(await none.unblock(THEM)).toEqual({ ok: false, reason: "no_device" });
    expect(stand.taken).toEqual([]);
  });

  it("passes a refusal's code on, and reads a missing session as signed out", async () => {
    const refused = standIn(() => Response.json({ error: "own_account" }, { status: 400 }));
    expect(await backend(refused.fetch).block(THEM)).toEqual({ ok: false, reason: "refused", code: "own_account" });
    const gone = standIn(() => Response.json({ error: "unauthenticated" }, { status: 401 }));
    expect(await backend(gone.fetch).listBlocks()).toEqual({ ok: false, reason: "signed_out" });
    const ended = peopleBackend(async () => signer(), {
      origin: ORIGIN,
      backendToken: () => Promise.reject(new NoCredentials("signed_out")),
      fetch: refused.fetch,
    });
    expect(await ended.unblock(THEM)).toEqual({ ok: false, reason: "signed_out" });
  });

  it("reads an answer it can't parse, or a failed request, as no answer", async () => {
    const odd = standIn(() => Response.json({ blocks: [{ account: "short", at: 1 }] }));
    expect(await backend(odd.fetch).listBlocks()).toEqual({ ok: false, reason: "network" });
    const down = backend(() => Promise.reject(new TypeError("offline")));
    expect(await down.block(THEM)).toEqual({ ok: false, reason: "network" });
  });
});

describe("standing and the Terms record", () => {
  it("reads the person's standing", async () => {
    const stand = standIn(() => Response.json({ restricted: false, terms: { version: "2026-10-17", at: 3 }, required: "2026-11-19" }));
    expect(await backend(stand.fetch).standing()).toEqual({
      ok: true,
      value: { restricted: false, terms: { version: "2026-10-17", at: 3 }, required: "2026-11-19" },
    });
    expect(stand.taken.map((t) => [t.method, t.target, t.proof])).toEqual([["GET", "/v1/standing", undefined]]);
  });

  it("records the version accepted, a date and no word of the Terms, with this device's proof over the body", async () => {
    const device = signer();
    const stand = standIn(() => Response.json({ version: "2026-11-19", at: 9 }));
    expect(await backend(stand.fetch, device).recordTerms("2026-11-19")).toEqual({ ok: true, value: { version: "2026-11-19", at: 9 } });
    expect(stand.taken).toEqual([{ method: "PUT", target: "/v1/terms", proof: "PUT /v1/terms", body: { version: "2026-11-19" } }]);
    expect(device.signed).toEqual([{ method: "PUT", target: "/v1/terms", body: '{"version":"2026-11-19"}' }]);
  });
});

describe("the AI consent record", () => {
  it("reads the account's yes in its standing, and a standing without one as none", async () => {
    const stand = standIn(() => Response.json({ restricted: false, ai_consent: { version: "2026-12-09", at: 5 } }));
    expect(await backend(stand.fetch).standing()).toEqual({ ok: true, value: { restricted: false, aiConsent: { version: "2026-12-09", at: 5 } } });
    const none = standIn(() => Response.json({ restricted: false }));
    expect(await backend(none.fetch).standing()).toEqual({ ok: true, value: { restricted: false } });
  });

  it("records the version said yes to, a date and no word of the disclosure, with this device's proof over the body", async () => {
    const device = signer();
    const stand = standIn(() => Response.json({ version: "2026-12-09", at: 9 }));
    expect(await backend(stand.fetch, device).recordAiConsent("2026-12-09")).toEqual({ ok: true, value: { version: "2026-12-09", at: 9 } });
    expect(stand.taken).toEqual([{ method: "PUT", target: "/v1/ai-consent", proof: "PUT /v1/ai-consent", body: { version: "2026-12-09" } }]);
    expect(device.signed).toEqual([{ method: "PUT", target: "/v1/ai-consent", body: '{"version":"2026-12-09"}' }]);
  });

  it("withdraws it with this device's proof, and says when the backend didn't take it", async () => {
    const device = signer();
    const stand = standIn(() => Response.json({}));
    expect(await backend(stand.fetch, device).withdrawAiConsent()).toEqual({ ok: true, value: null });
    expect(stand.taken).toEqual([{ method: "DELETE", target: "/v1/ai-consent", proof: "DELETE /v1/ai-consent", body: null }]);
    const down = backend(() => Promise.reject(new TypeError("offline")), signer());
    expect(await down.withdrawAiConsent()).toEqual({ ok: false, reason: "network" });
    expect(await down.recordAiConsent("2026-12-09")).toEqual({ ok: false, reason: "network" });
  });
});
