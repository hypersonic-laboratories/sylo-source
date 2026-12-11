// What the platform's crypto module gives (crypto.ts on the web, crypto.native.ts on phones), so both are held to one shape.
import type { Environment, SyloCrypto } from "@sylo/crypto";

/** Opens an instance of the crypto core on this platform, serving one environment. */
export type OpenCrypto = (environment: Environment) => Promise<SyloCrypto>;

/**
 * Why the core didn't open: `no_webassembly` is a browser that can't run it at all, `load` is a web core that didn't load or start (the module
 * not served, not a module, or one the page can't instantiate), which another browser would not fix, and `no_build` is a phone build that
 * doesn't carry the core.
 */
export type CryptoUnavailableReason = "no_webassembly" | "load" | "no_build";

/** Thrown where this device can't run the crypto core: no module served, a browser without WebAssembly, or a phone build without the core. */
export class CryptoUnavailable extends Error {
  override readonly name = "CryptoUnavailable";
  readonly reason: CryptoUnavailableReason;

  constructor(message: string, options: { readonly reason: CryptoUnavailableReason; readonly cause?: unknown }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.reason = options.reason;
  }
}
