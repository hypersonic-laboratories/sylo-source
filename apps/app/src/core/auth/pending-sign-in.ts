// An emailed code that is on its way, kept on this device for as long as the code lives: the app can restart while the person is in their mail
// app reading the code (the system ends a background app, a development build reloads), and sign-in then opens on the code step instead of at the
// start. Only what is needed to go on is kept (the address, the backend's challenge, when it stops working), in the platform's secure store, never the
// code that was typed; without the code the challenge opens nothing, and it is gone once the code is used.
import type { DeviceStore } from "../platform/device-store.ts";
import { orderedKey } from "../platform/ordered-key.ts";

const PENDING_KEY = "sylo.sign-in-pending";

/** How long a code lives (the backend's 10 minutes): past it the pending sign-in is dropped, and sign-in starts at the address. */
export const PENDING_MS = 10 * 60_000;

export interface PendingSignIn {
  /** The address the code went to, as it was sent. */
  readonly email: string;
  /** The backend's challenge the code goes back with. */
  readonly challenge: string;
  /** When the code stops working (ms since the epoch). */
  readonly expires: number;
}

// kept in order (core/platform/ordered-key.ts): a code saved as it was sent can't land after the sign-in that used it forgot it
const pendingKey = orderedKey(PENDING_KEY);

export function savePendingSignIn(store: DeviceStore, pending: PendingSignIn): Promise<void> {
  return pendingKey.write(store, JSON.stringify(pending));
}

export function forgetPendingSignIn(store: DeviceStore): Promise<void> {
  return pendingKey.write(store, undefined);
}

/** The code on its way, if one is and it is still good; anything else (nothing kept, damaged, too old) is dropped and reads as none. */
export async function loadPendingSignIn(store: DeviceStore, now: number = Date.now()): Promise<PendingSignIn | undefined> {
  const text = await store.get(PENDING_KEY);
  if (text === undefined) {
    return undefined;
  }
  const pending = parse(text);
  // an expiry further off than a code lives is a clock gone wrong (or something not ours): dropped as well
  if (pending === undefined || now >= pending.expires || pending.expires - now > PENDING_MS) {
    await forgetPendingSignIn(store);
    return undefined;
  }
  return pending;
}

function parse(text: string): PendingSignIn | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const email = Reflect.get(value, "email");
  const challenge = Reflect.get(value, "challenge");
  const expires = Reflect.get(value, "expires");
  return typeof email === "string" &&
    email !== "" &&
    typeof challenge === "string" &&
    challenge !== "" &&
    typeof expires === "number" &&
    Number.isFinite(expires)
    ? { email, challenge, expires }
    : undefined;
}
