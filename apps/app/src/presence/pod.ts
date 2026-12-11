/**
 * Sealing and unlocking the pod, as this preview can act them out: both move PodState through its
 * real sequence (sealing → sealed, unsealing → awake), so every surface that reads presence (the
 * chip and its lock, PodPulse, the accessory, Today) shows it truthfully. Nothing is encrypted in
 * this preview; the screens that offer these say so.
 *
 *   await sealPod()               // explicit seal, 900 ms: the lock lands at 780 with `seal`
 *   const r = await unlockPod()   // the quick unseal (≤ 400 ms, `wake`), with no check of the person
 *
 * Timings: explicit seal 900 ms, quick unseal ≤ 400 ms. Unlocking asks for no face, finger or
 * passcode: the seal holds no key a check would open, and only payments and the Vault ask.
 */
import { t } from "@lingui/core/macro";
import { haptic } from "../design/haptics";
import { announce } from "../design/useReducedMotion";
import { usePresence } from "./store";

const SEAL_MS = 900;
const LOCK_AT = 780;
const UNSEAL_MS = 400;

export type UnlockResult = "unlocked" | "cancelled";

let busy = false;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Seal now: the pod closes; the lock lands with `seal`. Resolves once it's sealed. */
export async function sealPod(): Promise<void> {
  const p = usePresence.getState();
  if (busy || p.snapshot.podState === "sealed" || p.snapshot.podState === "sealing") return;
  busy = true;
  try {
    p.setSnapshot({ podState: "sealing", activity: null });
    await wait(LOCK_AT);
    haptic("seal");
    await wait(SEAL_MS - LOCK_AT);
    usePresence.getState().setSnapshot({ podState: "sealed" });
    announce(t`Sealed.`);
  } finally {
    busy = false;
  }
}

/** Unlock: the quick unseal, at once. `cancelled` is nothing to unlock (not sealed, or already moving). */
export async function unlockPod(): Promise<UnlockResult> {
  if (busy || usePresence.getState().snapshot.podState !== "sealed") return "cancelled";
  busy = true;
  try {
    usePresence.getState().setSnapshot({ podState: "unsealing" });
    haptic("wake");
    await wait(UNSEAL_MS);
    usePresence.getState().setSnapshot({ podState: "awake" });
    announce(t`Your pod is open.`);
    return "unlocked";
  } finally {
    busy = false;
  }
}
