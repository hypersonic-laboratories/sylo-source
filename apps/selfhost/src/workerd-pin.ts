// workerd's Linux binary for the image, from the npm package the lockfile pins (the one wrangler, the tests and the home run), checked against the
// lockfile's integrity line before anything unpacks it. So an image's workerd and its edge bundle, built from the same lockfile, are a pair.
//
//   node apps/selfhost/src/workerd-pin.ts --arch amd64|arm64 --out <file.tgz>

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

export type Arch = "amd64" | "arm64";

/** Docker's architecture names to the npm package workerd publishes each binary in. */
const PACKAGES: Readonly<Record<Arch, string>> = { amd64: "@cloudflare/workerd-linux-64", arm64: "@cloudflare/workerd-linux-arm64" };

export interface WorkerdPin {
  readonly version: string;
  readonly packageName: string;
  /** `sha512-<base64>`, as the lockfile writes it. */
  readonly integrity: string;
  readonly url: string;
}

/** The workerd binary the lockfile pins for an architecture; refused when it pins none or more than one version, as then nothing says which. */
export function workerdPin(lockfile: string, arch: Arch): WorkerdPin {
  const versions = new Set([...lockfile.matchAll(/^ {2}workerd@(\d+\.\d+\.\d+):$/gm)].map((match) => match[1]));
  if (versions.size !== 1) {
    throw new Error(`the lockfile pins ${versions.size} versions of workerd, where the image takes the one`);
  }
  const [version = ""] = versions;
  const packageName = PACKAGES[arch];
  const entry = new RegExp(
    `^ {2}'${packageName.replace(/[/.@-]/g, "\\$&")}@${version.replace(/\./g, "\\.")}':\\n {4}resolution: \\{integrity: (sha512-[A-Za-z0-9+/]+=*)\\}`,
    "m",
  );
  const integrity = lockfile.match(entry)?.[1];
  if (integrity === undefined) {
    throw new Error(`the lockfile has no integrity line for ${packageName}@${version}`);
  }
  const unscoped = packageName.split("/")[1] ?? "";
  return { version, packageName, integrity, url: `https://registry.npmjs.org/${packageName}/-/${unscoped}-${version}.tgz` };
}

/** Whether bytes are those an integrity line names. */
export function matchesIntegrity(bytes: Uint8Array, integrity: string): boolean {
  const expected = integrity.replace(/^sha512-/, "");
  return integrity.startsWith("sha512-") && createHash("sha512").update(bytes).digest("base64") === expected;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { arch: { type: "string" }, out: { type: "string" }, lockfile: { type: "string", default: "pnpm-lock.yaml" } } });
  if ((values.arch !== "amd64" && values.arch !== "arm64") || values.out === undefined) {
    process.stderr.write("usage: workerd-pin.ts --arch amd64|arm64 --out <file.tgz> [--lockfile pnpm-lock.yaml]\n");
    process.exit(2);
  }
  const pin = workerdPin(readFileSync(values.lockfile, "utf8"), values.arch);
  const answer = await fetch(pin.url);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  if (!answer.ok || !matchesIntegrity(bytes, pin.integrity)) {
    process.stderr.write(`${pin.packageName}@${pin.version} from the registry doesn't match the lockfile's integrity line\n`);
    process.exit(1);
  }
  writeFileSync(values.out, bytes);
  process.stdout.write(`${pin.packageName}@${pin.version}, matching the lockfile\n`);
}
