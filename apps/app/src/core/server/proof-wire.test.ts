// What the proof client sends and takes is written once, in @sylo/protocol/server-proof, which the server's edge reads and writes too. This holds it to the
// rule proof.ts kept inline before it took that module: the same request body, byte for byte, and the same answer taken or refused, for each body.
import { readServerProofAnswer, SERVER_PROOF_PATH, serverProofRequest } from "@sylo/protocol/server-proof";
import { describe, expect, it } from "vitest";
import { boundCore } from "./core.ts";
import { askProof, PROOF_PATH } from "./proof.ts";

/** The rule as proof.ts wrote it inline, word for word. */
const INLINE = {
  path: "/.well-known/sylo-server",
  body: (nonce: string) => JSON.stringify({ nonce }),
  proof: (body: unknown): string | undefined => {
    const proof = typeof body === "object" && body !== null ? Reflect.get(body, "proof") : undefined;
    return typeof proof !== "string" || proof.length === 0 || proof.length > 5462 || !/^[A-Za-z0-9_-]+$/.test(proof) ? undefined : proof;
  },
};

const ANSWERS: readonly unknown[] = [
  { proof: "a" },
  { proof: "a".repeat(5462) },
  { proof: "a".repeat(5463) },
  { proof: "" },
  { proof: "a+b" },
  { proof: "ab==" },
  { proof: "a b" },
  { proof: 7 },
  { proof: null },
  { proof: ["a"] },
  { proof: "AZaz09-_", other: "kept aside" },
  { error: "unavailable" },
  {},
  [],
  "a",
  null,
  undefined,
  7,
];

describe("the proof client's request and answer, against the server's side", () => {
  it("asks at the same path with the same body, byte for byte", () => {
    expect(PROOF_PATH).toBe(INLINE.path);
    expect(SERVER_PROOF_PATH).toBe(INLINE.path);
    for (const nonce of ["AAAA", "x".repeat(43), "a-b_c"]) {
      expect(serverProofRequest(nonce), nonce).toBe(INLINE.body(nonce));
    }
  });

  it("takes and refuses every answer as it did", () => {
    for (const answer of ANSWERS) {
      expect(readServerProofAnswer(answer), JSON.stringify(answer) ?? "undefined").toBe(INLINE.proof(answer));
    }
  });

  it("sends that body from askProof", async () => {
    const sent: string[] = [];
    const crypto = {
      coreVersion: 4,
      server: undefined,
      dropAll: () => undefined,
      normaliseOrigin: (address: string) => ({ ok: true, origin: address }),
      serverChallenge: (origin: string) => ({ ok: true, challenge: { drop: () => undefined }, nonce: new Uint8Array(32).fill(1), origin }),
      verifyServerProof: () => ({ ok: false, code: "bad_signature" }),
      serverFingerprint: () => ({ ok: false, code: "invalid_key" }),
    };
    await askProof({
      core: boundCore(crypto as never),
      origin: "https://server.example.com",
      fetch: async (url, init) => {
        sent.push(`${url} ${String(init.body)}`);
        return Response.json({ proof: "a" });
      },
    });
    expect(sent).toEqual([`https://server.example.com${INLINE.path} ${INLINE.body("AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE")}`]);
  });
});
