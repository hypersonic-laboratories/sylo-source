// The provider's consent page on iOS and Android: the system's sign-in sheet, which comes back once the edge sends the browser to the native apps'
// return address. The web build takes browser.ts instead.
import * as WebBrowser from "expo-web-browser";
import { APP_SCHEME } from "../config/build-identity.ts";
import type { ConsentBrowser } from "./connect-core.ts";

/**
 * The native apps' return address: the edge's `CONNECT_RETURN_NATIVE`, in the app's own scheme (app.json's `scheme`), or in this build's own,
 * which its `hello` named (core/chat/store.ts) and its environment's edge lists.
 */
export function nativeReturn(scheme: string = APP_SCHEME): string {
  return `${scheme}://connected`;
}

export function consentBrowser(): ConsentBrowser {
  return {
    begin: () => ({
      show: async (url, returnScheme) => {
        const result = await WebBrowser.openAuthSessionAsync(url, nativeReturn(returnScheme));
        return result.type === "success" ? "returned" : "closed";
      },
      close: () => {
        try {
          WebBrowser.dismissAuthSession();
        } catch {
          // Nothing shown, or a platform whose sheet closes itself.
        }
      },
    }),
  };
}
