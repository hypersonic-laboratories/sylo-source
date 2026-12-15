// Asking a server for its proof (./proof.ts): the request carries the core's nonce and nothing else, follows no redirect, and every verdict is the core's.
import { describe, expect, it } from "vitest";
import { askProof, PROOF_PATH } from "./proof.ts";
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
});
