import { describe, expect, it } from "vitest";
import { loadCore, MODULE_MISSING, ModuleMissing } from "./core-module.ts";

function missing(): Promise<never> {
  return Promise.reject(Object.assign(new Error("ENOENT: no such file or directory, open 'sylo_crypto.wasm'"), { code: "ENOENT" }));
}

describe("loading the crypto core's module", () => {
  it("says what's missing and how to build it, when it isn't built", async () => {
    const error: unknown = await loadCore(missing).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ModuleMissing);
    expect((error as ModuleMissing).message).toBe(MODULE_MISSING);
    expect(MODULE_MISSING).toContain("crypto/wasm/dist/wasm/sylo_crypto.wasm");
    expect(MODULE_MISSING).toContain("pnpm gates:rust");
    expect(MODULE_MISSING).toContain("pnpm build:wasm");
  });

  it("passes any other failure on as it came", async () => {
    const broken = Object.assign(new Error("EACCES: permission denied, open 'sylo_crypto.wasm'"), { code: "EACCES" });
    await expect(loadCore(() => Promise.reject(broken))).rejects.toBe(broken);
  });

  it("gives the module when it's there", async () => {
    const module = {};
    await expect(loadCore(() => Promise.resolve(module))).resolves.toBe(module);
  });
});
