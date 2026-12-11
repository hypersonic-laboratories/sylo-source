/** The web's pod glyph pack (./pod-pack.ts, 252 KB of drawings): a chunk of its own, fetched when the pod apps are first listed, not in the chunk every page loads. */
import type { POD_PACK } from "./pod-pack";

export function loadPack(): typeof POD_PACK | Promise<typeof POD_PACK> {
  return import("./pod-pack").then((chunk) => chunk.POD_PACK);
}
