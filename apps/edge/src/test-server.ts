// A server's identity for the edge's tests: a key the crypto core makes, and the variables a server's configuration gives the edge for it.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { encodeBase64url } from "@sylo/protocol/base64url";

export const TEST_SERVER_ORIGIN = "https://server.example.com";
export const TEST_SERVER_RELEASE = "2026.12.1";

export interface TestServer {
  /** The key id, every crypto instance's server. */
  readonly id: Uint8Array;
  readonly identity: Uint8Array;
  readonly fingerprint: string;
  /** What the edge's configuration binds for it. */
  readonly variables: {
    readonly SERVER_KEY: string;
    readonly SERVER_KEY_ID: string;
    readonly SERVER_ORIGIN: string;
    readonly SIGN_IN_CODE: "email" | "printed";
    readonly SYLO_RELEASE: string;
    /** When its container started, as the image's start gives it: a minute before the test made the server, so every token minted since is after it. */
    readonly SERVER_STARTED: string;
  };
}

/** A new server key, made by the core as a server's first start makes one. */
export function testServer(): TestServer {
  const made = SyloCrypto.instantiate(cryptoModule, { environment: "production" }).createServerKey();
  return {
    id: made.server,
    identity: made.identity,
    fingerprint: made.fingerprint,
    variables: {
      SERVER_KEY: encodeBase64url(made.secret),
      SERVER_KEY_ID: encodeBase64url(made.server),
      SERVER_ORIGIN: TEST_SERVER_ORIGIN,
      SIGN_IN_CODE: "printed",
      SYLO_RELEASE: TEST_SERVER_RELEASE,
      SERVER_STARTED: String(Date.now() - 60_000),
    },
  };
}
