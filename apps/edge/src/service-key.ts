// The edge's service key inside the crypto core: imported once from the Worker secret EDGE_SERVICE_KEY, `<name>:<base64url of the 32-byte
// Ed25519 private key>`, and used only through the core (docs/specs/backend-api/v1.md, rule 13). The signer makes a core instance of its own,
// which holds this key and nothing else: never a person's keys, and never a Durable Object's instance, whose idle tail drops everything in it.
// So whoever holds the signer, a Durable Object's field or the module's scope, shares no memory with a person's keys through it.
import { type CompiledModule, type Environment, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ServiceSigner } from "./backend.ts";

const SECRET = /^([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{43})$/;

/** The key's name and private key from the secret's text, or undefined when it isn't one; never echoes the text. */
export function readServiceKey(secret: string | undefined): { readonly name: string; readonly seed: Uint8Array } | undefined {
  const [, name, seedText] = (secret ?? "").match(SECRET) ?? [];
  const seed = seedText === undefined ? undefined : decodeBase64url(seedText);
  return name === undefined || seed?.length !== 32 ? undefined : { name, seed };
}

/** The edge's service key as the Worker reads it, and the environment the edge serves, which its core instance is made for, with its server where it has one. */
export interface ServiceKeyInit {
  readonly environment: Environment;
  /** A standalone server's key id, which every crypto instance it makes names (`instanceOptions`); absent everywhere else. */
  readonly server?: Uint8Array;
  readonly name: string;
  readonly seed: Uint8Array;
}

/**
 * A signer over the key, in a new instance of `module` that holds only it, for the edge's environment, which every signature it makes names;
 * the seed is wiped once the core holds it. The core reads optional members only as own members, so each request is built member by member.
 */
export function coreSigner(module: CompiledModule, init: ServiceKeyInit): ServiceSigner {
  const instance = init.server === undefined ? { environment: init.environment } : { environment: init.environment, server: init.server };
  const key = SyloCrypto.instantiate(module, instance).importServiceKey(init.seed);
  init.seed.fill(0);
  return {
    key: init.name,
    sign(fields) {
      const { method, target, account, time, nonce, bodyDigest } = fields;
      const signed =
        fields.intent === undefined
          ? key.sign({ key: fields.key, method, target, account, time, nonce, bodyDigest })
          : key.sign({ key: fields.key, method, target, account, intent: fields.intent, time, nonce, bodyDigest });
      return Promise.resolve(signed);
    },
  };
}
