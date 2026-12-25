import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { HUB_BASE } from "../pull.ts";
import { hostsOf, moduleProblem, networkDropIn, outside } from "./pins.ts";

describe("the crypto module an install takes", () => {
  const commit = "a".repeat(40);
  const wasm = Buffer.from("module");
  const sha = createHash("sha256").update(wasm).digest("hex");
  const printed = `sha256 ${sha}\ncommit ${commit}, image ghcr.example.com/toolchain@sha256:${"b".repeat(64)}\n`;

  test("is the file the build of the pinned commit printed the hash of", () => {
    expect(moduleProblem({ commit, printed, wasm })).toBeUndefined();
  });

  test("is known by the last two lines: the build's own checks print above them", () => {
    expect(moduleProblem({ commit, printed: `advisories ok, bans ok\nsha256 ${"0".repeat(64)}\nVetting Succeeded\n${printed}`, wasm })).toBeUndefined();
    expect(moduleProblem({ commit, printed: `${printed}advisories ok\n`, wasm })).toMatch(/module\.sh/u);
  });

  test("is refused when it is another file, of another commit, or the build's lines are not all there", () => {
    expect(moduleProblem({ commit, printed, wasm: Buffer.from("other") })).toMatch(/not the module that build made/u);
    expect(moduleProblem({ commit: "c".repeat(40), printed, wasm })).toMatch(/built from a{40}/u);
    for (const lines of ["", `sha256 ${sha}\n`, `commit ${commit}, image x\n`, `sha256 ${sha.slice(1)}\ncommit ${commit}, image x\n`]) {
      expect(moduleProblem({ commit, printed: lines, wasm }), lines).toMatch(/module\.sh/u);
    }
  });
});

describe("the addresses the signer may reach", () => {
  const github = { git: ["192.0.2.0/24", "2001:db8:1::/48"], api: ["192.0.2.0/24", "198.51.100.7/32"], hooks: ["203.0.113.0/24"] };
  const cloudflare = { result: { ipv4_cidrs: ["198.18.0.0/15"], ipv6_cidrs: ["2001:db8:2::/48"] } };

  test("are GitHub's for git and its API, Cloudflare's, this host and its resolvers, and nothing else", () => {
    const resolv = "# a comment\nnameserver 127.0.0.53\nnameserver 203.0.113.53\nnameserver fe80::53%eth0\nsearch example.com\n";
    const allowed = [
      "localhost",
      ...github.git,
      "198.51.100.7/32",
      ...cloudflare.result.ipv4_cidrs,
      ...cloudflare.result.ipv6_cidrs,
      "203.0.113.53",
      "fe80::53",
    ];
    const lines = ["[Service]", "IPAddressDeny=any", ...allowed.map((each) => `IPAddressAllow=${each}`), ""];
    expect(networkDropIn({ github, cloudflare, resolv }).text).toBe(lines.join("\n"));
  });

  test("are never made from a list that is missing, empty, not addresses, or wide enough to allow everything", () => {
    const made = (git: unknown) => () => networkDropIn({ github: { ...github, git }, cloudflare, resolv: "" });
    for (const git of [undefined, [], "192.0.2.0/24", [7], ["192.0.2.0"], ["192.0.2.0/33"], ["0.0.0.0/0"], ["::/0"], ["192.0.2.0/24\nany"]]) {
      expect(made(git), JSON.stringify(git)).toThrow(/GitHub's git/u);
    }
    expect(() => networkDropIn({ github, cloudflare: { result: {} }, resolv: "" })).toThrow(/Cloudflare's/u);
  });

  test("say which address a host the signer needs has outside them", () => {
    const { ranges } = networkDropIn({ github, cloudflare, resolv: "" });
    expect(outside(ranges, ["192.0.2.9", "198.19.1.1", "2001:db8:2::5"])).toEqual([]);
    expect(outside(ranges, ["192.0.2.9", "203.0.113.1", "2001:db8:3::1"])).toEqual(["203.0.113.1", "2001:db8:3::1"]);
  });
});

describe("the hosts whose addresses are checked against the list", () => {
  const environments = { staging: { accountId: "a".repeat(32) }, production: { accountId: "b".repeat(32) } };

  test("are the ones the signer calls: GitHub, the Hub it reads heads from, and each account's bucket", () => {
    expect(hostsOf({ environments })).toEqual([
      "github.com",
      "api.github.com",
      ...Object.values(HUB_BASE).map((base) => new URL(base).host),
      `${"a".repeat(32)}.r2.cloudflarestorage.com`,
      `${"b".repeat(32)}.r2.cloudflarestorage.com`,
    ]);
  });

  test("are not named by settings that still hold the template", () => {
    expect(() => hostsOf({ environments: { ...environments, staging: { accountId: "<the Cloudflare account id>" } } })).toThrow(/config\.json/u);
  });
});

describe("the installer", () => {
  const dir = mkdtempSync(join(tmpdir(), "hub-pins-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, data: string): string => {
    writeFileSync(join(dir, name), data);
    return join(dir, name);
  };
  const run = (...args: string[]) => spawnSync(process.execPath, [fileURLToPath(new URL("pins.ts", import.meta.url)), ...args], { encoding: "utf8" });

  test("stops at a module that is not the pinned commit's, and passes the one that is", () => {
    const commit = "a".repeat(40);
    const wasm = file("module.wasm", "module");
    const record = file("built.txt", `sha256 ${createHash("sha256").update("module").digest("hex")}\ncommit ${commit}, image example\n`);
    expect(run("module", commit, record, wasm).status).toBe(0);
    const other = run("module", commit, record, file("other.wasm", "other"));
    expect(other.status).toBe(1);
    expect(other.stderr).toContain("not the module that build made");
  });

  test("gets no drop-in, whole or in part, from a list that is wrong", () => {
    const wrong = run("network", file("github.json", '{"git":[]}'), file("cloudflare.json", "{}"), file("resolv.conf", ""), file("config.json", "{}"));
    expect(wrong.status).toBe(1);
    expect(wrong.stdout).toBe("");
  });
});
