import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { matchesIntegrity, workerdPin } from "./workerd-pin.ts";

const LOCKFILE = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");

function lockfile(versions: readonly string[]): string {
  const packages = versions.flatMap((version) => [
    `  '@cloudflare/workerd-linux-64@${version}':`,
    `    resolution: {integrity: sha512-${Buffer.from(`amd64 ${version}`).toString("base64")}}`,
    "",
    `  '@cloudflare/workerd-linux-arm64@${version}':`,
    `    resolution: {integrity: sha512-${Buffer.from(`arm64 ${version}`).toString("base64")}}`,
    "",
    `  workerd@${version}:`,
    "    resolution: {integrity: sha512-AAAA}",
    "",
  ]);
  return ["packages:", "", ...packages].join("\n");
}

describe("workerd's pin", () => {
  it("takes the one version the lockfile pins, for each architecture, from npm's registry", () => {
    const amd64 = workerdPin(LOCKFILE, "amd64");
    const arm64 = workerdPin(LOCKFILE, "arm64");
    expect(amd64.version).toBe(arm64.version);
    expect(amd64.packageName).toBe("@cloudflare/workerd-linux-64");
    expect(amd64.url).toBe(`https://registry.npmjs.org/@cloudflare/workerd-linux-64/-/workerd-linux-64-${amd64.version}.tgz`);
    expect(arm64.url).toBe(`https://registry.npmjs.org/@cloudflare/workerd-linux-arm64/-/workerd-linux-arm64-${arm64.version}.tgz`);
    expect(amd64.integrity).toMatch(/^sha512-/);
    expect(amd64.integrity).not.toBe(arm64.integrity);
  });

  it("refuses a lockfile with no version or several, and a binary with no integrity line", () => {
    expect(() => workerdPin(lockfile([]), "amd64")).toThrow(/0 versions/);
    expect(() => workerdPin(lockfile(["1.20260101.1", "1.20260202.1"]), "amd64")).toThrow(/2 versions/);
    expect(workerdPin(lockfile(["1.20260101.1"]), "arm64").integrity).toBe(`sha512-${Buffer.from("arm64 1.20260101.1").toString("base64")}`);
    expect(() => workerdPin(lockfile(["1.20260101.1"]).replace("@cloudflare/workerd-linux-64@", "@cloudflare/other@"), "amd64")).toThrow(/no integrity/);
  });

  it("matches bytes against the integrity line, and nothing else", () => {
    const bytes = new TextEncoder().encode("workerd");
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    expect(matchesIntegrity(bytes, integrity)).toBe(true);
    expect(matchesIntegrity(new TextEncoder().encode("workerD"), integrity)).toBe(false);
    expect(matchesIntegrity(bytes, integrity.replace("sha512-", "sha1-"))).toBe(false);
  });
});
