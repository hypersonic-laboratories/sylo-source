// Copies the crypto core's WebAssembly module, built in crypto/wasm (`tools/ci/rust.sh wasm shipped`), to where the web build serves it. Without
// it the web app still runs, as a browser that can't enroll as a device: dev tokens work, and sign-in says the device isn't set up.
//
// After `expo export`, web-preload.mjs adds a copy under a name made of its contents (`hashCryptoModule`), under /assets, which the page's headers
// keep for good and the page fetches: a name that never changes is asked for again on every load. /sylo_crypto.wasm stays, for the dev server and a
// tab left open across a deploy.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Where an export has the module's copy once `hashCryptoModule` has named it: `/assets/crypto/sylo_crypto-<the first 32 hex of its SHA-256>.wasm`. */
const NAMED_DIR = "assets/crypto";

/** Copies `dist`'s module to the name made of its contents and returns that path on the site; undefined when the export has none at its plain name. */
export function hashCryptoModule(dist) {
  const plain = join(dist, "sylo_crypto.wasm");
  if (!existsSync(plain)) {
    return undefined;
  }
  const hash = createHash("sha256").update(readFileSync(plain)).digest("hex").slice(0, 32);
  const path = `/${NAMED_DIR}/sylo_crypto-${hash}.wasm`;
  mkdirSync(join(dist, NAMED_DIR), { recursive: true });
  copyFileSync(plain, join(dist, path));
  return path;
}

if (import.meta.main) {
  const source = fileURLToPath(new URL("../../../crypto/wasm/dist/wasm/sylo_crypto.wasm", import.meta.url));
  const target = fileURLToPath(new URL("../public/sylo_crypto.wasm", import.meta.url));
  if (existsSync(source)) {
    mkdirSync(fileURLToPath(new URL("../public/", import.meta.url)), { recursive: true });
    copyFileSync(source, target);
    process.stdout.write("copy-crypto: the crypto core's module is in public/\n");
  } else {
    process.stdout.write("copy-crypto: no crypto core module (run tools/ci/rust.sh wasm shipped); the web build can't enroll as a device\n");
  }
}
