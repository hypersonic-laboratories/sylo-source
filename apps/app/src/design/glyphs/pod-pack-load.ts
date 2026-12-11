/** The pod glyph pack (./pod-pack.ts), at once: a phone's bundle carries it and evaluates it when first drawn. The web's file (./pod-pack-load.web.ts) fetches it. */
import { POD_PACK } from "./pod-pack";

export function loadPack(): typeof POD_PACK | Promise<typeof POD_PACK> {
  return POD_PACK;
}
