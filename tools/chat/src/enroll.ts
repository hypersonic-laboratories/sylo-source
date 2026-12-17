// Enrolls the terminal client as a dev device, the first time a dev user signs in at a backend: the crypto core makes the device's ARK and
// keys and signs the account's genesis head, which the backend stores (docs/specs/backend-api/v1.md, rule 22), and the device registers itself
// with a request proof (rule 24). The device and its genesis are made before the sign-in, which names the device's identity key: the backend
// starts the account only under that identity. The device's file holds its ARK and keys in the clear, so it stays in ~/.sylo and is only a dev
// device's: production's verifiers refuse every chain that lists one.
import { join } from "node:path";
import { type CompiledModule, type DevDevice, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { loadCore } from "./core-module.ts";
import { deploymentOf, type Environment } from "./options.ts";
import { diskFiles, type Files, readObjectFile, SignInError } from "./sign-in.ts";

const REQUEST_TIMEOUT_MS = 15_000;
/** The scopes a new dev account starts with an epoch of: what session intents name, and `workspace` so its computer's home can be sealed. */
const FIRST_SCOPES = ["conversation", "core", "workspace"] as const;

/** `~/.sylo/dev-devices-<env>.json`: each dev user's device file and genesis head, base64url, by dev name. */
export function deviceFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `dev-devices-${env}.json`);
}

export interface DeviceInput {
  readonly home: string;
  readonly env: Environment;
  readonly user: string;
  /**
   * The key id of the server the account lives on, for a server of a person's own: every head the device signs names it, and every chain it opens
   * must (crypto objects spec, rule 367). None for Sylo's own deployments.
   */
  readonly server?: Uint8Array;
  readonly files?: Files;
  readonly now?: () => number;
}

/** A crypto core instance for the device's deployment, and for its server where it has one of its own. */
export function deviceCore(module: CompiledModule, input: Pick<DeviceInput, "env" | "server">): SyloCrypto {
  return SyloCrypto.instantiate(module, { environment: deploymentOf(input.env), ...(input.server === undefined ? {} : { server: input.server }) });
}

export interface EnrollInput extends DeviceInput {
  readonly api: string;
  /** A backend token of the user's, who has no account yet. */
  readonly token: string;
  readonly fetch?: typeof fetch;
}

function ok<T extends { readonly ok: boolean }>(result: T, doing: string): Extract<T, { ok: true }> {
  if (!result.ok) {
    throw new SignInError(`the crypto core refused ${doing}: ${"code" in result ? String(result.code) : "no reason given"}`);
  }
  return result as Extract<T, { ok: true }>;
}

/**
 * The user's dev device and its genesis, as saved, or made and saved now: kept before anything is posted, so a sign-in names its identity and
 * a retry after a lost answer posts the same genesis, which the backend answers as it did the first time.
 */
export function savedDevice(crypto: SyloCrypto, input: DeviceInput): { readonly device: DevDevice; readonly genesis: Uint8Array } {
  const files = input.files ?? diskFiles;
  const path = deviceFile(input.home, input.env);
  const devices = readObjectFile(files, path);
  const saved = devices[input.user];
  if (typeof saved === "object" && saved !== null) {
    const file = decodeBase64url(String(Reflect.get(saved, "device")));
    const genesis = decodeBase64url(String(Reflect.get(saved, "genesis")));
    if (file === undefined || genesis === undefined) {
      throw new SignInError(`${path} holds an entry for ${input.user} that isn't a dev device; nothing was changed`);
    }
    return { device: ok(crypto.importDevDevice(file), "the saved dev device").device, genesis };
  }
  const now = (input.now ?? Date.now)();
  const device = crypto.createDevDevice();
  const genesis = ok(device.genesis({ at: now, epochs: FIRST_SCOPES.map((scope) => ({ scope, epoch: 1, from: now })) }), "a genesis").head;
  files.writeText(
    path,
    `${JSON.stringify({ ...devices, [input.user]: { device: encodeBase64url(device.export()), genesis: encodeBase64url(genesis) } }, null, 2)}\n`,
  );
  return { device, genesis };
}

