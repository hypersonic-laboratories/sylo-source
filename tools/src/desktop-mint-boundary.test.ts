import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// biome-ignore lint/security/noSecrets: Rust source text that marks where a file's tests begin, not a secret.
const TESTS_START = "\n#[cfg(test)]\nmod tests";
const HANDS = fileURLToPath(new URL("../../apps/desktop/src-tauri/src/hands/", import.meta.url));
const TAURI = fileURLToPath(new URL("../../apps/desktop/src-tauri/", import.meta.url));

function rustFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      return rustFiles(`${path}/`);
    }
    return path.endsWith(".rs") ? [path] : [];
  });
}

// Code before a file's test module: what ships.
function shipped(path: string): string {
  const source = readFileSync(path, "utf8");
  const at = source.indexOf(TESTS_START);
  return at === -1 ? source : source.slice(0, at);
}

describe("the host core's own renewal of edge tokens has one boundary", () => {
  it("asks the backend, with the session's secret, only in hands/mint.rs", () => {
    const named = rustFiles(HANDS)
      .filter((path) => /\/auth\/token|\.send\(&asked|network\.send\(/.test(shipped(path)))
      .map((path) => path.slice(HANDS.length));
    expect(named).toEqual(["mint.rs"]);
  });

  it("makes the session a value with no Debug, Display, Clone, Serialize or accessor, and builds its URL from the compiled origin alone", () => {
    const mint = shipped(`${HANDS}mint.rs`);
    const declared = mint.slice(mint.indexOf("pub struct Session"), mint.indexOf("impl Session"));
    expect(declared).not.toMatch(/derive|impl\s+(std::fmt::)?(Debug|Display|Clone|Serialize)/);
    expect(mint).not.toMatch(/impl[^\n]*\b(Debug|Display|Clone|Serialize)\b[^\n]*for Session/);
    expect(mint).not.toMatch(/pub fn (as_str|as_bytes|text|secret|expose)\b/);
    const backend = shipped(`${HANDS}backend.rs`);
    expect(backend).toContain('option_env!("SYLO_API_URL")');
    // (a test-only constructor is the one exception, and is compiled out of a build)
    expect(backend.replace(/#\[cfg\(test\)\]\n\s+pub fn for_tests[^}]*}/, "")).not.toMatch(/pub fn \w+\([^)]*origin: &str/);
  });

  it("grants the two session commands in the capability that grants hands_token, and in no browser capability", () => {
    const capabilities = readdirSync(`${TAURI}capabilities/`).filter((name) => name.endsWith(".json"));
    const granting = capabilities.filter((name) => readFileSync(`${TAURI}capabilities/${name}`, "utf8").includes("allow-hands-session"));
    const withToken = capabilities.filter((name) => readFileSync(`${TAURI}capabilities/${name}`, "utf8").includes("allow-hands-token"));
    expect(granting).toEqual(["hands.json"]);
    expect(withToken).toEqual(["hands.json"]);
    const hands = JSON.parse(readFileSync(`${TAURI}capabilities/hands.json`, "utf8")) as { windows: string[]; permissions: string[] };
    expect(hands.windows).toEqual(["main"]);
    expect(hands.permissions).toEqual(expect.arrayContaining(["allow-hands-session", "allow-hands-session-forget"]));
  });
});
