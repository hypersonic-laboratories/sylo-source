import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MODULE_MISSING, moduleProblem } from "./crypto-module.ts";

const SCRIPT = fileURLToPath(new URL("crypto-module.ts", import.meta.url));
const BUILT = new URL("../../crypto/wasm/dist/wasm/sylo_crypto.wasm", import.meta.url);

describe("the crypto module check before the edge's dev server", () => {
  it("says what's missing and how to build it when the module isn't there", () => {
    expect(moduleProblem(new URL("file:///nowhere/sylo_crypto.wasm"), () => false)).toBe(MODULE_MISSING);
    expect(MODULE_MISSING).toContain("crypto/wasm/dist/wasm/sylo_crypto.wasm");
    expect(MODULE_MISSING).toContain("pnpm gates:rust");
    expect(MODULE_MISSING).toContain("pnpm build:wasm");
  });

  it("looks where the build puts the module, and says nothing when it's there", () => {
    const asked: string[] = [];
    expect(
      moduleProblem(undefined, (path) => {
        asked.push(fileURLToPath(path));
        return true;
      }),
    ).toBeUndefined();
    expect(asked).toEqual([fileURLToPath(BUILT)]);
  });

  it("as a script, fails with the message exactly when the module is missing", () => {
    const run = spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" });
    if (existsSync(BUILT)) {
      expect([run.status, run.stderr]).toEqual([0, ""]);
    } else {
      expect([run.status, run.stderr]).toEqual([1, `${MODULE_MISSING}\n`]);
    }
  });
});
