/**
 * A browser's "Download" for one locked file: the person's own act of saving a file they opened. The bytes are opened on this device (`world.openFile`), handed to the browser as
 * a Blob and zeroed at once (a Blob copies); the object URL is revoked after the click and at every relock. A phone or the desktop app never writes a locked file anywhere.
 */
import { Platform } from "react-native";

import { onLockDrop } from "./locked-store";
import type { LockedWorld } from "./locked-world";

const REVOKE_AFTER_MS = 10_000;

export const canDownload = (): boolean => Platform.OS === "web" && typeof document !== "undefined" && typeof URL !== "undefined" && typeof Blob !== "undefined";

/** Whether the file was handed to the browser. */
export async function downloadLocked(world: LockedWorld, id: string): Promise<boolean> {
  if (!canDownload()) return false;
  const opened = await world.openFile?.(id);
  if (opened === undefined) return false;
  let url: string;
  try {
    url = URL.createObjectURL(new Blob([opened.bytes as BlobPart], { type: opened.media }));
  } finally {
    opened.bytes.fill(0);
  }
  const revoke = () => {
    clearTimeout(timer);
    off();
    URL.revokeObjectURL(url);
  };
  const timer = setTimeout(revoke, REVOKE_AFTER_MS);
  const off = onLockDrop(revoke);
  const link = document.createElement("a");
  link.href = url;
  link.download = opened.name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  return true;
}
