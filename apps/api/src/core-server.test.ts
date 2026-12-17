// The backend's crypto core knows which server it serves (crypto objects spec, rule 367; backend API spec, rule 228): on a standalone server its own key's id,
// so it takes only accounts made for this server; on Sylo's own deployments none, with the options it had before.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { coreOptions, loadCore, MAX_CALL_BYTES } from "./core-wasm.ts";
import { newKeyPair } from "./session-key.ts";
import { instance } from "./test/core.ts";

const SERVER = new Uint8Array(32).fill(0x51);
const SESSION = newKeyPair("session-1");
const OTHER = new Uint8Array(32).fill(0x52);

/** A standalone server's placement as only `loadConfig` makes one: its environment and its own settings, its key id among them. */
function standalone(server: Uint8Array, environment: "production" | "staging" = "staging") {
  const config = loadConfig({
    SYLO_ENV: "standalone",
    STANDALONE_ENVIRONMENT: environment,
    ALLOWED_EMAILS: "ana@example.com",
    SERVER_KEY_ID: encodeBase64url(server),
    UNLISTED_CHALLENGE_KEY: "5a".repeat(32),
    DATABASE_URL: "postgres://sylo@127.0.0.1/sylo",
    DATABASE_TLS: "off",
    EDGE_URL: "http://127.0.0.1:8787",
    SESSION_TOKEN_KEY: SESSION.private,
    SESSION_TOKEN_KEYS: JSON.stringify(SESSION.public),
    SERVICE_KEYS: JSON.stringify(newKeyPair("edge-1").public),
  });
  return { environment: config.environment, standalone: config.standalone };
}

/** A dev device's genesis as an install's core makes it: pinned to `pin`, the core writes that server into the head; with none, it names none. */
async function genesisOn(pin: Uint8Array | undefined): Promise<Uint8Array> {
  const crypto = await instance("staging", pin === undefined ? {} : { server: pin });
  const at = Date.now() - 60_000;
  const made = crypto.createDevDevice().genesis({ at, epochs: [{ scope: "core", epoch: 1, from: at }] });
  if (!made.ok) {
    throw new Error(`no genesis: ${made.code}`);
  }
  return made.head;
}

describe("the backend's crypto core", () => {
  it("is made with the environment and the call limit alone, exactly as before, wherever no standalone server is", () => {
    for (const environment of ["local", "staging", "production"] as const) {
      expect(coreOptions({ environment, standalone: undefined }), environment).toStrictEqual({ environment, maxCallBytes: MAX_CALL_BYTES });
    }
  });

  it("is made for the server's key id on a standalone server", () => {
    expect(coreOptions(standalone(SERVER, "production"))).toStrictEqual({ environment: "production", maxCallBytes: MAX_CALL_BYTES, server: SERVER });
  });

  it("takes on a standalone server only an account made for it: one of another server, or of Sylo's own with none, is wrong_server", async () => {
    const core = await loadCore(standalone(SERVER));
    const verdict = async (head: Uint8Array) => {
      const verified = await core.verifyBundle([head], null);
      return verified.ok ? "taken" : verified.code;
    };
    expect([await verdict(await genesisOn(SERVER)), await verdict(await genesisOn(OTHER)), await verdict(await genesisOn(undefined))]).toEqual([
      "taken",
      "wrong_server",
      "wrong_server",
    ]);
  });

  it("takes on Sylo's own deployments only an account made for none, as every core before this option did", async () => {
    const core = await loadCore({ environment: "staging", standalone: undefined });
    const verdict = async (head: Uint8Array) => {
      const verified = await core.verifyBundle([head], null);
      return verified.ok ? "taken" : verified.code;
    };
    expect([await verdict(await genesisOn(undefined)), await verdict(await genesisOn(SERVER))]).toEqual(["taken", "wrong_server"]);
  });
});
