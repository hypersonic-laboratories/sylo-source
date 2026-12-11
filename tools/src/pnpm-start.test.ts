import { describe, expect, it } from "vitest";
import { pnpmStart } from "./pnpm-start.ts";

describe("starting pnpm", () => {
  const node = "/usr/bin/node";
  const windows = { platform: "win32", node, isFile: () => true } as const;
  const linux = { platform: "linux", node, isFile: () => true } as const;

  it("runs pnpm's entry script under this Node", () => {
    for (const script of ["/lib/pnpm/bin/pnpm.js", "C:\\lib\\pnpm\\bin\\pnpm.cjs", "/lib/pnpm/dist/pnpm.mjs"]) {
      expect(pnpmStart(script, windows), script).toEqual({ file: node, prefixArgs: [script] });
      expect(pnpmStart(script, linux), script).toEqual({ file: node, prefixArgs: [script] });
    }
  });

  it("starts pnpm's own executable directly", () => {
    const exe = "C:\\store\\v11\\links\\@pnpm\\exe\\node_modules\\@pnpm\\exe\\pnpm.exe";
    expect(pnpmStart(exe, windows)).toEqual({ file: exe, prefixArgs: [] });
    expect(pnpmStart(exe.toUpperCase(), windows)).toEqual({ file: exe.toUpperCase(), prefixArgs: [] });
    const binary = "/store/v11/links/@pnpm/exe/node_modules/@pnpm/exe/pnpm";
    expect(pnpmStart(binary, linux)).toEqual({ file: binary, prefixArgs: [] });
    expect(pnpmStart(binary, { ...linux, platform: "darwin" })).toEqual({ file: binary, prefixArgs: [] });
  });

  it("refuses what only a shell starts, what is missing, and nothing", () => {
    for (const shim of ["C:\\bin\\pnpm.cmd", "C:\\bin\\pnpm.CMD", "C:\\bin\\pnpm.bat", "C:\\bin\\pnpm.ps1", "C:\\bin\\pnpm"]) {
      expect(pnpmStart(shim, windows), shim).toBeUndefined();
    }
    expect(pnpmStart("/bin/pnpm.cmd", linux)).toBeUndefined();
    expect(pnpmStart("/bin/pnpm.exe", linux)).toBeUndefined();
    expect(pnpmStart("C:\\gone\\pnpm.exe", { ...windows, isFile: () => false })).toBeUndefined();
    expect(pnpmStart("/gone/pnpm", { ...linux, isFile: () => false })).toBeUndefined();
    expect(pnpmStart(undefined, windows)).toBeUndefined();
    expect(pnpmStart("", linux)).toBeUndefined();
  });
});
