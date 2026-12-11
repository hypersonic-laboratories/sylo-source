// The token prefixes secret-shapes.ts mirrors are the device host's: this fails when the host's list, the browser box's port or ours drifts from the others.
// It lives in the repository's checks because it reads files of other packages, which the packages' own test runs do not all hold.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EXTRA_PREFIXES, MIRRORED_PREFIXES } from "@sylo/loop/secret-shapes";
import { describe, expect, it } from "vitest";

const rust = readFileSync(fileURLToPath(new URL("../../apps/desktop/src-tauri/host-core/src/redact.rs", import.meta.url)), "utf8");
const browser = readFileSync(fileURLToPath(new URL("../../apps/browser/src/broker/mask.ts", import.meta.url)), "utf8");

function quoted(list: string | undefined): string[] {
  return [...(list ?? "").matchAll(/"([^"]+)"/gu)].map((each) => each[1] ?? "");
}

describe("the token prefixes", () => {
  it("are the host's, in its order", () => {
    expect(quoted(rust.match(/const TOKEN_PREFIXES: \[&str; \d+\] = \[([\s\S]*?)\];/u)?.[1])).toEqual([...MIRRORED_PREFIXES]);
  });

  it("are the browser box's port's, in its order", () => {
    expect(quoted(browser.match(/const TOKEN_PREFIXES = \[([\s\S]*?)\];/u)?.[1])).toEqual([...MIRRORED_PREFIXES]);
  });

  it("hold the extras only once", () => {
    for (const prefix of EXTRA_PREFIXES) {
      expect(MIRRORED_PREFIXES).not.toContain(prefix);
    }
  });
});
