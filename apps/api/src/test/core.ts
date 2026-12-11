// The crypto core's release build for the backend's tests, as the backend loads it: through `wasmCore`, the adapter it runs in production.
import { type CompiledModule, type InstanceOptions, type ServiceKey, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import type { Deployment } from "../config.ts";
import type { Core } from "../core.ts";
import { type CoreLimits, MAX_CALL_BYTES, wasmCore } from "../core-wasm.ts";
import type { Signer } from "./fake-requests.ts";

let compiled: Promise<CompiledModule> | undefined;

/** The release module, compiled once for the whole run. */
export function releaseModule(): Promise<CompiledModule> {
  compiled ??= loadModule();
  return compiled;
}

/** A fresh instance of the release build, with the backend's options unless others are given. */
export async function instance(deployment: Deployment, options: Partial<InstanceOptions> = {}): Promise<SyloCrypto> {
  return SyloCrypto.instantiate(await releaseModule(), { environment: deployment, maxCallBytes: MAX_CALL_BYTES, ...options });
}

/** A fresh instance of the real core, behind the backend's adapter, as `deployment`'s verifier. */
export async function realCore(deployment: Deployment = "local", limits?: CoreLimits): Promise<Core> {
  return wasmCore(await instance(deployment), limits);
}

/** An Ed25519 seed imported into the core as the edge imports its service key, for `deployment`, whose name every signature carries. */
export async function serviceKeyFor(seed: Uint8Array, deployment: Deployment = "local"): Promise<ServiceKey> {
  return (await instance(deployment)).importServiceKey(seed);
}

/** Signs test requests the real way, as the edge's signer does: each request built member by member, as the core reads only own members. */
export async function serviceSigner(seed: Uint8Array, deployment: Deployment = "local"): Promise<Signer> {
  const key = await serviceKeyFor(seed, deployment);
  return (fields) => {
    const { method, target, account, time, nonce, bodyDigest } = fields;
    return fields.intent === undefined
      ? key.sign({ key: fields.key, method, target, account, time, nonce, bodyDigest })
      : key.sign({ key: fields.key, method, target, account, intent: fields.intent, time, nonce, bodyDigest });
  };
}
