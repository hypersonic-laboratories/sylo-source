// The phone's keys (modules/sylo-keys) as the device code takes them: a presence key's check comes back as a typed outcome, never a thrown
// error. Undefined in a binary built before the module, which then signs in without enrolling, as a build without the crypto core does.
import { SyloKeys } from "../../../modules/sylo-keys/index.ts";
import type { Biometrics, CheckedSignature, HeldLockOpen, KeyLevel, PlatformKeys, PresenceHold } from "./key-store.ts";

const LEVELS: readonly string[] = ["secure-enclave", "strongbox", "tee", "software"] satisfies readonly KeyLevel[];

export function platformKeys(): PlatformKeys | undefined {
  const native = SyloKeys;
  if (native === null) {
    return undefined;
  }
  return {
    generate: async (alias, purpose) => {
      const made = await native.generate(alias, purpose);
      if (!LEVELS.includes(made.level)) {
        throw new Error("the key module named no level this app knows");
      }
      return { publicKey: made.publicKey, level: made.level as KeyLevel };
    },
    publicKey: (alias) => native.publicKey(alias) ?? undefined,
    signNow: (alias, message) => native.signNow(alias, message),
    ...(native.signBackground === undefined
      ? {}
      : { signBackground: (alias: string, message: Uint8Array) => native.signBackground?.(alias, message) as Promise<Uint8Array> }),
    sign: async (alias, message, prompt): Promise<CheckedSignature> => {
      try {
        return { ok: true, signature: await native.sign(alias, message, prompt) };
      } catch (error) {
        return { ok: false, reason: reasonOf(error) };
      }
    },
    hold: (prompt, purpose): PresenceHold | undefined => {
      const begin = native.beginPresence?.bind(native);
      const signHeld = native.signHeld?.bind(native);
      const end = native.endPresence?.bind(native);
      const lockOpenHeld = native.lockOpenHeld?.bind(native);
      if (begin === undefined || signHeld === undefined || end === undefined) {
        return undefined;
      }
      let handle: string;
      try {
        handle = purpose === undefined ? begin(prompt) : begin(prompt, purpose);
      } catch {
        // a binary built before holds had a purpose: it makes none, so each signature asks on its own
        return undefined;
      }
      return {
        sign: async (alias, message) => {
          try {
            return { ok: true, signature: await signHeld(handle, alias, message, prompt) };
          } catch (error) {
            return { ok: false, reason: reasonOf(error) };
          }
        },
        ...(lockOpenHeld === undefined
          ? {}
          : {
              openLock: async (_alias: string | undefined, lockPrompt: string): Promise<HeldLockOpen> => {
                try {
                  return { ok: true, bytes: await lockOpenHeld(handle, lockPrompt) };
                } catch (error) {
                  return { ok: false, reason: lockReasonOf(reasonOf(error)) };
                }
              },
            }),
        end: () => end(handle),
      };
    },
    agree: (alias, point) => native.agree(alias, point),
    remove: (alias) => native.remove(alias),
    store: (name, bytes) => native.store(name, bytes),
    load: (name) => native.load(name) ?? undefined,
    erase: (name) => native.erase(name),
    biometrics: () => {
      const said = native.biometrics();
      return said === "available" || said === "not-enrolled" ? said : ("unavailable" satisfies Biometrics);
    },
    softwareFallback: () => native.softwareFallback(),
    ...(native.asksPerson === undefined ? {} : { asksPerson: (alias: string) => native.asksPerson?.(alias) === true }),
  };
}

/** A refused check of the Locked copy: a dismissed sheet, a failure, or no copy or key to ask (the world then offers the password). */
function lockReasonOf(reason: ReturnType<typeof reasonOf>): "cancelled" | "none" | "failed" {
  if (reason === "cancelled" || reason === "failed") {
    return reason;
  }
  return "none";
}

function reasonOf(error: unknown): Exclude<CheckedSignature, { readonly ok: true }>["reason"] {
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  switch (code) {
    case "ERR_CANCELLED":
      return "cancelled";
    case "ERR_UNAVAILABLE":
      return "unavailable";
    case "ERR_INVALIDATED":
    case "ERR_NO_KEY":
      return "invalidated";
    default:
      return "failed";
  }
}
