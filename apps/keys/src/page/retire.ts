// Sign-out of a web device (crypto objects rule 258; backend API rule 150; DESIGN-3 section 2.8): the page signs a retire statement with its
// background key (which needs no rest key, so it works while locked), keeps it as `pending-retire`, wipes the whole store, and sends the
// statement to the edge, which verifies it itself (the backend refuses a web session's cancel). Offline, the statement waits in the store and is
// sent at the next boot; the entry lapses in at most 30 days either way, and the person can remove it from the phone.

import type { SyloCrypto } from "@sylo/crypto";
import { sign } from "./background.ts";
import { concat } from "./bytes.ts";
import type { WebDeviceCore } from "./core.ts";
import { STORED } from "./device.ts";
import type { Relay } from "./relay.ts";
import type { Store } from "./store.ts";

export interface RetireDeps {
  readonly crypto: SyloCrypto;
  readonly core: WebDeviceCore;
  readonly store: Store;
  readonly relay: Relay;
  readonly now: () => number;
}

const ACCOUNT_LEN = 32;
/** Codes of a send that may succeed later; any other refusal is final (the edge will never take the statement). */
const RETRYABLE = new Set(["network", "rate_limited", "unexpected", "unavailable"]);

/** The retire statement for the stored device, signed with the background key, or undefined when the store holds no device to retire. */
export async function signRetire(deps: RetireDeps): Promise<{ readonly account: Uint8Array; readonly cancel: Uint8Array } | undefined> {
  const { store, crypto, core } = deps;
  const [account, device, backgroundPk, head, background] = await Promise.all([
    store.get(STORED.account),
    store.get(STORED.device),
    store.get(STORED.backgroundPk),
    store.get(STORED.head),
    store.getKey(STORED.background),
  ]);
  if (account === undefined || device === undefined || backgroundPk === undefined || head === undefined || background === undefined) {
    return undefined;
  }
  const decoded = crypto.decodeObject("bundle", head);
  if (!decoded.ok) {
    return undefined;
  }
  const prepared = core.prepareRetire({ account, bundle: decoded.id, by: crypto.keyId("es256", backgroundPk), device, at: deps.now() });
  if (!prepared.ok) {
    return undefined;
  }
  const signature = await sign(background, prepared.message);
  const finished = core.finishRetire({ body: prepared.body, key: backgroundPk, signature });
  return finished.ok ? { account, cancel: finished.cancel } : undefined;
}

/** Sends the pending retire, when the store holds one, and clears that row alone once the edge took it (or refused it for good): the person
 * may have joined this computer again since the sign-out, and that device's rows stay. Never throws. */
export async function resendPending(deps: RetireDeps): Promise<void> {
  try {
    const pending = await deps.store.get(STORED.pendingRetire);
    if (pending === undefined || pending.length <= ACCOUNT_LEN) {
      return;
    }
    const sent = await deps.relay.edgeCancel(pending.slice(0, ACCOUNT_LEN), pending.slice(ACCOUNT_LEN));
    if (sent.ok || !RETRYABLE.has(sent.code)) {
      await deps.store.remove([STORED.pendingRetire]);
    }
  } catch {
    // The store or the network failed: the statement stays for the next boot.
  }
}

/** Wipes the origin's storage and leaves the signed statement alone in it. */
export async function wipeKeepingRetire(store: Store, statement: { readonly account: Uint8Array; readonly cancel: Uint8Array } | undefined): Promise<void> {
  await store.wipe();
  if (statement !== undefined) {
    await store.put({ [STORED.pendingRetire]: concat(statement.account, statement.cancel) });
  }
}
