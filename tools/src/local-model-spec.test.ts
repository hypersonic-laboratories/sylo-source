import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Rule 74 of the home spec (docs/specs/home/v1.md) says which addresses the desktop agent dials for a person's own model, and a pod built to the spec has to
// refuse the same ones. The refusals that fall inside an allowed range (a cloud's metadata address in Tailscale's 100.64/10 or in fc00::/7) are one named list,
// `METADATA` in the desktop app's `local_model/target.rs`, and the spec repeats it as "the metadata list". This holds the two equal, so neither can change
// alone. The file is read unconditionally: if `target.rs` moves or is renamed, this fails rather than quietly checking nothing.
const SPEC = readFileSync(fileURLToPath(new URL("../../docs/specs/home/v1.md", import.meta.url)), "utf8");
const FORWARD_PATH = new URL("../../apps/desktop/src-tauri/src/local_model/forward.rs", import.meta.url);
const TARGET_PATH = new URL("../../apps/desktop/src-tauri/src/local_model/target.rs", import.meta.url);

/** A source file of the desktop agent that rule 74 describes; a missing one fails with where it was expected. */
function source(path: URL): string {
  if (!existsSync(path)) {
    throw new Error(
      `${fileURLToPath(path)} is gone: rule 74 of the home spec is held against it (tools/src/local-model-spec.test.ts), so point the test at where it moved`,
    );
  }
  return readFileSync(fileURLToPath(path), "utf8");
}
const target = source(TARGET_PATH);
const forward = source(FORWARD_PATH);

/** An IPv6 address written out in full, so `fd00:ec2::254` and `fd00:0ec2:0:0:0:0:0:0254` are one. */
function v6(text: string): string {
  const [head = "", tail] = text.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === undefined || tail === "" ? [] : tail.split(":");
  const fill = tail === undefined ? [] : Array<string>(8 - front.length - back.length).fill("0");
  return [...front, ...fill, ...back].map((group) => Number.parseInt(group, 16).toString(16)).join(":");
}

/** The metadata list as the spec's rule 74 gives it: every backticked address between the list's name and the sentence's end. */
function specList(): string[] {
  const start = SPEC.indexOf("a test holds it equal to this one):");
  expect(start, "rule 74 names the metadata list and says a test holds it equal").toBeGreaterThan(-1);
  const end = SPEC.indexOf("`.", start);
  expect(end, "the list ends with an address and a full stop").toBeGreaterThan(start);
  const found = [...SPEC.slice(start, end + 1).matchAll(/`([0-9a-f.:]+)`/gu)].map((match) => match[1] ?? "");
  return found.map((address) => (address.includes(":") ? v6(address) : address)).sort();
}

/** `METADATA` in target.rs, as the code has it. */
function codeList(text: string): string[] {
  const [body] = [...text.matchAll(/const METADATA: \[IpAddr; (\d+)\] = \[(.*?)\n\];/gsu)];
  if (body === undefined) {
    throw new Error("target.rs holds `const METADATA: [IpAddr; N] = [...]`");
  }
  const entries = [...(body[2] ?? "").matchAll(/IpAddr::V(4|6)\(\w+::new\(([^)]*)\)\)/gu)].map((match) => {
    const parts = (match[2] ?? "").split(",").map((part) => part.trim());
    // an IPv4 one is four decimal octets, an IPv6 one eight groups as 0x numbers
    return match[1] === "4" ? parts.join(".") : parts.map((part) => Number(part).toString(16)).join(":");
  });
  expect(entries.length, "every entry of the list was read").toBe(Number(body[1]));
  return entries.sort();
}

/** The private-network ranges as the spec's rule 74 gives them: the backticked CIDRs between "an address of a private network" and "on any port". */
function specRanges(): string[] {
  const start = SPEC.indexOf("or an address of a private network typed as an IP literal (");
  expect(start, "rule 74 names the private ranges after 'an address of a private network typed as an IP literal'").toBeGreaterThan(-1);
  const end = SPEC.indexOf("on any port from 1", start);
  expect(end, "the ranges end with 'on any port from 1'").toBeGreaterThan(start);
  return [...SPEC.slice(start, end).matchAll(/`([0-9a-f.:]+\/\d+)`/gu)].map((match) => match[1] ?? "").sort();
}

/** The ranges `classify_v4` and `classify` in target.rs take as private, written as the CIDRs they are. */
function codeRanges(text: string): string[] {
  const v4 = text.match(/fn classify_v4\(.*?\n\}\n/su)?.[0];
  if (v4 === undefined) {
    throw new Error("target.rs holds `fn classify_v4`");
  }
  const found: string[] = [];
  if (/a == 10\b/u.test(v4)) {
    found.push("10.0.0.0/8");
  }
  const twelve = v4.match(/a == 172 && \((\d+)\.\.=(\d+)\)\.contains\(&b\)/u);
  if (twelve?.[1] === "16" && twelve[2] === "31") {
    found.push("172.16.0.0/12");
  }
  if (/a == 192 && b == 168/u.test(v4)) {
    found.push("192.168.0.0/16");
  }
  const shared = v4.match(/a == 100 && \((\d+)\.\.=(\d+)\)\.contains\(&b\)/u);
  if (shared?.[1] === "64" && shared[2] === "127") {
    found.push("100.64.0.0/10");
  }
  if (/segments\(\)\[0\] & 0xfe00 == 0xfc00/u.test(text)) {
    found.push("fc00::/7");
  }
  return found.sort();
}

describe("the home spec's rule 74 against the desktop agent's target rule", () => {
  it("names the same metadata addresses as `METADATA`", () => {
    expect(specList()).toEqual(codeList(target));
  });

  it("names the same five private ranges as the code takes", () => {
    expect(specRanges()).toEqual(["10.0.0.0/8", "100.64.0.0/10", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"].sort());
    expect(codeRanges(target)).toEqual(specRanges());
  });

  it("names every status the keeper answers with itself", () => {
    const codes = [...forward.matchAll(/refused\((\d+), "([a-z_]+)"\)/gu)].map((match) => `\`${match[1]}\` \`{"error": "${match[2]}"}\``);
    expect(codes.length, "forward.rs answers with some codes").toBeGreaterThan(0);
    const flat = SPEC.replace(/\s+/gu, " ");
    for (const code of new Set(codes)) {
      expect(flat, `rule 74 names ${code}, which forward.rs answers`).toContain(code.replace(/\s+/gu, " "));
    }
  });

  it("names the loopback's lowest port", () => {
    const [found] = [...target.matchAll(/pub const LOWEST_LOOPBACK_PORT: u16 = (\d+);/gu)];
    const port = found?.[1];
    expect(port, "target.rs names the lowest loopback port").toBeDefined();
    expect(SPEC).toContain(`on a port from ${port} to 65535`);
  });
});

describe("the metadata list in rule 74", () => {
  it("names the addresses inside the allowed ranges, which no range alone refuses", () => {
    const list = specList();
    expect(list).toContain("100.100.100.200");
    expect(list).toContain(v6("fd00:ec2::254"));
  });
});
