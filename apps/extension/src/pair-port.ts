// The popup's line to the service worker: a port only this extension's own pages can open. Opening it is the person looking, which starts a pairing
// when there is none; a page may also ask to try again after a pairing ended, to disconnect this Chrome (at once), and to undo that within a few seconds.
// The popup is told the pairing's state each time it changes. Nothing else can send the service worker a message: it takes none from another extension or a page.
import type { PairHost } from "./pair-host.ts";

export type PopupAsk = { readonly type: "retry" } | { readonly type: "disconnect" } | { readonly type: "undo" };

export const PORT_NAME = "sylo.pair";

export function readAsk(message: unknown): PopupAsk | undefined {
  if (typeof message !== "object" || message === null) {
    return undefined;
  }
  const type = (message as Record<string, unknown>).type;
  return type === "retry" || type === "disconnect" || type === "undo" ? { type } : undefined;
}

export function servePopup(host: PairHost, disconnect: () => void, undo: () => void): void {
  chrome.runtime.onConnect.addListener((port) => {
    // Only this extension's own pages: the popup and the welcome page. A port from anything else is closed.
    if (port.name !== PORT_NAME || port.sender?.id !== chrome.runtime.id) {
      port.disconnect();
      return;
    }
    const tell = (): void => port.postMessage({ type: "state", state: host.state() });
    const unsubscribe = host.watch(tell);
    port.onDisconnect.addListener(unsubscribe);
    port.onMessage.addListener((message) => {
      const asked = readAsk(message)?.type;
      if (asked === "retry") {
        host.retry();
      } else if (asked === "disconnect") {
        disconnect();
      } else if (asked === "undo") {
        undo();
      }
    });
    tell();
    host.look();
  });
}
