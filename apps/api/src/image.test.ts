// The backend's image builds the crypto core's module itself, through CI's own entry point, after the crate gates and with the Rust CI uses:
// the module that ships on staging, and on any other build only once the release guard passes.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = new URL("../../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, repoRoot), "utf8");

const CHANNEL = /^channel = "([0-9.]+)"$/m;
const BUILD = `RUN test -z "\${RUSTUP_TOOLCHAIN:-}" && bash /repo/tools/ci/rust.sh gates \\
  && if { [ "\${RAILWAY_ENVIRONMENT_NAME}" = staging ] || [ "\${RAILWAY_ENVIRONMENT_NAME}" = dev ]; } && [ "\${SYLO_ENV}" = staging ]; then bash /repo/tools/ci/rust.sh wasm shipped; \\
     else bash /repo/tools/ci/rust.sh wasm release; fi
`;

/** Whether a .dockerignore line leaves `path` out of the build context: `**\/name` any segment so named, anything else the path or a folder of it. */
function ignores(pattern: string, path: string): boolean {
  if (pattern.startsWith("**/")) {
    const name = pattern.slice(3);
    return name.endsWith("*") ? path.split("/").some((segment) => segment.startsWith(name.slice(0, -1))) : path.split("/").includes(name);
  }
  return path === pattern || path.startsWith(`${pattern}/`);
}

interface WorkspacePackage {
  readonly dir: string;
  /** Whether it depends on anything outside the workspace, which pnpm links in its own node_modules. */
  readonly ownDependencies: boolean;
}

function dependenciesOf(dir: string): Record<string, string> {
  return (JSON.parse(read(`${dir}/package.json`)) as { dependencies?: Record<string, string> }).dependencies ?? {};
}

/** The workspace packages `dir` depends on at run time, directly or through each other, found where its node_modules links each one. */
function workspacePackages(dir: string, found = new Map<string, WorkspacePackage>()): WorkspacePackage[] {
  for (const [name, version] of Object.entries(dependenciesOf(dir))) {
    const target = relative(fileURLToPath(repoRoot), realpathSync(new URL(`${dir}/node_modules/${name}`, repoRoot))).replaceAll("\\", "/");
    if (version.startsWith("workspace:") && !found.has(target)) {
      found.set(target, { dir: target, ownDependencies: Object.values(dependenciesOf(target)).some((spec) => !spec.startsWith("workspace:")) });
      workspacePackages(target, found);
    }
  }
  return [...found.values()];
}

