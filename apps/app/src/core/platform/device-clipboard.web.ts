import type { ClipboardWriteOptions } from "./device-clipboard.ts";
import { writeTextOnWeb } from "./web-clipboard.ts";

/** Writes `text` to this device's clipboard; true only when it landed (the options are the phone's: a browser has no way to mark a write as secret). A web page is refused unless the person's tap is recent, and says so with false. */
export function writeDeviceClipboard(text: string, _options: ClipboardWriteOptions = {}): Promise<boolean> {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  return writeTextOnWeb<HTMLTextAreaElement>(text, {
    clipboard: nav?.clipboard,
    document: {
      get body() {
        return document.body;
      },
      get activeElement() {
        return document.activeElement as HTMLElement | null;
      },
      createElement: (tag) => document.createElement(tag),
      copySelection: () => document.execCommand("copy"),
    },
  });
}
