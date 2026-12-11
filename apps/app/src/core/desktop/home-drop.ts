// On a desktop, the head that brings the Sylo back to the cloud without its computer is signed by the app's own native code alone
// (apps/desktop/src-tauri/src/home/leave/native.rs; keys/native_kinds.rs refuses the page a home statement): the page hands `home_leave` its
// device's key set's name and the account's chain, both public, the app asks the person with its own sheet and presence check, and hands
// back the head for the page to post as any head (client protocol, rule 997). Without the computer's removal (`remove`) or with it.
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes home.ts on phones and home.web.ts on the web.
import { windowHome } from "./home";
import type { Home } from "./home-commands.ts";

/** What signing a drop came to: the head, or why not (the sheet's answer, or the Mac's fixed reason). */
export type SignedDrop = { readonly ok: true; readonly head: Uint8Array } | { readonly ok: false; readonly code: string };

/** The desktop's drop over `who`, this device's key set's name and chain; `home` is the window's own, a stand-in in tests. */
export function desktopDrop(
  who: () => Promise<{ readonly tag: string; readonly heads: readonly Uint8Array[] } | undefined>,
  home: Home = windowHome(true),
): (remove: boolean) => Promise<SignedDrop> {
  return async (remove) => {
    const parts = await who();
    if (parts === undefined) {
      return { ok: false, code: "unavailable_here" };
    }
    const answer = await home.leave({ tag: parts.tag, heads: parts.heads, remove });
    if (answer.ok) {
      return answer.head === undefined ? { ok: false, code: "failed" } : { ok: true, head: answer.head };
    }
    return { ok: false, code: answer.code === "commit" ? "failed" : (answer.reason ?? answer.code) };
  };
}
