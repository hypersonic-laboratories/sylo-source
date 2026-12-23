// The crypto core on the web: the WebAssembly module the web build serves, instantiated in the page; in the desktop app's window, the app's
// own native instance of the core instead (core/desktop/native-door.ts), so no key the core holds is ever in the page's memory. iOS and Android
// builds take crypto.native.ts instead, the core compiled for the phone: Metro picks it for an import of "./crypto" without an extension.
import { SyloCrypto } from "@sylo/crypto";
import { nativeInstances } from "../desktop/native-door.ts";
import { windowNative } from "../desktop/native-window.ts";
import { instanceOptions, namingServer } from "../server/core.ts";
import { installedPin } from "../server/install-pin.ts";
import { CryptoUnavailable, type OpenCrypto } from "./open-crypto.ts";

/** The crypto core module's plain name, which the dev server and every export serve (scripts/copy-crypto.mjs copies it there). */
const MODULE_PATH = "/sylo_crypto.wasm";

/** Where this page has the module: an export names it by its contents in <meta name="sylo-crypto"> (scripts/web-preload.mjs), so a browser keeps it for good. */
function modulePath(): string {
  const doc = Reflect.get(globalThis, "document") as Pick<Document, "querySelector"> | undefined;
  return doc?.querySelector<HTMLMetaElement>('meta[name="sylo-crypto"]')?.content || MODULE_PATH;
}

export const openCrypto: OpenCrypto = async (environment) => {
  // every instance names the server the install is pinned to, as a phone's does: only the desktop window keeps a pin, and a browser tab none
  const server = (await installedPin())?.keyId;
  const options = instanceOptions(environment, server);
  const native = windowNative();
  if (native !== undefined) {
    let crypto: SyloCrypto;
    try {
      crypto = SyloCrypto.fromNative(nativeInstances(native.door, native.invoke), options);
    } catch (error) {
      throw new CryptoUnavailable("the app's crypto core didn't start", { reason: "load", cause: error });
    }
    return namingServer(crypto, server);
  }
  const module = await loadModule();
  let crypto: SyloCrypto;
  try {
    crypto = await SyloCrypto.instantiate(module, options);
  } catch (error) {
    throw new CryptoUnavailable("the crypto core didn't start", { reason: "load", cause: error });
  }
  return namingServer(crypto, server);
};

async function loadModule(): Promise<object> {
  if (typeof WebAssembly === "undefined") {
    throw new CryptoUnavailable("this browser can't run WebAssembly", { reason: "no_webassembly" });
  }
  const named = modulePath();
  try {
    return await compiledFrom(named);
  } catch (error) {
    // a tab open across a deploy that changed the module names a file the site no longer has; every export keeps the plain name too
    if (named === MODULE_PATH) {
      throw error;
    }
    return compiledFrom(MODULE_PATH);
  }
}

async function compiledFrom(path: string): Promise<object> {
  let response: Response;
  try {
    response = await fetch(path);
  } catch (error) {
    throw new CryptoUnavailable("couldn't load the crypto core", { reason: "load", cause: error });
  }
  if (!response.ok) {
    throw new CryptoUnavailable(`the crypto core isn't served here (HTTP ${response.status})`, { reason: "load" });
  }
  // streaming takes only a type that is exactly application/wasm once trimmed (any case, no parameter); it compiles while the module downloads, and one
  // compiled before comes from the browser's code cache. Any other type, or a stream refused for any reason, is compiled whole
  const type = (response.headers.get("content-type") ?? "").trim().toLowerCase();
  if (typeof WebAssembly.compileStreaming === "function" && type === "application/wasm") {
    const whole = response.clone();
    try {
      return await WebAssembly.compileStreaming(response);
    } catch {
      response = whole;
    }
  }
  try {
    return await WebAssembly.compile(await response.arrayBuffer());
  } catch (error) {
    // A dev server with no module there answers with the app's own page, which is no module.
    throw new CryptoUnavailable("the crypto core served here isn't a module", { reason: "load", cause: error });
  }
}
