import type { HeldStore } from "./window";

/** Held songs in a browser: a Blob in memory behind an address made for it, revoked when the song leaves the window. */
export const heldStore: HeldStore = {
  put: (_track, bytes) => URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "audio/mpeg" })),
  remove: (address) => URL.revokeObjectURL(address),
  removeAll: () => {},
};
