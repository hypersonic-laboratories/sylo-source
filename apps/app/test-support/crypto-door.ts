// What the tests' `@/core/device/crypto` is (vitest.config.ts): the platform's `openCrypto`, with the WebAssembly module read from disk where the browser would fetch it.
import { type Environment, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";

export const openCrypto = async (environment: Environment): Promise<SyloCrypto> => SyloCrypto.instantiate(await loadModule(), { environment });
