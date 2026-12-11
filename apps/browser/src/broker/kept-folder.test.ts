// Where a computer keeps Sylo's own state (the browser-box spec, rules 192 and 194): one place says it (`SYLO_CONFIG_FOLDER`), the broker and the
// box's two programs find their folders from it, and the device host on a Mac fences the same folder off from the programs it runs (host-core's
// `own_config`, which holds its own `BASE_PATH` equal to this one with a test of its own).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KEPT_KEYS_FOLDER, MCP_REGISTRY_FILE, SYLO_CONFIG_FOLDER } from "@sylo/protocol/box/sylo-config";
import { describe, expect, it } from "vitest";

const IMAGE = new URL("../../image/", import.meta.url);

/** The path an image program of the box falls back to for `variable` when the person's own is not set: its `join(home, "a", "b")`, as one path. */
function fallback(program: string, variable: string): string {
  const source = readFileSync(new URL(program, IMAGE), "utf8");
  const line = source.split("\n").find((each) => each.includes(`process.env.${variable} ?? join(`));
  if (line === undefined) {
    throw new Error(`${program} has no fallback for ${variable}`);
  }
  const names = [...line.matchAll(/\?\? join\((?:homedir\(\)|home), ([^)]*)\)/g)][0]?.[1];
  if (names === undefined) {
    throw new Error(`${program}: no join in ${line}`);
  }
  return join(...[...names.matchAll(/"([^"]+)"/g)].map((each) => each[1] ?? ""));
}

describe("the folder of Sylo's own state in a computer's home", () => {
  it("is named once, and the keys' folder and the registry are in it", () => {
    expect(SYLO_CONFIG_FOLDER).toBe(".config/sylo");
    expect(KEPT_KEYS_FOLDER).toBe(`${SYLO_CONFIG_FOLDER}/secrets`);
    expect(MCP_REGISTRY_FILE).toBe(`${SYLO_CONFIG_FOLDER}/mcp.json`);
  });

  it("is where the box's own programs look for the kept keys and the registry", () => {
    expect(fallback("sylo-secret.mjs", "SYLO_SECRETS_FOLDER")).toBe(KEPT_KEYS_FOLDER);
    expect(fallback("sylo-mcp.mjs", "SYLO_SECRETS_FOLDER")).toBe(KEPT_KEYS_FOLDER);
    expect(fallback("sylo-mcp.mjs", "SYLO_MCP_REGISTRY")).toBe(MCP_REGISTRY_FILE);
  });
});
