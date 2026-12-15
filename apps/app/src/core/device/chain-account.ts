// The account an install pinned to a person's server finds its Emergency Kit by: the account of a chain the crypto core opened, never one a
// token the server minted names (a server can mint any account's id into a token without a relay at all).
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Environment } from "../config/endpoints.ts";
import { type BackendTarget, fetchChain } from "../recovery/backend.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes crypto.native.ts on phones and crypto.ts on the web.
import { openCrypto } from "./crypto";
import type { OpenCrypto } from "./open-crypto.ts";

/**
 * The account of the chain the session's backend serves, as the crypto core reports it once the chain opened there, or undefined. The core's
 * instance names the install's server, so a chain of another server never opens: a pinned install finds the Kit only of an account that
 * lives on its own server, whatever account a token the server minted names.
 */
export async function chainAccount(
  target: BackendTarget,
  environment: Environment,
  open: OpenCrypto = openCrypto,
  fetchHeads: (target: BackendTarget) => Promise<Uint8Array[]> = fetchChain,
): Promise<string | undefined> {
  const heads = await fetchHeads(target).catch(() => undefined);
  if (heads === undefined || heads.length === 0) {
    return undefined;
  }
  const crypto = await open(environment).catch(() => undefined);
  if (crypto === undefined) {
    return undefined;
  }
  try {
    const opened = crypto.openChain({ heads, pinned: null });
    return opened.ok ? encodeBase64url(opened.account) : undefined;
  } catch {
    return undefined;
  } finally {
    crypto.dropAll();
  }
}
