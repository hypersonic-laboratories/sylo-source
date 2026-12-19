// The two real halves of a server's proof against each other: this app's proof client (proof.ts), over its own seam to the crypto core (core.ts), asks the
// edge's route handler (apps/edge/src/server-proof.ts) with a standalone server's identity (apps/edge/src/services/standalone.ts) through a fetch handed to
// it, past the server's count per source too (apps/edge/src/services/address-limits.ts). The app doesn't build the edge's sources, so the test loads
// those modules by path when it runs.
import { type CompiledModule, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { beforeAll, describe, expect, it } from "vitest";
import { ConnectionProofs } from "./connection.ts";
import { instanceOptions, openServerCore } from "./core.ts";
import { askProof } from "./proof.ts";

const ORIGIN = "https://server.example.com";
const EDGE = new URL("../../../../edge/src/", import.meta.url);

/** The parts of the edge's three modules the test drives, as they are written there. */
interface EdgeRoute {
  serverProofRoute(request: Request, identity: unknown, module: CompiledModule, options: { readonly log: () => void } & Through): Promise<Response>;
}
/** A standalone server's count per source (`apps/edge/src/services/address-limits.ts`), which the route is handed with the time it answers at. */
interface Through {
  readonly limits?: unknown;
  readonly now?: number;
}
interface EdgeLimits {
  // biome-ignore lint/style/useNamingConvention: the edge module's own export, a class.
  readonly AddressLimits: new (options: {
    readonly requests: number;
    readonly windowMs: number;
    readonly sources: number;
  }) => unknown;
}
interface EdgeIdentity {
  standaloneIdentity(env: Readonly<Record<string, string>>): ProvesConnections;
}
/** The edge's connection proofs (`ServerIdentity.proveConnections`), as it makes them for a `welcome` or a `rekey`. */
interface ProvesConnections {
  proveConnections(
    module: CompiledModule,
    asks: readonly { readonly nonce: Uint8Array; readonly aud: Uint8Array; readonly account: Uint8Array }[],
  ): readonly ({ readonly ok: true; readonly proof: Uint8Array } | { readonly ok: false; readonly code: string })[];
}

let module: CompiledModule;
let route: EdgeRoute;
let limits: EdgeLimits;
let identity: ProvesConnections;
let serverKey: { readonly id: string; readonly fingerprint: string };
let otherKey: string;

beforeAll(async () => {
  module = await loadModule();
  route = (await import(/* @vite-ignore */ new URL("server-proof.ts", EDGE).href)) as EdgeRoute;
  limits = (await import(/* @vite-ignore */ new URL("services/address-limits.ts", EDGE).href)) as EdgeLimits;
  const { standaloneIdentity } = (await import(/* @vite-ignore */ new URL("services/standalone.ts", EDGE).href)) as EdgeIdentity;
  const maker = SyloCrypto.instantiate(module, { environment: "production" });
  const made = maker.createServerKey();
  serverKey = { id: encodeBase64url(made.server), fingerprint: made.fingerprint };
  otherKey = encodeBase64url(maker.createServerKey().server);
  // The variables a standalone server's image gives its edge.
  identity = standaloneIdentity({
    SERVER_KEY: encodeBase64url(made.secret),
    SERVER_KEY_ID: serverKey.id,
    SERVER_ORIGIN: ORIGIN,
    SIGN_IN_CODE: "printed",
    SYLO_RELEASE: "2026.12.1",
  });
});

/** The app's check of the server, on an install pinned to `pinned` (a key id in base64url) or none, its one request handed to the edge's handler. */
async function appAsks(pinned: string | undefined, through: Through = {}) {
  const core = await openServerCore("production", pinned, async (environment) => SyloCrypto.instantiate(module, instanceOptions(environment, pinned)));
  if (core === undefined) {
    throw new Error("the core of this build can't check a server");
  }
  const asked: string[] = [];
  const verdict = await askProof({
    core,
    origin: ORIGIN,
    fetch: async (url, init) => {
      asked.push(`${init.method ?? "GET"} ${url}`);
      return route.serverProofRoute(new Request(url, init), identity, module, { log: () => undefined, ...through });
    },
  });
  expect(asked).toEqual([`POST ${ORIGIN}/.well-known/sylo-server`]);
  return verdict;
}

describe("the app's proof client against the edge's route", () => {
  it("passes on an install pinned to the server's key, and reads what the server states", async () => {
    expect(await appAsks(serverKey.id)).toMatchObject({
      ok: true,
      server: {
        keyId: serverKey.id,
        fingerprint: serverKey.fingerprint,
        origin: ORIGIN,
        connect: "wss://server.example.com/connect",
        api: ORIGIN,
        release: "2026.12.1",
        code: "printed",
      },
      // the server proves its connections, and this bundle has the wiring: the instance is marked (crypto objects spec, rule 369)
      proves: true,
      marked: true,
    });
  });

  it("passes at first use, with no pin, the fingerprint the person compares being the server's", async () => {
    expect(await appAsks(undefined)).toMatchObject({ ok: true, server: { keyId: serverKey.id, fingerprint: serverKey.fingerprint } });
  });

  it("is server_changed on an install pinned to another key, and shows the key that answered", async () => {
    expect(await appAsks(otherKey)).toEqual({ ok: false, code: "server_changed", fingerprint: serverKey.fingerprint });
  });

  it("is busy past a standalone server's limit, waiting the seconds left of the edge's window, which its Retry-After says", async () => {
    const counted = new limits.AddressLimits({ requests: 1, windowMs: 60_000, sources: 8 });
    const at = 29_000_000 * 60_000 + 20_000;
    expect(await appAsks(serverKey.id, { limits: counted, now: at })).toMatchObject({ ok: true });
    expect(await appAsks(serverKey.id, { limits: counted, now: at })).toEqual({ ok: false, code: "busy", waitMs: 40_000 });
    expect(await appAsks(undefined, { limits: counted, now: at + 39_999 })).toEqual({ ok: false, code: "busy", waitMs: 1_000 });
    expect(await appAsks(serverKey.id, { limits: counted, now: at + 40_000 })).toMatchObject({ ok: true });
  });
});

describe("the edge's proofs of a connection against the app's check of them (client protocol, rules 1168 and 1169)", () => {
  const account = new Uint8Array(32).fill(5);
  const activation = () => SyloCrypto.instantiate(module, { environment: "production" }).createActivation();

  /** The app's nonce for a connection, and the core's verdict on the edge's proof for `asked`, as the edge makes it for a `welcome` or a `rekey`. */
  function checked(asked: (nonce: Uint8Array) => { readonly nonce: Uint8Array; readonly aud: Uint8Array; readonly account: Uint8Array }, frame: Uint8Array) {
    const opened = ConnectionProofs.open(SyloCrypto.instantiate(module, instanceOptions("production", serverKey.id)), ORIGIN, account);
    if ("refused" in opened) {
      throw new Error(opened.refused);
    }
    const [made] = identity.proveConnections(module, [asked(decodeBase64url(opened.nonce) ?? new Uint8Array())]);
    if (made === undefined || !made.ok) {
      throw new Error("the edge made no proof");
    }
    return opened.check(encodeBase64url(frame), encodeBase64url(made.proof));
  }

  it("passes for the hello's nonce, the frame's activation and the account", () => {
    const one = activation();
    expect(checked((nonce) => ({ nonce, aud: one.id, account }), one.keyObject)).toEqual({ ok: true });
  });

  it("is refused for another nonce, another activation or another account", () => {
    const one = activation();
    expect(checked(() => ({ nonce: new Uint8Array(32).fill(1), aud: one.id, account }), one.keyObject)).toEqual({ ok: false, code: "wrong_challenge" });
    expect(checked((nonce) => ({ nonce, aud: activation().id, account }), one.keyObject)).toEqual({ ok: false, code: "wrong_audience" });
    expect(checked((nonce) => ({ nonce, aud: one.id, account: new Uint8Array(32).fill(6) }), one.keyObject)).toEqual({ ok: false, code: "wrong_account" });
  });
});
