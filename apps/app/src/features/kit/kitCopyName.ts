/** The names of the Kit's PDF copies in the cache: random, so no two shares share a name and none can be guessed, and recognisable by the sweep. */
import { randomBytes } from "../../core/platform/random.ts";
import { KIT_PDF_NAME } from "./kitPdf.ts";

const COPY_NAME = /^Kit-[0-9a-f]{16}\.pdf$/;

/** `Kit-` and 16 random hex digits. */
export function kitCopyName(): string {
  return `Kit-${Array.from(randomBytes(8), (byte) => byte.toString(16).padStart(2, "0")).join("")}.pdf`;
}

/** Whether a cache file is one of this feature's copies, including the fixed name earlier builds used. */
export function isKitCopy(name: string): boolean {
  return COPY_NAME.test(name) || name === KIT_PDF_NAME;
}
