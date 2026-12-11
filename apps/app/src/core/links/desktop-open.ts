// A link in the desktop app's window, handed to the system through the app's `link_open` command (apps/desktop/src-tauri/src/device.rs). The window
// loads only the app's own pages, and WebKit refuses a link's new window by that same check before it asks for the window, so a link opened the
// browser's way (`window.open`, an anchor's `target`) never reaches the person's browser from there: the page says where a link goes. The command
// waits for the system's opener, so the answer is whether the browser (or the mail or phone app) really took the address.

/** One call of `link_open` with an address: the window's own way in (./desktop-link.web.ts), or a fake in a test. */
export type LinkInvoke = (url: string) => Promise<unknown>;

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether the desktop app handed `url` to the system: true only when it says so, false when it refused, could not open it or did not answer. */
export async function openViaDesktop(invoke: LinkInvoke, url: string): Promise<boolean> {
  try {
    const answer = await invoke(url);
    return isMap(answer) && answer.ok === true;
  } catch {
    return false;
  }
}
