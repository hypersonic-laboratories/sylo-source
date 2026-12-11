import { sha256 } from "../../core/platform/sha256";

/** The SHA-256 of `bytes` as 64 lowercase hex digits: the name a Hub file goes by (hub spec, rule 3). */
export function sha256Hex(bytes: Uint8Array): string {
  return Array.from(sha256(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
