/** ⌘⇧A or Ctrl+Shift+A, never with Alt (AltGr is Ctrl+Alt on Windows, and types with Shift too). */
export function isActivityChord(e: { key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && (e.key.toLowerCase() === "a" || e.code === "KeyA");
}
