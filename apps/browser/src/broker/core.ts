// The crypto core for the broker's Node, from the WebAssembly binding: the one place the broker reaches the core. The box serves one person,
// so one instance holds every key it makes, the filler's (filler-core.ts) and the home's (home-core.ts), each until it is dropped or the box stops.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";

/** The core on the release module. Its instance checks no chain, so the environment names only the strictest verifier, whatever deployment runs the box. */
export async function loadCore(): Promise<SyloCrypto> {
  return SyloCrypto.instantiate(await loadModule(), { environment: "production" });
}
