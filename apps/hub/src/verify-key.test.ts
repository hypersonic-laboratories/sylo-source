import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { hex, publicKeyOfText, testKey } from "./keys.ts";
import { verdict } from "./verify-key.ts";

// A key file made the way `keygen` writes one, for a label's key (never one anyone holds).
const seedOf = (label: string) => createHash("sha256").update(`hub test key ${label}`).digest("hex");
const fileOf = (label: string, env = "production", generation = 1) => `${JSON.stringify({ env, generation, seed: seedOf(label) })}\n`;
const pinned = (label: string, generation = 1): [{ generation: number; publicKey: string }] => [
  { generation, publicKey: hex(testKey(label, "production", generation).publicKey) },
];

describe("whether a backed-up key is the pinned one", () => {
  test("derives the same public half testKey does, in memory", () => {
    expect(hex(publicKeyOfText(fileOf("backup"), "production")?.publicKey as Uint8Array)).toBe(hex(testKey("backup", "production", 1).publicKey));
  });

  test("matches the pinned key, naming it by the first 8 hex digits of its public half and nothing of the key file", () => {
    const keys = pinned("backup");
    const out = verdict(fileOf("backup"), "production", 1, keys);
    expect(out).toEqual({ line: `matches production key 1 (${keys[0].publicKey.slice(0, 8)}...)`, status: 0 });
    expect(out.line).not.toContain(seedOf("backup"));
  });

  test("does not match another key, another generation or another environment's key", () => {
    expect(verdict(fileOf("someone else"), "production", 1, pinned("backup"))).toEqual({ line: "does not match", status: 1 });
    expect(verdict(fileOf("backup", "production", 2), "production", 1, pinned("backup"))).toEqual({ line: "does not match", status: 1 });
    expect(verdict(fileOf("backup", "staging"), "production", 1, pinned("backup")).status).toBe(2);
  });

  test("says what is wrong with an input that holds no key, never quoting it", () => {
    const secretish = `{"env":"production","generation":1,"seed":"${"ab".repeat(31)}"}`;
    for (const input of ["", "   \n", "not json", secretish, `{"env":"production","generation":1,"seed":"zz"}`]) {
      const out = verdict(input, "production", 1, pinned("backup"));
      expect(out.status).toBe(2);
      expect(out.line).not.toContain("ab".repeat(8));
    }
    expect(verdict(fileOf("backup"), "production", 3, pinned("backup")).status).toBe(2);
  });
});

describe("the script", () => {
  const script = fileURLToPath(new URL("./verify-key.ts", import.meta.url));
  const keys = JSON.parse(readFileSync(fileURLToPath(new URL("../keys/production.json", import.meta.url)), "utf8")) as { keys: { publicKey: string }[] };
  const run = (input: string) => spawnSync("node", [script, "--env", "production", "--generation", "1"], { input, encoding: "utf8" });

  test("prints one line and writes nothing else, for a key that is not production's", () => {
    const ran = run(fileOf("backup"));
    expect(ran.status).toBe(1);
    expect(ran.stdout).toBe("does not match\n");
    expect(ran.stderr).toBe("");
    expect(ran.stdout + ran.stderr).not.toContain(seedOf("backup"));
  });

  test("prints nothing about an empty input but that nothing came", () => {
    const ran = run("");
    expect(ran.status).toBe(2);
    expect(ran.stdout).toMatch(/^nothing received/);
    expect(keys.keys[0]?.publicKey).toMatch(/^[0-9a-f]{64}$/);
  });
});
