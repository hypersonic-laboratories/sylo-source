/**
 * Whether the take-over screen may look at the device's clipboard on its own, to dim Paste when it holds nothing. On a phone the look says only
 * whether there is text. On the web and in the desktop app it is `navigator.clipboard.read()`, which raises the browser's own permission prompt
 * ("see text and images copied to the clipboard"; WebView2 in the Windows app, Chrome and Edge on the web), every time it looks. There the clipboard
 * is read only when the person presses Paste, and Paste stays on.
 */
export function mayProbeClipboard(os: string): boolean {
  return os !== "web";
}

/** What the screen holds as the device's clipboard after a Paste read `text`. Where it never looks on its own, an empty or denied read must not dim Paste: nothing would light it again. */
export function clipboardAfterPaste(os: string, current: string | undefined, text: string): string | undefined {
  return mayProbeClipboard(os) ? text : current;
}
