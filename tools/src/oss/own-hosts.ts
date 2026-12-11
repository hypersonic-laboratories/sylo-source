import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Our own deployments' hosts, read from the deployment tables the copy carries. They are public already (the apps and the signed key page ship
// them), so the scrubber takes each one by value wherever it stands, and any other host under our zones stays a finding.

// The tables whose hosts are no finding, each allowed on its own: removing a line here makes that table's hosts findings again.
export const OWN_HOST_TABLES: readonly string[] = ["packages/protocol/src/deployments.ts", "packages/protocol/src/deployments-dev.ts"];

// A table's one kind of line, as tools/src/deployments.test.ts holds it: an exported constant of one literal string.
export const TABLE_CONSTANT = /^export const ([A-Z][A-Z0-9_]*) = "([^"\\]+)";$/;

const HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** A table value's host: the value with its scheme and path stripped, in lower case. */
export function hostOf(value: string): string {
  return value
    .replace(/^[a-z]+:\/\//, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
}

// A line that isn't a literal constant, or a value that isn't an address, is refused rather than skipped: the table changed shape, and a
// reader that guessed could allow what the table's test never saw.
export function tableHosts(path: string, text: string): string[] {
  const lines = text
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("// "));
  return lines.map((line) => {
    const [, , value] = line.match(TABLE_CONSTANT) ?? [];
    const host = value === undefined ? undefined : hostOf(value);
    if (host === undefined || !HOST.test(host)) {
      throw new Error(`${path}: expected only comments and lines like export const NAME = "https://host.example/path";, not ${JSON.stringify(line)}`);
    }
    return host;
  });
}

// Where a table isn't there, as in a test's made-up repository, it allows nothing.
export function readOwnHosts(repoRoot: string, tables: readonly string[] = OWN_HOST_TABLES): ReadonlySet<string> {
  const hosts = new Set<string>();
  for (const path of tables) {
    const file = join(repoRoot, path);
    for (const host of existsSync(file) ? tableHosts(path, readFileSync(file, "utf8")) : []) {
      hosts.add(host);
    }
  }
  return hosts;
}