describe("the backend's image", () => {
  it("builds the module through tools/ci/rust.sh once the crate gates pass: the shipped one only where the service says staging and Railway staging or dev", () => {
    const wasmStage =
      read("apps/api/Dockerfile")
        .split(/^FROM /m)
        .find((stage) => stage.includes(" AS wasm\n")) ?? "";
    expect(wasmStage).toContain("ARG RAILWAY_ENVIRONMENT_NAME\nARG SYLO_ENV\n");
    expect(wasmStage).not.toContain("RUSTUP_TOOLCHAIN=");
    // The gates' cargo-deny clones the advisory database with git: without it the image's build fails before compiling anything.
    expect(wasmStage.match(/apt-get install [^\n]*/)?.[0].split(" ")).toContain("git");
    expect(wasmStage).toContain(BUILD);
  });

  // That the dev deploy sets it is held beside the dev tooling, in its own test.
  it("takes the owner's key page origin as a build argument", () => {
    expect(read("apps/api/Dockerfile")).toMatch(/^ARG SYLO_DEV_KEY_ORIGIN$/m);
  });

  it("copies into the wasm stage every script rust.sh runs on the way to the module", () => {
    const copiedLine = read("apps/api/Dockerfile").match(/^COPY (tools\/ci\/\S+(?: tools\/ci\/\S+)*) tools\/ci\/$/m)?.[1] ?? "";
    // The module's build calls the key page origin check through ${root}/tools/ci/, so the image must hold it beside rust.sh.
    const called = [...read("tools/ci/rust.sh").matchAll(/"\$\{root\}\/(tools\/ci\/key-origins\.sh)"/g)].map((match) => match[1]);
    expect([...new Set(called)]).toEqual(["tools/ci/key-origins.sh"]);
    expect(copiedLine.split(" ")).toEqual(expect.arrayContaining(called));
  });

  it("builds it with the Rust crypto/rust-toolchain.toml pins", () => {
    const channel = read("crypto/rust-toolchain.toml").match(CHANNEL)?.[1] ?? "no channel";
    expect(read("apps/api/Dockerfile")).toContain(`ARG RUST_IMAGE=rust:${channel}-slim-trixie@sha256:`);
  });

  it("copies into the runtime stage each workspace package the backend imports, with the node_modules its own dependencies resolve through", () => {
    const runtime =
      read("apps/api/Dockerfile")
        .split(/^FROM /m)
        .at(-1) ?? "";
    const copied = new Map(
      [...runtime.matchAll(/^COPY --from=(\w+) \/repo\/(\S+) \.\/(\S+)$/gm)].map(([, stage = "", from = "", to = ""]) => [to, `${stage}:${from}`]),
    );
    const packages = workspacePackages("apps/api");
    expect(packages.map((pkg) => pkg.dir).sort()).toEqual(["crypto/wasm", "packages/diagnostics", "packages/protocol"]);
    const needed = [
      "deps:node_modules",
      "deps:apps/api/node_modules",
      ...packages.flatMap((pkg) => [`build:${pkg.dir}/package.json`, ...(pkg.ownDependencies ? [`deps:${pkg.dir}/node_modules`] : [])]),
    ];
    expect(needed.filter((source) => copied.get(source.slice(source.indexOf(":") + 1)) !== source)).toEqual([]);
    expect(packages.filter((pkg) => ![...copied.keys()].some((path) => path.startsWith(`${pkg.dir}/dist`)))).toEqual([]);
  });

  it("copies each source file a workspace package's default export names, for every such export the backend imports", () => {
    // A package export whose default is its source (one build scripts load under plain Node) isn't in dist: without the file, the backend
    // fails at start with ERR_MODULE_NOT_FOUND, which no test that runs from source sees.
    const runtime =
      read("apps/api/Dockerfile")
        .split(/^FROM /m)
        .at(-1) ?? "";
    const copied = new Set([...runtime.matchAll(/^COPY --from=build \/repo\/(\S+) \.\/\1$/gm)].map(([, path = ""]) => path));
    const sources = readdirSync(new URL("apps/api/src/", repoRoot), { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
    );
    const specifiers = new Set(
      sources.flatMap((file) => [...read(`apps/api/src/${file}`).matchAll(/from "(@sylo\/[^/"]+)(\/[^"]+)?"/g)].map((m) => `${m[1]}|${m[2] ?? ""}`)),
    );
    const needed: string[] = [];
    for (const specifier of specifiers) {
      const [name = "", sub = ""] = specifier.split("|");
      const target = relative(fileURLToPath(repoRoot), realpathSync(new URL(`apps/api/node_modules/${name}`, repoRoot))).replaceAll("\\", "/");
      const exports = (JSON.parse(read(`${target}/package.json`)) as { exports?: Record<string, unknown> }).exports ?? {};
      const entry = exports[`.${sub}`];
      const fallback = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>).default : entry;
      if (typeof fallback === "string" && fallback.endsWith(".ts")) {
        needed.push(`${target}/${fallback.replace(/^\.\//, "")}`);
      }
    }
    expect(needed).toContain("packages/protocol/src/deployments.ts");
    expect(needed.filter((path) => !copied.has(path))).toEqual([]);
  });

  it("has in its context what the gates read and run, and nothing built on the host", () => {
    const patterns = read("apps/api/Dockerfile.dockerignore")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("#"));
    const needed = [
      "crypto/Cargo.lock",
      "crypto/deny.toml",
      "crypto/supply-chain/audits.toml",
      "crypto/vectors/Cargo.toml",
      "tools/ci/rust.sh",
      "tools/ci/rust_checks.py",
      "tools/ci/key-origins.sh",
      "tools/ci/toolchain.sh",
      "tools/ci/toolchain/lock.json",
      "tools/src/deps-check.ts",
      "tools/package.json",
      "tools/deps.allowlist.json",
      "pnpm-workspace.yaml",
    ];
    expect(needed.filter((path) => patterns.some((pattern) => ignores(pattern, path)))).toEqual([]);
    for (const built of ["crypto/target/gates.sha256", "crypto/wasm/dist/wasm/sylo_crypto.wasm", "crypto/wasm/node_modules/x"]) {
      expect(patterns.some((pattern) => ignores(pattern, built))).toBe(true);
    }
  });
});
