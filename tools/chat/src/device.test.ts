// The device's half of a sealed Sylo: the sessions the terminal's dev device signs open in an activation as your Sylo's does, and each intent
// goes to the person's Unlock Log. When the client sends them is the shared session's (@sylo/protocol/client/session).
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { SigningDevice, unlockLog } from "./device.ts";

const AT = Date.UTC(2026, 9, 8, 12, 0, 0);

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** A device whose account starts with an epoch of each session scope and of one other, and a Sylo's activation in an instance of its own. */
async function deviceAndSylo(log?: Parameters<typeof unlockLog>[0], other = "files") {
  const module = await loadModule();
  const crypto = SyloCrypto.instantiate(module, { environment: "local" });
  const device = crypto.createDevDevice();
  const genesis = device.genesis({ at: AT, epochs: ["conversation", "core", other].map((scope) => ({ scope, epoch: 1, from: AT })) });
  if (!genesis.ok) {
    throw new Error(genesis.code);
  }
  const opened = crypto.openChain({ heads: [genesis.head], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const signing = new SigningDevice({ crypto, device, chain: opened.chain, now: () => AT + 1000, ...(log === undefined ? {} : { log: unlockLog(log) }) });
  const sylo = SyloCrypto.instantiate(module, { environment: "local" });
  const syloChain = sylo.openChain({ heads: [genesis.head], pinned: { account: opened.account } });
  if (!syloChain.ok) {
    throw new Error(syloChain.code);
  }
  return { signing, sylo, chain: syloChain.chain, activation: sylo.createActivation() };
}

describe("the terminal's signing device", () => {
  it("signs a session for an activation, which opens there with the conversation's and core's keys", async () => {
    const { signing, chain, activation } = await deviceAndSylo();
    const frame = signing.session(encodeBase64url(activation.keyObject));
    if (frame === undefined) {
      throw new Error("no session");
    }
    const opened = activation.openIntentKeys({ chain, intent: bytes(frame.intent), now: AT + 2000, sealed: bytes(frame.sealedKeys) });
    expect(opened).toMatchObject({
      ok: true,
      kind: "session",
      role: "background",
      nbf: AT + 1000,
      exp: AT + 1000 + 3_600_000,
      released: [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
    });
  });

  it("signs a sub-intent for `peers` alone, for a minute, once the chain lists an epoch of it", async () => {
    const { signing, chain, activation } = await deviceAndSylo(undefined, "peers");
    const frame = signing.peers(encodeBase64url(activation.keyObject));
    if (frame === undefined) {
      throw new Error("no sub-intent");
    }
    expect(activation.openIntentKeys({ chain, intent: bytes(frame.intent), now: AT + 2000, sealed: bytes(frame.sealedKeys) })).toMatchObject({
      ok: true,
      kind: "sub",
      role: "background",
      nbf: AT + 1000,
      exp: AT + 1000 + 60_000,
      released: [{ scope: "peers", epoch: 1 }],
    });
    const without = await deviceAndSylo();
    expect(without.signing.peers(encodeBase64url(without.activation.keyObject))).toBeUndefined();
    // The chat itself releases it to no ask: a session with this signer leaves one open.
    expect("subIntent" in signing).toBe(false);
  });

  it("signs nothing for what isn't an activation key, and a session for another activation doesn't open in this one", async () => {
    const { signing, sylo, chain, activation } = await deviceAndSylo();
    expect(signing.session("not-a-key")).toBeUndefined();
    expect(signing.session(encodeBase64url(new Uint8Array(32)))).toBeUndefined();
    const other = sylo.createActivation();
    const frame = signing.session(encodeBase64url(other.keyObject));
    if (frame === undefined) {
      throw new Error("no session");
    }
    expect(activation.openIntentKeys({ chain, intent: bytes(frame.intent), now: AT + 2000, sealed: bytes(frame.sealedKeys) })).toEqual({
      ok: false,
      code: "wrong_audience",
    });
  });

  it("writes each intent it signs to the Unlock Log, sealed to core and sent with a request proof", async () => {
    const sent: Request[] = [];
    const statuses: number[] = [];
    const { signing, activation } = await deviceAndSylo({
      api: "https://api.example.com",
      backendToken: async () => "backend-token",
      fetch: async (input, init) => {
        sent.push(new Request(input, init));
        return Response.json({ seq: 1, at: AT, hash: encodeBase64url(new Uint8Array(32)) });
      },
      appended: (status) => statuses.push(status),
    });
    const frame = signing.session(encodeBase64url(activation.keyObject));
    await expect.poll(() => statuses).toEqual([200]);
    const [request] = sent;
    expect(request?.url).toBe("https://api.example.com/v1/unlock-log");
    expect(request?.headers.get("authorization")).toBe("Bearer backend-token");
    const body = new Uint8Array(await (request?.arrayBuffer() ?? new ArrayBuffer(0)));
    const digest = signing.crypto.requestDigest({ method: "POST", target: "/v1/unlock-log", body });
    expect(signing.chain.verifyRequestProof({ proof: bytes(request?.headers.get("sylo-proof") ?? ""), request: digest, presence: false })).toMatchObject({
      ok: true,
    });
    const { envelope } = JSON.parse(new TextDecoder().decode(body)) as { envelope: string };
    const ctx = { use: "unlock-log", account: signing.account };
    const opened = signing.device.open({ chain: signing.chain, scope: "core", ctx, envelope: bytes(envelope), authenticated: true });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const entry = signing.crypto.decodeObject("unlock-log-entry", opened.plaintext);
    expect(entry.ok && entry.object.event).toBe("intent");
    expect(entry.ok && entry.object.intent).toEqual(bytes(frame?.intent ?? ""));
  });
});
