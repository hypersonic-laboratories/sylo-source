import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Sylo has one loop. No mode, no flag that carries one and no store-build branch exists, so none of these names may come back in code, config or tests. A name
// is not a branch only where it is listed below with its reason.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ROOTS = ["apps", "packages", "tools", "scripts", "crypto"];

const NAMES = new RegExp(
  [
    "noGates",
    "NoGates",
    "gatesOff",
    "isLab",
    "uncapped",
    "LoopMode",
    "LOOP_MODES",
    "LOOP_DEFAULT_MODE",
    "chooseLoopMode",
    "loopModeInEffect",
    "modeNamed",
    "REGISTERED_MODES",
    "lab-bare",
    "lab-mem-off",
    "lab-typed",
    String.raw`\bDISPATCH_MODE\b`,
    String.raw`\bROUTER_MODE\b`,
    String.raw`ctx\.lab\b`,
    String.raw`\bmode\?\.`,
    "isStoreClient",
    "storeBuild",
    String.raw`\blookLab\b`,
    String.raw`\btakesDay\b`,
    String.raw`\bLookCounts\b`,
    String.raw`\blab\?\.?\(`,
    String.raw`\blab\??:\s*\(\)\s*=>\s*boolean`,
    String.raw`\bstore\?\(\)`,
  ].join("|"),
  "u",
);

/** Each place a name may stay, with why. A file listed here may hold the names it lists and no other. */
const ALLOWED: readonly { readonly file: RegExp; readonly names: RegExp; readonly why: string }[] = [
  { file: /^tools\/src\/one-loop\.test\.ts$/u, names: /./u, why: "this guard names what it forbids" },
  {
    file: /^tools\/src\/production-never\.ts$/u,
    names: /LOOP_MODES/u,
    why: "a production deployment must never carry the retired setting: it stays forbidden there",
  },
];

function tracked(): string[] {
  return execFileSync("git", ["ls-files", "-z", "--", ...ROOTS], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((name) => name !== "" && !name.endsWith(".md") && !/\.(png|jpe?g|webp|gif|ico|mp4|webm|woff2?|ttf|otf|wasm|zip|gz|bin|lock)$/u.test(name));
}

describe("one loop", () => {
  it("names no mode, no gate flag and no store-build branch outside the listed places", () => {
    const found: string[] = [];
    for (const file of tracked()) {
      let text: string;
      try {
        text = readFileSync(`${ROOT}${file}`, "utf8");
      } catch {
        continue;
      }
      const allowed = ALLOWED.filter((entry) => entry.file.test(file));
      text.split("\n").forEach((line, index) => {
        if (NAMES.test(line) && !allowed.some((entry) => entry.names.test(line))) {
          found.push(`${file}:${index + 1}: ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(
      found,
      "A mode switch or a store-build branch is back. Sylo has one loop: take the side it runs and delete the other, never leave one behind a name.",
    ).toEqual([]);
  });

  it("lists every allowed place with a reason", () => {
    for (const entry of ALLOWED) {
      expect(entry.why.length).toBeGreaterThan(20);
    }
  });
});
