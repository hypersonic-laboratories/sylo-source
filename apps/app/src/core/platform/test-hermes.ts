// For tests only: a phone's JavaScript engine as React Native's Hermes is, with no Web Crypto, and Expo's native v4 UUIDs (NSUUID,
// java.util.UUID) as the secure source the app falls back to. Node's own crypto stands in for the platform's generator.
import { vi } from "vitest";

const nodeCrypto: Crypto = Reflect.get(globalThis, "crypto");

/** Takes `crypto` away and installs Expo's `uuidv4`, until `vi.unstubAllGlobals()`. */
export function asOnPhone(): void {
  vi.stubGlobal("crypto", undefined);
  vi.stubGlobal("expo", { uuidv4: () => nodeCrypto.randomUUID() });
}

/** `make` with Web Crypto back for a moment: the crypto core's phone binding draws on the OS's generator, which its stand-in here can't. */
export function withWebCrypto<T>(make: () => T): T {
  const now = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: nodeCrypto, configurable: true, writable: true });
  try {
    return make();
  } finally {
    if (now !== undefined) {
      Object.defineProperty(globalThis, "crypto", now);
    }
  }
}
