// The fill session over the crypto core's own web-device operations and the edge's own checks of the connection: a real page joins and unlocks, the
// phone's core seals a login to the account's vault, a fake edge checks the page's proof and unlock the way the edge does (`verifyConnection`,
// `verifyWebUnlock`), tells the level and a request, and the answer is opened with the box's key. Skipped where the module lacks the web device's
// operations, as key-page.real.test.ts is.
import { webcrypto } from "node:crypto";
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadKeyPageModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SigninFrame } from "@sylo/protocol/client/frames";
import { STAGING_EDGE_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { toBase64url } from "./bytes.ts";
import { realCore } from "./core.ts";
import { startFilling } from "./filling.ts";
import { harness } from "./harness.fixture.ts";
import { world as makeWorld, T0 } from "./relay.fixture.ts";
import { FakeSocket } from "./socket.fixture.ts";
import { ORIGIN, PASSWORD, settle } from "./unlocked.fixture.ts";

const available = realCore(SyloCrypto.instantiate(await loadKeyPageModule(), { environment: "staging" })) !== undefined;
const API = "https://api.staging.e2e.test";

function made<T>(outcome: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): { readonly ok: true } & T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

describe.skipIf(!available)("the fill session over the real core", () => {
  async function rig() {
    const h = await harness({ core: "real" });
    const { phone } = h.world;
    const login = made(
      phone.device.sealVaultItem({
        chain: phone.chain,
        id: null,
        version: 1,
        now: T0 + 5,
        contents: { kind: "login", origins: [ORIGIN], username: "ana@example.com", password: PASSWORD },
      }),
    );
    const activation = h.crypto.createActivation();
    const sockets: FakeSocket[] = [];
    const events: string[] = [];
    const listed: string[] = [];
    startFilling(h.page, {
      crypto: h.crypto,
      api: API,
      edge: `wss://${STAGING_EDGE_HOST}`,
      fetch: async (url) => {
        const kind = new URL(url).pathname.split("/").at(-1);
        listed.push(String(kind));
        const records = kind === "login" ? [{ scope: "vault", kind, id: login.id, version: 1, at: T0 + 5, envelope: encodeBase64url(login.envelope) }] : [];
        return new Response(JSON.stringify({ records }), { status: 200 });
      },
      createSocket: (url, protocols) => {
        const socket = new FakeSocket(url, protocols);
        sockets.push(socket);
        return socket;
      },
      ask: async () => true,
      forward: () => undefined,
      onRemoved: () => events.push("removed"),
      onLocked: () => h.page.lock(),
      now: h.world.clock,
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    });
    return { h, login, activation, sockets, events, listed };
  }

  it("fills_at_transcendence_with_seal: a joined page proves and unlocks as the edge checks, and answers a request for the saved login sealed to the box's key", async () => {
    const { h, activation, sockets, listed } = await rig();
    expect(await h.page.join("Chrome on MacBook Pro")).toMatchObject({ ok: true, result: { state: "unlocked" } });
    // the person comes back later: the join's connection ends with the lock, and the unlock after it is the one with a passkey check
    h.page.lock();
    expect(await h.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    await settle();
    expect(sockets).toHaveLength(2);
    const socket = sockets[1] as FakeSocket;
    expect(socket.url).toBe(`wss://${STAGING_EDGE_HOST}/connect?role=vault`);
    expect(socket.protocols[0]).toBe("sylo");
    socket.open();
    expect(socket.sent[0]).toMatchObject({ type: "hello", caps: expect.arrayContaining(["web_vault"]) });

    // the edge's side: the welcome, then the page's proof and unlock, each checked against the account's newest chain
    const challenge = new Uint8Array(32).fill(7);
    socket.hear({
      type: "welcome",
      minor: 273,
      serverMinor: 273,
      caps: ["web_vault"],
      activationKey: toBase64url(activation.keyObject),
      challenge: toBase64url(challenge),
    });
    await settle();
    const chain = made(h.crypto.openChain({ heads: h.world.heads, pinned: null })).chain;
    const proof = socket.sent.find((frame) => frame.type === "vault_proof");
    const proved = made(
      chain.verifyConnection({ proof: decodeBase64url(String(proof?.proof)) ?? new Uint8Array(), activation: activation.id, challenge, now: h.world.clock() }),
    );
    expect(proved.role).toBe("background");
    socket.hear({ type: "vault_state", unlocked: false });
    await settle();
    const unlock = socket.sent.find((frame) => frame.type === "vault_unlock");
    // the statement is signed by the web entry's passkey, whose key id the chain lists under `webauthn-es256` (a key id under `es256` is unknown_key)
    const verified = made(
      chain.verifyWebUnlock({
        statement: decodeBase64url(String(unlock?.statement)) ?? new Uint8Array(),
        resume: decodeBase64url(String(unlock?.resume)) ?? new Uint8Array(),
        proved: proved.device,
        activation: activation.id,
        challenge,
        now: h.world.clock(),
      }),
    );
    socket.hear({ type: "vault_state", unlocked: true, until: verified.until });

    // a request from the box, for its one-time key
    const fillKey = made(h.crypto.createFillKey({ run: "run-1", start: encodeBase64url(new Uint8Array(16).fill(9)) })).fillKey;
    const fill = new Uint8Array(16).fill(5);
    const now = h.world.clock();
    const request: SigninFrame = {
      type: "signin",
      requestId: "request-1",
      state: "open",
      runId: "run-1",
      fill: encodeBase64url(fill),
      key: encodeBase64url(fillKey.key),
      origin: ORIGIN,
      top: ORIGIN,
      field: "password",
      username: false,
      expires: now + 3_600_000,
    };
    socket.hear(request as never);
    await settle();
    const answers = socket.sent.filter((frame) => frame.type === "signin_answer");
    expect(answers).toHaveLength(1);
    const opened = made(
      fillKey.openFill({
        fill,
        field: "password",
        origin: ORIGIN,
        top: ORIGIN,
        now: now + 1000,
        sealed: decodeBase64url(String(answers[0]?.sealed)) ?? new Uint8Array(),
      }),
    );
    expect(JSON.stringify(opened)).toContain(PASSWORD);
    expect(listed).toEqual(expect.arrayContaining(["never-fill", "login", "otp"]));

    // the lock spends the statement and closes; a request heard after it is answered by nothing
    h.page.lock();
    expect(socket.sent.at(-1)).toMatchObject({ type: "vault_lock" });
    expect(socket.closedWith).toBe(1000);
    socket.hear({ ...request, requestId: "request-2" } as never);
    await settle();
    expect(socket.sent.filter((frame) => frame.type === "signin_answer")).toHaveLength(1);
  });

  it("host_key_over_the_real_core: the page's own chain accepts a real hands grant's signed key and refuses another account's", async () => {
    const { h } = await rig();
    expect(await h.page.join("Chrome on MacBook Pro")).toMatchObject({ ok: true });
    const chain = h.page.vault?.chain();
    if (chain === undefined) {
      throw new Error("the page is not unlocked");
    }
    const subtle = webcrypto.subtle;
    const grantedBy = async (device: DevDevice, signing: typeof chain, crypto: SyloCrypto) => {
      const session = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as webcrypto.CryptoKeyPair;
      const browser = new Uint8Array(await subtle.exportKey("raw", session.publicKey));
      const account = signing.last().account;
      const intent = made(
        device.sign(
          "intent",
          { kind: "hands", account, bundle: signing.last().head, scopes: [], nbf: T0, exp: T0 + 86_400_000, browser, ext: { label: "Work laptop" } } as never,
          "background",
        ),
      ).signed;
      const decoded = made(crypto.decodeObject("intent", intent) as never) as unknown as { id: Uint8Array };
      const filler = made(crypto.createFillKey({ run: "run-7", start: encodeBase64url(new Uint8Array(16).fill(9)) })).fillKey;
      const prepared = made(filler.prepareHostKey({ account, grant: decoded.id, browser, exp: h.world.clock() + 600_000 }));
      const signature = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, session.privateKey, prepared.message.slice()));
      const { signed } = made(crypto.finishHostFillKey({ body: prepared.body, browser, signature }));
      return { intent, signed, filler, id: decoded.id };
    };
    const own = await grantedBy(h.world.phone.device, chain, h.world.phone.crypto);
    const check = (input: { intent: Uint8Array; signed: Uint8Array }, run = "run-7") =>
      chain.verifyHostFillKey({ intent: input.intent, signed: input.signed, run, now: h.world.clock(), cancelled: [] });
    const verified = check(own);
    expect(verified.ok).toBe(true);
    expect(verified.ok && verified.grant.label).toBe("Work laptop");
    expect(verified.ok && sameKey(verified.key, own.filler.key)).toBe(true);
    // another account's grant and key do not verify against this account's chain; nor does the right grant for another task, or a cancelled one
    const elsewhere = await makeWorld();
    const stranger = await grantedBy(elsewhere.phone.device, elsewhere.phone.chain, elsewhere.phone.crypto);
    expect(check(stranger).ok).toBe(false);
    expect(check({ intent: own.intent, signed: stranger.signed }).ok).toBe(false);
    expect(check(own, "run-8")).toMatchObject({ ok: false, code: "wrong_run" });
    expect(
      chain.verifyHostFillKey({ intent: own.intent, signed: own.signed, run: "run-7", now: h.world.clock(), cancelled: [{ intent: own.id }] }),
    ).toMatchObject({
      ok: false,
      code: "cancelled",
    });
    expect(chain.verifyHostFillKey({ intent: own.intent, signed: own.signed, run: "run-7", now: h.world.clock() + 700_000, cancelled: [] })).toMatchObject({
      ok: false,
      code: "expired",
    });
  });
});

function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
