// What the signer's installer checks and writes on the host (apps/hub/host/install.sh): the crypto module is the one a build of the pinned commit made, and the addresses the
// service may reach. It imports no more than the table of our own hosts, as the installer runs it by plain `node` as root.

import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { PRODUCTION_HUB_ORIGIN, STAGING_HUB_ORIGIN } from "@sylo/protocol/deployments";

/**
 * Why `wasm` is not the module of `commit`, by the last two lines `tools/ci/module.sh build` prints, under its checks' own output: its hash, and the commit and image it was built from.
 * That build makes the same bytes on any machine, so whoever installs can compare the hash with a build of their own.
 */
export function moduleProblem(input: { readonly commit: string; readonly printed: string; readonly wasm: Uint8Array }): string | undefined {
  const [, sha, commit] = input.printed.match(/(?:^|\n)sha256 ([0-9a-f]{64})\ncommit ([0-9a-f]{40}), image \S+\n?$/u) ?? [];
  if (sha === undefined || commit === undefined) {
    return "the build's record does not end in the two lines tools/ci/module.sh prints (sha256 <hash>, then commit <sha>, image <reference>)";
  }
  if (commit !== input.commit) {
    return `the module was built from ${commit}, not from the commit to install`;
  }
  return createHash("sha256").update(input.wasm).digest("hex") === sha ? undefined : "the file is not the module that build made: its sha256 is another";
}

export interface Range {
  readonly address: string;
  readonly prefix: number;
}

/** The widest range taken from a published list: anything wider is a list gone wrong, and would allow most of the internet. */
const WIDEST = { 4: 8, 6: 16 } as const;

function rangesOf(value: unknown, whose: string): Range[] {
  const ranges = (Array.isArray(value) ? value : []).map((each: unknown): Range | undefined => {
    const [, address = "", digits = ""] = typeof each === "string" ? (each.match(/^([0-9a-f.:]+)\/(\d{1,3})$/iu) ?? []) : [];
    const family = isIP(address);
    const prefix = Number(digits);
    return (family === 4 || family === 6) && prefix >= WIDEST[family] && prefix <= (family === 4 ? 32 : 128) ? { address, prefix } : undefined;
  });
  if (ranges.length === 0 || ranges.includes(undefined)) {
    throw new Error(`${whose} addresses are not a list of ranges: nothing was written`);
  }
  return ranges as Range[];
}

const field = (value: unknown, name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);

/**
 * The unit's drop-in that closes every address but the ones the signer uses: GitHub's for git and its API (`https://api.github.com/meta`), Cloudflare's, which serve R2 and the
 * live head (`https://api.cloudflare.com/client/v4/ips`), this host, and the resolvers its `resolv.conf` names.
 */
export function networkDropIn(input: { readonly github: unknown; readonly cloudflare: unknown; readonly resolv: string }): { text: string; ranges: Range[] } {
  const result = field(input.cloudflare, "result");
  const published = [
    ...rangesOf(field(input.github, "git"), "GitHub's git"),
    ...rangesOf(field(input.github, "api"), "GitHub's API"),
    ...rangesOf(field(result, "ipv4_cidrs"), "Cloudflare's IPv4"),
    ...rangesOf(field(result, "ipv6_cidrs"), "Cloudflare's IPv6"),
  ];
  const resolvers = input.resolv.split("\n").flatMap((line) => {
    const [word, server = ""] = line.trim().split(/\s+/u);
    const [address = ""] = server.split("%"); // a link-local server's interface, which the unit's list has no place for
    return word === "nameserver" && isIP(address) !== 0 && !address.startsWith("127.") && address !== "::1" ? [address] : [];
  });
  const allowed = new Set([...published.map(({ address, prefix }) => `${address}/${prefix}`), ...resolvers]);
  return {
    text: ["[Service]", "IPAddressDeny=any", "IPAddressAllow=localhost", ...[...allowed].map((each) => `IPAddressAllow=${each}`), ""].join("\n"),
    ranges: published,
  };
}

/** Which of `addresses` no range holds. */
export function outside(ranges: readonly Range[], addresses: readonly string[]): string[] {
  const list = new BlockList();
  for (const { address, prefix } of ranges) {
    list.addSubnet(address, prefix, isIP(address) === 6 ? "ipv6" : "ipv4");
  }
  return addresses.filter((address) => !list.check(address, isIP(address) === 6 ? "ipv6" : "ipv4"));
}

/** The hosts the signer calls, by its settings (`/etc/hub-signer/config.json`): GitHub, the Hub's own two, whose live heads it reads, and each account's bucket. */
export function hostsOf(settings: unknown): string[] {
  const accounts = ["staging", "production"].map((env) => field(field(field(settings, "environments"), env), "accountId"));
  if (!accounts.every((each): each is string => typeof each === "string" && /^[0-9a-f]{32}$/u.test(each))) {
    throw new Error("config.json does not name a Cloudflare account id (32 hex digits) for each environment");
  }
  return [
    ...new Set([
      "github.com",
      "api.github.com",
      ...[STAGING_HUB_ORIGIN, PRODUCTION_HUB_ORIGIN].map((each) => new URL(each).host),
      ...accounts.map((each) => `${each}.r2.cloudflarestorage.com`),
    ]),
  ];
}

/** The drop-in for the lists in these files, once every host it is for resolves inside them: one that doesn't would stop the signer. */
async function network(files: { readonly github: string; readonly cloudflare: string; readonly resolv: string; readonly config: string }): Promise<string> {
  const json = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));
  const { text, ranges } = networkDropIn({ github: json(files.github), cloudflare: json(files.cloudflare), resolv: readFileSync(files.resolv, "utf8") });
  for (const host of hostsOf(json(files.config))) {
    const addresses = (await lookup(host, { all: true }).catch(() => [])).map(({ address }) => address);
    if (addresses.length === 0) {
      process.stderr.write(`${host} does not resolve here: its addresses were not checked\n`);
    }
    const missing = outside(ranges, addresses);
    if (missing.length > 0) {
      throw new Error(`${host} is at ${missing.join(", ")}, which the published lists do not hold: nothing was written`);
    }
  }
  return text;
}

async function main([command, ...args]: readonly string[]): Promise<void> {
  const [first = "", second = "", third = "", fourth = ""] = args;
  if (command === "module" && args.length === 3) {
    const problem = moduleProblem({ commit: first, printed: readFileSync(second, "utf8"), wasm: readFileSync(third) });
    if (problem !== undefined) {
      throw new Error(problem);
    }
  } else if (command === "network" && args.length === 4) {
    process.stdout.write(await network({ github: first, cloudflare: second, resolv: third, config: fourth }));
  } else {
    throw new Error("usage: module <commit> <build's record> <wasm> | network <github's meta> <cloudflare's ips> <resolv.conf> <config.json>");
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "failed"}\n`);
    process.exitCode = 1;
  });
}
