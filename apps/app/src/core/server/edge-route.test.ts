// The two real halves of a server's proof against each other: this app's proof client (proof.ts), over its own seam to the crypto core (core.ts), asks the
// edge's route handler (apps/edge/src/server-proof.ts) with a standalone server's identity (apps/edge/src/services/standalone.ts) through a fetch handed to
// it. The app doesn't build the edge's sources, so the test loads those two modules by path when it runs.
import { type CompiledModule, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeAll, describe, expect, it } from "vitest";
import { instanceOptions, openServerCore } from "./core.ts";
import { askProof } from "./proof.ts";

const ORIGIN = "https://server.example.com";
const EDGE = new URL("../../../../edge/src/", import.meta.url);

/** The parts of the edge's two modules the test drives, as they are written there. */
interface EdgeRoute {
  serverProofRoute(request: Request, identity: unknown, module: CompiledModule, log: () => void): Promise<Response>;
}
interface EdgeIdentity {
  standaloneIdentity(env: Readonly<Record<string, string>>): unknown;
}

let module: CompiledModule;
let route: EdgeRoute;
let identity: unknown;
let serverKey: { readonly id: string; readonly fingerprint: string };
let otherKey: string;

beforeAll(async () => {
  module = await loadModule();
  route = (await import(/* @vite-ignore */ new URL("server-proof.ts", EDGE).href)) as EdgeRoute;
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
async function appAsks(pinned: string | undefined) {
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
      return route.serverProofRoute(new Request(url, init), identity, module, () => undefined);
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
      proves: false,
    });
  });

  it("passes at first use, with no pin, the fingerprint the person compares being the server's", async () => {
    expect(await appAsks(undefined)).toMatchObject({ ok: true, server: { keyId: serverKey.id, fingerprint: serverKey.fingerprint } });
  });

  it("is server_changed on an install pinned to another key, and shows the key that answered", async () => {
    expect(await appAsks(otherKey)).toEqual({ ok: false, code: "server_changed", fingerprint: serverKey.fingerprint });
  });
});
