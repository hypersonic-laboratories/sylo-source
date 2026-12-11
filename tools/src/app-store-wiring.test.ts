// How a store build's switch reaches the photo roll, read from source: the helper (libraryRollAvailable) is tested where it lives, and this pins its
// call site, so a regression there can't ship the photo roll in a store build of Android.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ATTACH = "apps/app/src/features/chat/attachments";
const code = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the photo roll of the attach sheet", () => {
  const pick = code(`${ATTACH}/pick.native.ts`);

  it("is available only through libraryRollAvailable, given the platform, the store marker and the native module", () => {
    expect(pick).toMatch(/available:\s*\(\)\s*=>\s*libraryRollAvailable\(Platform\.OS,\s*STORE_BUILD,\s*!!requireOptionalNativeModule\("ExpoMediaLibrary"\)\)/);
  });

  it("reads the store marker from the release flags, not a constant", () => {
    expect(pick).toMatch(/import \{ STORE_BUILD \} from "@\/release"/);
    expect(pick).toMatch(/import \{[^}]*\blibraryRollAvailable\b[^}]*\} from "\.\/roll"/);
  });
});
