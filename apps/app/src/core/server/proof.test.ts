// Asking a server for its proof (./proof.ts): the request carries the core's nonce and nothing else, follows no redirect, and every verdict is the core's.
import { describe, expect, it } from "vitest";
import { askProof, BUSY_WAIT, busyWaitMs, PROOF_PATH } from "./proof.ts";
import { fakeCore, fakeServer, passing, SAMPLE_PIN } from "./test-rig.ts";

describe("asking a server for its proof", () => {
  it("posts the core's nonce alone, with no credential, header of ours or redirect, and hands the answer to the core", async () => {
    const core = fakeCore();
    const server = fakeServer();
    const outcome = await askProof({ core, origin: SAMPLE_PIN.origin, fetch: server.fetch });
    expect(outcome).toEqual(passing());
    expect(server.seen).toEqual([
      { url: `${SAMPLE_PIN.origin}${PROOF_PATH}`, method: "POST", redirect: "error", bearer: false, body: JSON.stringify({ nonce: core.nonces[0] }) },
    ]);
    expect(core.verified).toEqual([{ nonce: core.nonces[0], proof: `p${core.nonces[0]}`, origin: SAMPLE_PIN.origin }]);
  });

  it("sends nothing for an address the core refuses", async () => {
    const core = fakeCore();
    const server = fakeServer();
    expect(await askProof({ core, origin: "https://Sylo.Example.com", fetch: server.fetch })).toEqual({ ok: false, code: "invalid_address" });
    expect(server.seen).toEqual([]);
  });

  it("gives the core's refusal as it is", async () => {
    const core = fakeCore(() => ({ ok: false, code: "server_changed", fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" }));
    expect(await askProof({ core, origin: SAMPLE_PIN.origin, fetch: fakeServer().fetch })).toEqual({
      ok: false,
      code: "server_changed",
      fingerprint: "ABCDE-FGHJK-MNPQR-STUVW",
    });
  });

  it("is unreachable when nothing answers or the answer is a redirect, and lets go of the nonce", async () => {
    const core = fakeCore();
    const refused = async (): Promise<Response> => {
      throw new TypeError("redirect refused");
    };
    expect(await askProof({ core, origin: SAMPLE_PIN.origin, fetch: refused })).toEqual({ ok: false, code: "unreachable" });
    expect(core.dropped).toEqual(core.nonces);
    expect(core.verified).toEqual([]);
  });

  it("is no server when what answers is not a proof, and hands the core nothing", async () => {
    const bodies: readonly (() => Response)[] = [
      () => Response.json({ proof: "p" }, { status: 404 }),
      () => new Response("<html></html>"),
      () => Response.json({}),
      () => Response.json({ proof: 7 }),
      () => Response.json({ proof: "not base64url!" }),
      () => Response.json({ proof: "a".repeat(5463) }),
    ];
    for (const body of bodies) {
      const core = fakeCore();
      expect(await askProof({ core, origin: SAMPLE_PIN.origin, fetch: async () => body() })).toEqual({ ok: false, code: "not_a_server" });
      expect(core.verified).toEqual([]);
      expect(core.dropped).toHaveLength(1);
    }
  });

  it("is busy, not no server, when the server answers 429: the core is asked nothing, the nonce is let go, and the wait comes from Retry-After", async () => {
    const core = fakeCore();
    const busy = async () => Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "30" } });
    expect(await askProof({ core, origin: SAMPLE_PIN.origin, fetch: busy })).toEqual({ ok: false, code: "busy", waitMs: 30_000 });
    expect(core.verified).toEqual([]);
    expect(core.dropped).toEqual(core.nonces);
  });

  it("keeps every other answer that is no proof as no server: a 5xx included, which a front door may send while its server restarts", async () => {
    for (const status of [400, 404, 413, 500, 502, 503, 504]) {
      const core = fakeCore();
      const answer = async () => Response.json({ error: "x" }, { status, headers: { "retry-after": "30" } });
      expect(await askProof({ core, origin: SAMPLE_PIN.origin, fetch: answer }), `status ${status}`).toEqual({ ok: false, code: "not_a_server" });
    }
  });

  it("asks with a new nonce each time: a retry is a new proof", async () => {
    const core = fakeCore();
    const server = fakeServer();
    await askProof({ core, origin: SAMPLE_PIN.origin, fetch: server.fetch });
    await askProof({ core, origin: SAMPLE_PIN.origin, fetch: server.fetch });
    expect(new Set(core.nonces).size).toBe(2);
  });
});

describe("a proof that came back from elsewhere", () => {
  it("is unreachable: an answer from another origin than the one asked never reaches the core", async () => {
    const core = fakeCore();
    const moved = async (url: string, init: RequestInit): Promise<Response> => {
      const answer = await fakeServer().fetch(url, init);
      Object.defineProperty(answer, "url", { value: "https://elsewhere.example.com/.well-known/sylo-server" });
      return answer;
    };
    expect(await askProof({ core, origin: SAMPLE_PIN.origin, fetch: moved })).toEqual({ ok: false, code: "unreachable" });
    expect(core.verified).toEqual([]);
  });

  it("is unreachable when the 429 came from there too: a busy answer from another origin says nothing of this server", async () => {
    const core = fakeCore();
    const moved = async (): Promise<Response> => {
      const answer = Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "30" } });
      Object.defineProperty(answer, "url", { value: "https://elsewhere.example.com/.well-known/sylo-server" });
      return answer;
    };
    expect(await askProof({ core, origin: SAMPLE_PIN.origin, fetch: moved })).toEqual({ ok: false, code: "unreachable" });
  });
});

describe("how long a busy server is left alone", () => {
  it("is its Retry-After in whole seconds, between a second and a minute, and ten seconds where it said nothing this side reads", () => {
    const { leastMs, unsaidMs, mostMs } = BUSY_WAIT;
    expect([leastMs, unsaidMs, mostMs]).toEqual([1_000, 10_000, 60_000]);
    const cases: readonly (readonly [string | null, number])[] = [
      ["30", 30_000],
      [" 30 ", 30_000],
      ["1", 1_000],
      ["60", 60_000],
      // zero can't make the app ask at once, and a huge wait can't keep it from asking for long
      ["0", leastMs],
      ["61", mostMs],
      ["86400", mostMs],
      ["9".repeat(400), mostMs],
      // missing, negative or anything else: the unsaid wait, never at once and never for long
      [null, unsaidMs],
      ["", unsaidMs],
      ["-5", unsaidMs],
      ["1.5", unsaidMs],
      ["1e9", unsaidMs],
      ["soon", unsaidMs],
      ["Wed, 21 Oct 2026 07:28:00 GMT", unsaidMs],
    ];
    for (const [header, wait] of cases) {
      expect(busyWaitMs(header), `Retry-After ${header}`).toBe(wait);
    }
  });
});
