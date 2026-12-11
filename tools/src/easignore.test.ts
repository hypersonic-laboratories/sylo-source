import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// .easignore stands in for every .gitignore when EAS uploads the repository for a phone build (EAS reads it alone where it exists): it leaves
// out what git ignores, but keeps what CI writes just before the build: the crypto core's libraries in crypto/mobile, and apps/app/.env.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** The .gitignore rules .easignore leaves out, as folder and rule: the libraries the app's native build links, and its build settings. */
const KEPT = ["crypto/mobile android/src/main/jniLibs/", "crypto/mobile build/", "apps/app /.env"];

function rules(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

/**
 * A rule of the .gitignore in `folder` as an ignore file at the root writes it: anchored to the folder, at any depth unless git anchors it. A
 * negation (`!`) stays one.
 */
function fromRoot(folder: string, rule: string): string {
  if (rule.startsWith("!")) {
    return `!${fromRoot(folder, rule.slice(1))}`;
  }
  if (folder === "") {
    return rule;
  }
  const isAnchored = rule.replace(/\/$/, "").includes("/");
  return isAnchored ? `/${folder}/${rule.replace(/^\//, "")}` : `/${folder}/**/${rule}`;
}

describe(".easignore", () => {
  const easignore = rules(readFileSync(join(ROOT, ".easignore"), "utf8"));

  it("repeats every .gitignore's rules from the root, and nothing else, but the binding's libraries", () => {
    const gitignores = execFileSync("git", ["-C", ROOT, "ls-files", "--", ":(glob)**/.gitignore"], { encoding: "utf8" }).split("\n").filter(Boolean);
    const expected: string[] = [];
    for (const file of gitignores) {
      const folder = dirname(file) === "." ? "" : dirname(file);
      for (const rule of rules(readFileSync(join(ROOT, file), "utf8"))) {
        if (!KEPT.includes(`${folder} ${rule}`)) {
          expected.push(fromRoot(folder, rule));
        }
      }
    }
    expect([...easignore].sort()).toEqual(expected.sort());
  });

  it("keeps the libraries in the upload, and leaves out build output, dependencies and generated native projects", () => {
    const repo = mkdtempSync(join(tmpdir(), "easignore-"));
    try {
      execFileSync("git", ["init", "-q", repo]);
      writeFileSync(join(repo, ".git", "info", "exclude"), `${easignore.join("\n")}\n`);
      const kept = [
        "crypto/mobile/android/src/main/jniLibs/arm64-v8a/libsylo_crypto_mobile.a",
        "crypto/mobile/build/SyloCryptoMobile.xcframework/Info.plist",
        "crypto/mobile/android/CMakeLists.txt",
        "apps/app/.env",
        "apps/app/src/core/device/crypto.native.ts",
        "apps/app/modules/sylo-keys/android/src/main/java/expo/modules/sylo/keys/SyloKeysModule.kt",
        "apps/app/modules/sylo-keys/ios/SyloKeysModule.swift",
      ];
      const left = [
        "crypto/target/aarch64-linux-android/release/libsylo_crypto_mobile.a",
        "node_modules/expo/package.json",
        "crypto/mobile/node_modules/.bin/ubrn",
        "crypto/mobile/android/build/intermediates/x",
        "crypto/mobile/android/.cxx/x",
        "apps/app/android/app/build.gradle",
        "apps/app/modules/sylo-keys/android/build/intermediates/x",
        "apps/app/.expo/settings.json",
        "apps/api/.env",
      ];
      const checked = spawnSync("git", ["-C", repo, "check-ignore", "--no-index", ...kept, ...left], { encoding: "utf8" });
      expect(checked.stdout.split("\n").filter(Boolean).sort()).toEqual([...left].sort());
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
