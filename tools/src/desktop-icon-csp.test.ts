import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PRODUCTION_EDGE_ORIGIN, STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

// The desktop window is a web view, so a Sources pill in it asks the edge's own /v1/favicon route (SiteIcon's web path) and the window's policy must let
// that picture in, or every source keeps its letter. The policy has one place, tauri.conf.json, which every build starts from (a channel's overlay and an
// owner's identity set the identity alone); these tests run the build's own transform, not the JSON.
const DEV_EDGE_ORIGIN = "https://edge.dev.sylo.im";
const SRC_TAURI = fileURLToPath(new URL("../../apps/desktop/src-tauri/", import.meta.url));
const SCRIPT = fileURLToPath(new URL("../ci/rust_checks.py", import.meta.url));
const conf = () => JSON.parse(readFileSync(`${SRC_TAURI}tauri.conf.json`, "utf8")) as { app: { security: { csp: Record<string, string> } } };

function build(name: string, owner = "") {
  const result = spawnSync(
    "python3",
    ["-I", SCRIPT, "channel", `${SRC_TAURI}tauri.conf.json`, `${SRC_TAURI}Cargo.toml`, name, owner === "" ? "5" : "-", "macos", owner],
    {
      encoding: "utf8",
    },
  );
  const facts = Object.fromEntries(
    result.stdout
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  return { status: result.status, stderr: result.stderr, stdout: result.stdout, facts };
}

// What Tauri enforces: the base config with the build's config merged over it (a merge patch, so a key the build leaves out stays the base's).
function enforcedImgSources(tauriConfig: string): string[] {
  const patch = tauriConfig === "" ? {} : (JSON.parse(tauriConfig) as { app?: { security?: { csp?: Record<string, string> } } });
  const csp = { ...conf().app.security.csp, ...("app" in patch ? patch.app?.security?.csp : {}) };
  return (csp["img-src"] ?? "").split(/\s+/u).filter(Boolean);
}

describe("the desktop builds' image policy", () => {
  it.each([
    ["staging", STAGING_EDGE_ORIGIN],
    ["production", PRODUCTION_EDGE_ORIGIN],
  ])("the %s channel build succeeds and its policy names its edge", (name, edge) => {
    const made = build(name);
    expect(made.stderr).toBe("");
    expect(made.status).toBe(0);
    const sources = enforcedImgSources(made.facts.tauri_config ?? "");
    expect(sources).toContain(edge);
    expect(sources).toEqual(expect.arrayContaining(["'self'", "data:", "blob:"]));
  });

  it("an owner's build (the dev edge) and a plain developer's build name the dev edge", () => {
    for (const made of [build("none", "jack"), build("none")]) {
      expect(made.status).toBe(0);
      expect(enforcedImgSources(made.facts.tauri_config ?? "")).toContain(DEV_EDGE_ORIGIN);
    }
  });

  it("lets in nothing beyond the three edges' https origins", () => {
    const external = enforcedImgSources("").filter((source) => source.startsWith("https://"));
    expect(external.sort()).toEqual([DEV_EDGE_ORIGIN, PRODUCTION_EDGE_ORIGIN, STAGING_EDGE_ORIGIN].sort());
  });
});
