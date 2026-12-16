// Every crypto instance the edge makes knows which server it serves (crypto objects spec, rule 367): on a standalone server its own key's id, so an account
// made for another server, or for none, is refused; on Sylo's own deployments and at a home none, with options exactly as they were.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { EdgeEnv } from "./main.ts";
import worker from "./main.ts";
import { servicesFor } from "./services/choose.ts";
import { instanceOptions } from "./services/services.ts";
import { slackBackend } from "./slack/store.ts";
import { Sylo, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL } from "./test-backend.ts";
import { type TestServer, testServer } from "./test-server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

let server: TestServer;
let other: TestServer;

beforeAll(() => {
  server = testServer();
  other = testServer();
});

const cloud = env as unknown as EdgeEnv;

/** A dev device's genesis made by an install's instance: pinned to `pin`, its core writes the server into the head; with none, it names none. */
function genesisOn(pin: Uint8Array | undefined): Uint8Array {
  const crypto = SyloCrypto.instantiate(cryptoModule, { environment: "staging", ...(pin === undefined ? {} : { server: pin }) });
  const at = Date.now() - 60_000;
  const made = crypto.createDevDevice().genesis({ at, epochs: [{ scope: "core", epoch: 1, from: at }] });
  if (!made.ok) {
    throw new Error(`no genesis: ${made.code}`);
  }
  return made.head;
}

describe("the options every crypto instance is made with", () => {
  it("are the environment alone, exactly as before, on Sylo's own deployments and at a home, whatever a server's variables say", () => {
    for (const deployment of ["local", "staging", "production", "home", undefined]) {
      for (const handed of [{}, server.variables]) {
        expect(instanceOptions("staging", servicesFor({ SYLO_ENV: deployment, ...handed })), deployment).toStrictEqual({ environment: "staging" });
      }
    }
  });

  it("carry the server's key id on a standalone server, and are refused outright where its identity is missing", () => {
    expect(instanceOptions("production", servicesFor({ SYLO_ENV: "standalone", ...server.variables }))).toStrictEqual({
      environment: "production",
      server: server.id,
    });
    expect(() => instanceOptions("production", servicesFor({ SYLO_ENV: "standalone" }))).toThrow("not configured");
  });

  it("make a standalone server's instance open only an account made for it, and a cloud instance only an account made for none", () => {
    const own = SyloCrypto.instantiate(
      cryptoModule,
      instanceOptions("staging", servicesFor({ SYLO_ENV: "standalone", STANDALONE_ENVIRONMENT: "staging", ...server.variables })),
    );
    const sylos = SyloCrypto.instantiate(cryptoModule, instanceOptions("staging", servicesFor({ SYLO_ENV: "staging", ...server.variables })));
    const mine = genesisOn(server.id);
    const elsewhere = genesisOn(other.id);
    const cloudAccount = genesisOn(undefined);
    const opened = (crypto: SyloCrypto, head: Uint8Array) => {
      const chain = crypto.openChain({ heads: [head], pinned: null });
      return chain.ok ? "opened" : chain.code;
    };
    expect([opened(own, mine), opened(own, elsewhere), opened(own, cloudAccount)]).toEqual(["opened", "wrong_server", "wrong_server"]);
    expect([opened(sylos, mine), opened(sylos, elsewhere), opened(sylos, cloudAccount)]).toEqual(["wrong_server", "wrong_server", "opened"]);
  });
});

describe("the instances an account's Sylo makes as it starts", () => {
  const account = encodeBase64url(new Uint8Array(32).fill(9));
  const sealed = { BACKEND_URL: TEST_BACKEND_URL };

  async function madeBy(bindings: EdgeEnv): Promise<unknown[]> {
    return await runInDurableObject(syloStub(cloud, `${account}.main`), (_instance, state) => {
      const made = vi.spyOn(SyloCrypto, "instantiate");
      try {
        new Sylo(state, bindings);
        return made.mock.calls.map(([, options]) => options);
      } finally {
        made.mockRestore();
      }
    });
  }

  it("are made for the server on a standalone server: its keys' and its service signer's", async () => {
    const made = await madeBy({ ...cloud, ...sealed, SYLO_ENV: "standalone", ...server.variables } as EdgeEnv);
    expect(made.length).toBeGreaterThanOrEqual(2);
    for (const options of made) {
      expect(options).toStrictEqual({ environment: "production", server: server.id });
    }
  });

  it("are made exactly as before on Sylo's own deployments, whatever a server's variables say", async () => {
    for (const [deployment, environment] of [
      ["local", "local"],
      ["staging", "staging"],
      ["production", "production"],
    ] as const) {
      const made = await madeBy({ ...cloud, ...sealed, SYLO_ENV: deployment, ...server.variables } as EdgeEnv);
      expect(made.length, deployment).toBeGreaterThanOrEqual(2);
      for (const options of made) {
        expect(options, deployment).toStrictEqual({ environment });
      }
    }
  });

  it("are none on a standalone server whose identity is missing: its object makes no instance with no server", async () => {
    const { SERVER_KEY_ID: _id, ...keyless } = { ...cloud, ...sealed, SYLO_ENV: "standalone", ...server.variables };
    await expect(madeBy(keyless as EdgeEnv)).rejects.toThrow("not configured");
  });
});

describe("the instances the Worker makes for one request", () => {
  it("sign a place token for the server on a standalone server, and sign none where its identity is missing", async () => {
    const made = vi.spyOn(SyloCrypto, "instantiate");
    const request = () => new Request("https://edge.example.com/v1/place", { headers: { "cf-connecting-ip": "192.0.2.30" } });
    const signed = await worker.fetch(request(), { ...cloud, SYLO_ENV: "standalone", ...server.variables } as EdgeEnv);
    expect(signed.status).toBe(200);
    expect(made.mock.calls.map(([, options]) => options)).toStrictEqual([{ environment: "production", server: server.id }]);
    const { SERVER_KEY: _key, ...keyless } = { ...cloud, SYLO_ENV: "standalone", ...server.variables };
    const unsigned = await worker.fetch(request(), keyless as EdgeEnv);
    expect([unsigned.status, await unsigned.json()]).toEqual([503, { error: "unavailable" }]);
    made.mockClear();
    await worker.fetch(request(), cloud);
    expect(made.mock.calls.map(([, options]) => options)).toStrictEqual([{ environment: "local" }]);
  });

  it("sign the Slack gateway's requests for the server on a standalone server, and leave its routes out where its identity is missing", () => {
    const made = vi.spyOn(SyloCrypto, "instantiate");
    const gateway = { SYLO_ENV: "standalone", BACKEND_URL: "https://sylo.example.com", SLACK_SERVICE_KEY: `slack:${"A".repeat(43)}` };
    expect(slackBackend({ ...gateway, ...server.variables }, cryptoModule)).toBeDefined();
    expect(made.mock.calls.map(([, options]) => options)).toStrictEqual([{ environment: "production", server: server.id }]);
    expect(slackBackend(gateway, cryptoModule)).toBeUndefined();
  });
});