/** The identity public key of the user's dev device, made now if there is none yet: what a sign-in names. */
export async function deviceIdentity(input: DeviceInput): Promise<Uint8Array> {
  const crypto = deviceCore(await loadCore(), input);
  try {
    return savedDevice(crypto, input).device.info().identity;
  } finally {
    crypto.dropAll();
  }
}

/** The backend refused the genesis (`bundle_refused`), with its reason: `key_mismatch` when the sign-in named another identity than this device's. */
export class GenesisRefused extends SignInError {
  readonly detail: string;

  constructor(message: string, detail: string) {
    super(message);
    this.detail = detail;
  }
}

/** Posts the device's genesis and registers the device. Another genesis already stored for the user is final: retrying can't change it. */
export async function enroll(input: EnrollInput): Promise<void> {
  const now = (input.now ?? Date.now)();
  const crypto = deviceCore(await loadCore(), input);
  try {
    const { device, genesis } = savedDevice(crypto, input);
    const stored = await send(input, "POST", "/v1/bundle", JSON.stringify({ head: encodeBase64url(genesis) }));
    if (stored.status === 409 && codeOf(stored.json) === " (head_conflict)") {
      throw new SignInError(
        `${new URL(input.api).host} holds another first head for ${input.user}: the account began on another device, so this terminal can't start it`,
      );
    }
    if (stored.status === 400 && codeOf(stored.json) === " (bundle_refused)") {
      const detail = detailOf(stored.json);
      throw new GenesisRefused(`${new URL(input.api).host} refused ${input.user}'s genesis: bundle_refused, ${detail || "no detail"}`, detail);
    }
    if (stored.status !== 200) {
      throw new SignInError(`${new URL(input.api).host} didn't take ${input.user}'s genesis: HTTP ${stored.status}${codeOf(stored.json)}`);
    }
    const account = ok(crypto.openChain({ heads: [genesis], pinned: null }), "its own genesis").account;
    const target = `/v1/devices/${encodeBase64url(device.info().id)}`;
    const body = JSON.stringify({ platform: "terminal" });
    const request = crypto.requestDigest({ method: "PUT", target, body: new TextEncoder().encode(body) });
    const proof = ok(device.sign("request-proof", { account, bundle: account, request, at: now }, "background"), "a request proof").signed;
    const registered = await send(input, "PUT", target, body, { "sylo-proof": encodeBase64url(proof) });
    if (registered.status !== 200) {
      throw new SignInError(`${new URL(input.api).host} didn't register ${input.user}'s terminal: HTTP ${registered.status}${codeOf(registered.json)}`);
    }
  } finally {
    crypto.dropAll();
  }
}

// The refusal's detail: one of the crypto objects spec's codes, or nothing.
function detailOf(json: unknown): string {
  const detail = typeof json === "object" && json !== null ? Reflect.get(json, "detail") : undefined;
  return typeof detail === "string" && /^[a-z_]{1,40}$/.test(detail) ? detail : "";
}

function codeOf(json: unknown): string {
  const code = typeof json === "object" && json !== null ? Reflect.get(json, "error") : undefined;
  return typeof code === "string" && /^[a-z_]{1,40}$/.test(code) ? ` (${code})` : "";
}

async function send(
  input: EnrollInput,
  method: string,
  target: string,
  body: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<{ readonly status: number; readonly json: unknown }> {
  let response: Response;
  try {
    response = await (input.fetch ?? fetch)(new URL(target, input.api), {
      method,
      headers: { ...headers, authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new SignInError(`couldn't reach the backend at ${new URL(input.api).host}`, { cause: error });
  }
  const text = await response.text();
  try {
    return { status: response.status, json: JSON.parse(text) };
  } catch {
    return { status: response.status, json: undefined };
  }
}
