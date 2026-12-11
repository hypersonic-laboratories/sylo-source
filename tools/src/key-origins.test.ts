import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_KEY_PAGE, PRODUCTION_PASSKEY_DOMAIN, STAGING_KEY_PAGE, STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";
import { afterAll, describe, expect, it } from "vitest";
import { bashFor } from "./run-bash.ts";

const BASH = bashFor(process.platform, () => execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim()) ?? "bash";
const SCRIPT = fileURLToPath(new URL("../ci/key-origins.sh", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "key-origins-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const STAGING = `${STAGING_KEY_PAGE}${STAGING_PASSKEY_DOMAIN}`;
const PRODUCTION = `${PRODUCTION_KEY_PAGE}${PRODUCTION_PASSKEY_DOMAIN}`;
const JACK = "https://keys.jack.sylo.imkeys.jack.sylo.im";
let n = 0;
const file = (text: string): string => {
  const path = join(dir, `artifact-${++n}.a`);
  writeFileSync(path, `\0\0${text}\0`);
  return path;
};
const run = (args: readonly string[], env: Record<string, string> = {}) =>
  spawnSync(BASH, [SCRIPT, ...args], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" }).status;

describe("key-origins.sh --store", () => {
  it("passes an artifact that holds staging's and production's origins", () => {
    expect(run(["--store", file(`${STAGING} ${PRODUCTION}`)])).toBe(0);
    expect(run(["--store", file(`${STAGING} ${PRODUCTION}`), file(`${PRODUCTION}${STAGING}`)])).toBe(0);
  });

  it("fails closed on no file, a missing file, an empty file, a directory and no mode", () => {
    expect(run(["--store"])).toBe(1);
    expect(run(["--store", join(dir, "nothing.a")])).toBe(1);
    expect(run(["--store", file(`${STAGING} ${PRODUCTION}`), join(dir, "nothing.a")])).toBe(1);
    const empty = join(dir, "empty.a");
    writeFileSync(empty, "");
    expect(run(["--store", empty])).toBe(1);
    expect(run(["--store", dir])).toBe(1);
    expect(run([])).toBe(1);
    expect(run([file(`${STAGING} ${PRODUCTION}`)])).toBe(1);
  });

  it("fails on production missing, staging missing, a dev origin added or swapped in, and one bad file among good", () => {
    expect(run(["--store", file(STAGING)])).toBe(1);
    expect(run(["--store", file(PRODUCTION)])).toBe(1);
    expect(run(["--store", file(`${STAGING} ${PRODUCTION} ${JACK}`)])).toBe(1);
    expect(run(["--store", file(`${JACK} ${PRODUCTION}`)])).toBe(1);
    expect(run(["--store", file(`${STAGING} ${PRODUCTION}`), file(`${JACK} ${PRODUCTION}`)])).toBe(1);
    expect(run(["--store", file("nothing")])).toBe(1);
  });

  it("ignores SYLO_DEV_KEY_ORIGIN: a dev artifact still fails", () => {
    expect(run(["--store", file(`${JACK} ${PRODUCTION}`)], { SYLO_DEV_KEY_ORIGIN: "https://keys.jack.sylo.im" })).toBe(1);
  });
});

describe("key-origins.sh --dev", () => {
  it("passes the owner's origin with production's, and no other", () => {
    expect(run(["--dev", "https://keys.jack.sylo.im", file(`${JACK} ${PRODUCTION}`)])).toBe(0);
    expect(run(["--dev", "https://keys.jack.sylo.im", file(`${JACK} ${PRODUCTION} ${STAGING}`)])).toBe(1);
    expect(run(["--dev", "https://keys.jack.sylo.im", file(`${STAGING} ${PRODUCTION}`)])).toBe(1);
    expect(run(["--dev", "https://keys.jack.sylo.im", file(`${JACK}`)])).toBe(1);
    expect(run(["--dev", "https://keys.jack.sylo.im"])).toBe(1);
    expect(run(["--dev", "https://keys.jack.sylo.im", join(dir, "nothing.a")])).toBe(1);
  });

  it("refuses staging's, production's and odd origins as the owner's", () => {
    for (const origin of [STAGING_KEY_PAGE, PRODUCTION_KEY_PAGE, "https://evil.example.com", "https://keys.jack.sylo.im/", "http://keys.jack.sylo.im", ""]) {
      expect(run(["--dev", origin, file(`${STAGING} ${PRODUCTION}`)]), origin).toBe(1);
      expect(run(["--dev", origin, file(`${JACK} ${PRODUCTION}`)]), origin).toBe(1);
    }
    expect(run(["--dev"])).toBe(1);
  });
});
