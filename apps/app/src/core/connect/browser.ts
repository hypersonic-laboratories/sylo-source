// The provider's consent page on the web (consent-web.ts). iOS and Android builds take browser.native.ts instead: Metro picks either for an
// import of "./browser" without an extension, and the web's own is kept in a file of its own so its tests and the types see it whichever is picked.
import type { ConsentBrowser } from "./connect-core.ts";
import { consentBrowser as web } from "./consent-web.ts";

export function consentBrowser(): ConsentBrowser {
  return web();
}
