// A pairing's two sides for the backend's own tests: an approver, a person signed in with a listed, registered phone holding a push token,
// and a joiner's requests, which carry no credential, from a source address the test names. Shares and boxes are opaque bytes to the backend.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { NotifyKind, PushResult, PushSender, PushTarget } from "../push/notifications.ts";
import { type BackendOptions, bearer, devSignIn, json, type RawAnswer, type RawRequest, type SignedIn, startBackend, type TestBackend } from "./backend.ts";
import { fakePlace } from "./fake-core.ts";
import { appWrite, deviceId, enroll } from "./fake-requests.ts";

export const PHONE = deviceId(1);
export const LAPTOP = deviceId(2);
export const NEW_DEVICE = deviceId(9);
/** A web entry a head lists beside the phone and the laptop (crypto objects rule 246). */
export const WEB_DEVICE = deviceId(5);
export const PHONE_TOKEN = "c9Xq-2:APA91bH_phone";

/** A push service's sender that keeps each notification it was given. */
export class KeptSender implements PushSender {
  readonly sent: { readonly target: PushTarget; readonly kind: NotifyKind }[] = [];

  send(target: PushTarget, kind: NotifyKind): Promise<PushResult> {
    this.sent.push({ target, kind });
    return Promise.resolve("sent");
  }

  close(): void {}
}

export interface Approver {
  readonly user: SignedIn;
  readonly account: Uint8Array;
}

/** Fixed bytes named by a text, for ids, shares, tickets and boxes. */
export function bytesOf(text: string, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const encoded = new TextEncoder().encode(text);
  for (let index = 0; index < size; index++) {
    out[index] = (encoded[index % encoded.length] ?? 0) ^ index;
  }
  return out;
}

export const b64 = encodeBase64url;

/** A backend with an FCM sender that keeps what it sends, and the joiner's limits the test gives. */
export async function pairingBackend(options: BackendOptions = {}): Promise<{ readonly backend: TestBackend; readonly fcm: KeptSender }> {
  const fcm = new KeptSender();
  const backend = await startBackend({ devNames: ["dev-a", "dev-b"], push: { fcm }, ...options });
  return { backend, fcm };
}

/** A person whose account lists `devices`, each registered, the first with a push token, signed in from it. */
export async function approver(
  backend: TestBackend,
  name = "dev-a",
  devices: readonly string[] = [PHONE, LAPTOP],
  web: readonly string[] = [],
): Promise<Approver> {
  return signedInApprover(backend, await devSignIn(backend, name), { salt: name, devices, web });
}

/** `approver` for a person signed in already, by email where a deployment takes no dev sign-in. */
export async function signedInApprover(
  backend: TestBackend,
  user: SignedIn,
  options: { readonly salt?: string; readonly devices?: readonly string[]; readonly web?: readonly string[] } = {},
): Promise<Approver> {
  const { salt = user.user, devices = [PHONE, LAPTOP], web = [] } = options;
  const account = await enroll(backend, user, devices, salt, web);
  for (const device of devices) {
    const registered = await backend.send(
      appWrite(backend, user.token, device, json("PUT", `/v1/devices/${device}`, { platform: web.includes(device) ? "web" : "android" })),
    );
    if (registered.status !== 200) {
      throw new Error(`registering answered ${registered.status}`);
    }
  }
  const token = await backend.send(
    appWrite(backend, user.token, devices[0] ?? PHONE, json("PUT", `/v1/devices/${devices[0]}/push`, { service: "fcm", token: PHONE_TOKEN })),
  );
  if (token.status !== 200) {
    throw new Error(`setting the push token answered ${token.status}`);
  }
  return { user, account };
}

/** A joiner's request: no credential, from `source` as Railway's proxy would say. */
export function joinerSend(backend: TestBackend, method: string, target: string, body?: unknown, source = "192.0.2.10"): Promise<RawAnswer> {
  const request: RawRequest = {
    method,
    target,
    headers: [["x-real-ip", source], ...(body === undefined ? [] : [["content-type", "application/json"] as const])],
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
  return backend.send(request);
}

/** An app's write by a device of the approver's, its proof by a presence key where `presence` says. */
export function approverWrite(
  backend: TestBackend,
  who: Approver,
  request: RawRequest,
  options: { readonly device?: string; readonly presence?: boolean } = {},
) {
  return backend.send(appWrite(backend, who.user.token, options.device ?? PHONE, request, options.presence === true ? { role: "biometric" } : {}));
}

/** An app's read with the approver's token. */
export function approverRead(backend: TestBackend, who: { readonly user: { readonly token: string } }, target: string): Promise<RawAnswer> {
  return backend.send({ method: "GET", target, headers: [bearer(who.user.token)] });
}

/** A place token the edge's key signed, the fake core's way, at the backend's clock. */
export function placeToken(backend: TestBackend, at = backend.clock.now) {
  return fakePlace(backend.environment, backend.serviceKey.publicKey, { country: "DE", region: "Berlin", city: "Berlin", at, key: "edge-1" });
}

export interface JoinerPairing {
  readonly id: string;
  readonly ticket: string;
  readonly lookup: string;
}

/** A joiner makes a pairing of `kind` and shows its code (rules 127 and 129). */
export async function joinerMakes(backend: TestBackend, kind: "device" | "browser", name = "joiner"): Promise<JoinerPairing> {
  const id = b64(bytesOf(`${name} pairing`, 16));
  const ticket = b64(bytesOf(`${name} ticket`, 32));
  const made = await joinerSend(backend, "POST", "/v1/pairings", { id, kind, exp: backend.clock.now + 60_000, share: b64(bytesOf(`${name} Ya`, 32)), ticket });
  if (made.status !== 200) {
    throw new Error(`making a pairing answered ${made.status} ${JSON.stringify(made.json)}`);
  }
  return { id, ticket, lookup: String(made.json?.lookup) };
}

/** The approver answers a joiner's pairing it found, and the joiner offers: a pairing `offered`, as the approver will approve it. */
export async function offeredByJoiner(backend: TestBackend, who: Approver, kind: "device" | "browser", name = "joiner"): Promise<JoinerPairing> {
  const pairing = await joinerMakes(backend, kind, name);
  const answered = await approverWrite(backend, who, json("POST", `/v1/pairings/${pairing.id}/answer`, { share: b64(bytesOf(`${name} Yb`, 32)) }));
  if (answered.status !== 200) {
    throw new Error(`answering answered ${answered.status} ${JSON.stringify(answered.json)}`);
  }
  const offered = await joinerSend(backend, "POST", `/v1/pairings/${pairing.id}/offer`, offerOf(backend, pairing, name));
  if (offered.status !== 200) {
    throw new Error(`offering answered ${offered.status} ${JSON.stringify(offered.json)}`);
  }
  return pairing;
}

export function offerOf(backend: TestBackend, pairing: Pick<JoinerPairing, "ticket">, name = "joiner") {
  return { ticket: pairing.ticket, offer: b64(bytesOf(`${name} offer box`, 120)), place: placeToken(backend) };
}

/** The joiner's poll (rule 133). */
export function poll(backend: TestBackend, pairing: Pick<JoinerPairing, "id" | "ticket">, source?: string): Promise<RawAnswer> {
  return joinerSend(backend, "POST", `/v1/pairings/${pairing.id}/poll`, { ticket: pairing.ticket }, source);
}
