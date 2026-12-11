// For tests only: what your Sylo does when it makes a login on a sign-up (crypto objects spec, rule 361), through the REAL crypto core: holding `logins` under a sub-intent
// a device signed, it draws the password in the core and gives the copy it keeps and the fill it hands the browser. The password comes back here only so a test can compare it.
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { AppDevice } from "../device/app-device.ts";

export interface MadeLogin {
  readonly item: string;
  /** The copy as the pod keeps it: the bytes `pod_login_copy` carries (base64url) and a device adopts. */
  readonly copy: Uint8Array;
  /** The password the core drew, read from the fill the browser gets. */
  readonly password: string;
  readonly username: string | undefined;
}

export async function makeLogin(
  c: SyloCrypto,
  phone: AppDevice,
  server: { readonly heads: readonly Uint8Array[] },
  request: { readonly frame: string; readonly top: string; readonly now: number; readonly username?: string },
): Promise<MadeLogin> {
  const opened = c.openChain({ heads: [...server.heads], pinned: { account: phone.account() } });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const activation = c.createActivation();
  const signed = phone.signSubIntent(encodeBase64url(activation.keyObject), "logins");
  if (signed === undefined) {
    throw new Error("no sub-intent");
  }
  const keys = activation.openIntentKeys({
    chain: opened.chain,
    intent: decodeBase64url(signed.frame.intent) ?? new Uint8Array(),
    now: request.now,
    sealed: decodeBase64url(signed.frame.sealedKeys) ?? new Uint8Array(),
  });
  if (!keys.ok) {
    throw new Error(keys.code);
  }
  const fillKey = c.createFillKey({ run: "run-made", start: encodeBase64url(new Uint8Array(16).fill(4)) });
  if (!fillKey.ok) {
    throw new Error(fillKey.code);
  }
  const fill = new Uint8Array(16).fill(8);
  const made = activation.makePodLogin({
    chain: opened.chain,
    key: fillKey.fillKey.key,
    run: "run-made",
    fill,
    origin: request.frame,
    top: request.top,
    expires: request.now + 60_000,
    now: request.now,
    ...(request.username === undefined ? {} : { username: request.username }),
  });
  if (!made.ok) {
    throw new Error(made.code);
  }
  const opening = fillKey.fillKey.openFill({ fill, field: "password", origin: request.frame, top: request.top, now: request.now, sealed: made.sealed });
  if (!opening.ok || opening.kind !== "login" || opening.password === null) {
    throw new Error("the made fill did not open");
  }
  return { item: made.item, copy: made.copy, password: opening.password, username: request.username };
}
