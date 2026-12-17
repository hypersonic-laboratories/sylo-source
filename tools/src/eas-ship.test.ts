// biome-ignore-all lint/security/noSecrets: a commit SHA and EAS's answers as fixtures, which only look random to the check.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_KEY_PAGE, PRODUCTION_PASSKEY_DOMAIN, STAGING_KEY_PAGE, STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBudget } from "./bundle-budget.ts";
import { bashFor } from "./run-bash.ts";

// apps/app/scripts/eas-ship.sh, run as app.yml runs it, in a copy of the repository's layout, against stand-ins for EAS's CLI (npx) and
// expo-updates (pnpm) that log what they're asked: which platforms get the update, which need a native build, and that a build starts only
// once the crypto core's libraries are in crypto/mobile. The source map upload after each update is the real script.
const SCRIPT = fileURLToPath(new URL("../../apps/app/scripts/eas-ship.sh", import.meta.url));
const SOURCEMAPS = fileURLToPath(new URL("../../apps/app/scripts/sourcemaps.mts", import.meta.url));
const BUNDLE_BUDGET = fileURLToPath(new URL("./bundle-budget.ts", import.meta.url));
const KEY_ORIGINS = fileURLToPath(new URL("../ci/key-origins.sh", import.meta.url));
const BUDGET = fileURLToPath(new URL("../bundle-budget.json", import.meta.url));
const EAS_JSON = fileURLToPath(new URL("../../apps/app/eas.json", import.meta.url));
// The real budget the run is held to, and a bundle 0.90 MB over it, so raising the budget needs no change here.
const BUDGET_BYTES = readBudget(BUDGET).hbcBytes;
const OVER_BYTES = BUDGET_BYTES + 900_000;
/** A size as bundle-budget.ts prints it. */
const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(2)} MB`;
const SHA = "0123456789abcdef0123456789abcdef01234567";
const EAS = "npx --yes eas-cli@24.8.0";
const API = "https://api.example.com";
const BASH = bashFor(process.platform, () => execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim());
const BUILD_ID = { IOS: "0f0e0d0c-0000-4000-8000-000000000001", ANDROID: "0f0e0d0c-0000-4000-8000-000000000002" } as const;
/** What `eas build:list` answers when a build has the fingerprint asked for. */
const BUILT = '[{"status":"FINISHED"}]';

// Each prints something on stdout, as the real ones do, which mustn't reach what `update` prints for the workflow. A build keeps the .env it
// would upload, as it stood when the build started, and EAS's CLI notes it if the GlitchTip upload token reached it. A build list answers
// BUILDS, or IOS_BUILDS for iOS where it's set. A build asked for JSON
// answers BUILT, as `eas build --json` lists the builds it started, keeps the eas.json it read, and fails while FAIL_BUILD is set. An update notes the profile app.config.ts would read as it exports, and
// fails while FAIL_UPDATE is set. It leaves a Hermes bundle of BUNDLE_BYTES (26 MB, within the budget, unless set; BUNDLE_BYTES=none leaves none)
// in dist/ for its platform, as `eas update` does, which the budget check then reads.
const NPX = `#!/usr/bin/env bash
printf 'npx %s\\n' "$*" >>"$CALLS"
[[ -z \${GLITCHTIP_UPLOAD_TOKEN:-} ]] || printf 'npx\\n' >>"$CALLS.leak"
case " $* " in
  *" build:list "*" --platform ios "*) printf '%s\\n' "\${IOS_BUILDS:-\${BUILDS:-[]}}" ;;
  *" build:list "*) printf '%s\\n' "\${BUILDS:-[]}" ;;
  *" build "*" --json "*)
    cp .env "$CALLS.env" 2>/dev/null; cp eas.json "$CALLS.eas" 2>/dev/null
    [[ -z \${FAIL_BUILD:-} ]] || exit 1
    printf '%s\\n' "\${BUILT:-[]}"
    ;;
  *" build "*) cp .env "$CALLS.env" 2>/dev/null; printf 'Build queued.\\n' ;;
  *" update "*)
    printf '%s %s %s\\n' "\${SYLO_APP_PROFILE:-}" "\${EXPO_PUBLIC_SYLO_ENV:-}" "\${EXPO_PUBLIC_SYLO_STORE:-}" >>"$CALLS.profile"
    [[ -z \${FAIL_UPDATE:-} ]] || exit 1
    platform="$*"; platform="\${platform#*--platform }"; platform="\${platform%% *}"
    rm -rf dist
    if [[ \${BUNDLE_BYTES:-} != none ]]; then
      mkdir -p "dist/_expo/static/js/$platform"
      dd if=/dev/zero of="dist/_expo/static/js/$platform/index-0.hbc" bs=1 count=0 seek="\${BUNDLE_BYTES:-26000000}" 2>/dev/null
    fi
    printf 'Published.\\n'
    ;;
  *) printf 'Published.\\n' ;;
esac
`;
const PNPM = `#!/usr/bin/env bash
printf 'pnpm %s\\n' "$*" >>"$CALLS"
store=""; [[ \${EXPO_PUBLIC_SYLO_STORE:-} != 1 ]] || store="-store"
printf '{"runtimeVersion":"fp-%s%s"}\\n' "\${@: -1}" "$store"
`;

let root: string;

function write(path: string, text: string): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text, { mode: 0o755 });
}

function run(args: readonly string[], env: Readonly<Record<string, string>> = {}) {
  if (BASH === undefined) {
    throw new Error("no bash to run the script with");
  }
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  const calls = join(root, "calls.log");
  const summary = join(root, "summary.md");
  writeFileSync(calls, "");
  rmSync(`${calls}.env`, { force: true });
  rmSync(`${calls}.eas`, { force: true });
  rmSync(`${calls}.leak`, { force: true });
  rmSync(`${calls}.profile`, { force: true });
  rmSync(summary, { force: true });
  const result = spawnSync(BASH, [join(root, "apps/app/scripts/eas-ship.sh").replaceAll("\\", "/"), ...args], {
    cwd: join(root, "apps/app"),
    encoding: "utf8",
    env: {
      ...process.env,
      [pathKey]: `${join(root, "bin")}${delimiter}${process.env[pathKey] ?? ""}`,
      CALLS: calls,
      EXPO_TOKEN: "token",
      EAS_CLI_VERSION: "24.8.0",
      BRANCH: "main",
      SHA,
      PLATFORMS: "android",
      EXPO_PUBLIC_API_URL: API,
      EXPO_PUBLIC_GLITCHTIP_DSN: "",
      EXPO_PUBLIC_SYLO_RELEASE: "",
      EXPO_PUBLIC_SYLO_ENV: "",
      // A run in CI would otherwise write to that job's own summary.
      GITHUB_STEP_SUMMARY: summary,
      ...env,
    },
  });
  const asked = readFileSync(calls, "utf8").replaceAll("\r\n", "\n").split("\n").filter(Boolean);
  const uploaded = existsSync(`${calls}.env`) ? readFileSync(`${calls}.env`, "utf8") : undefined;
  const leaked = existsSync(`${calls}.leak`);
  const summarized = existsSync(summary) ? readFileSync(summary, "utf8").replaceAll("\r\n", "\n") : undefined;
  const exportedAs = existsSync(`${calls}.profile`) ? readFileSync(`${calls}.profile`, "utf8").replaceAll("\r\n", "\n").split("\n").filter(Boolean) : [];
  const out = result.stdout.replaceAll("\r\n", "\n");
  return { status: result.status, stdout: out, stderr: result.stderr, asked, uploaded, leaked, summarized, exportedAs };
}

/** What `eas build --json` answers for a build it started: the fields the ship script reads, and some it doesn't. */
function buildAnswer(platform: "IOS" | "ANDROID", number: string): string {
  const app = { id: "app", name: "Sylo", slug: "sylo", ownerAccount: { id: "owner", name: "example" } };
  const build = { id: BUILD_ID[platform], status: "NEW", platform, appVersion: "1.0.0", appBuildVersion: number };
  return JSON.stringify([{ ...build, buildProfile: "review", updateChannel: { name: "review" }, app }]);
}

const STORE_ORIGINS = `lib ${STAGING_KEY_PAGE}${STAGING_PASSKEY_DOMAIN} ${PRODUCTION_KEY_PAGE}${PRODUCTION_PASSKEY_DOMAIN}`;
const DEV_ORIGINS = "lib https://keys.jack.sylo.imkeys.jack.sylo.im https://keys.sylo.imkeys.sylo.im";
const IOS_SLICES = ["ios-arm64", "ios-arm64-simulator"];
const ANDROID_ABIS = ["arm64-v8a", "armeabi-v7a", "x86_64", "x86"];
const iosLibrary = (slice: string) => `crypto/mobile/build/SyloCryptoMobile.xcframework/${slice}/libsylo_crypto_mobile.a`;
const androidLibrary = (abi: string) => `crypto/mobile/android/src/main/jniLibs/${abi}/libsylo_crypto_mobile.a`;

function libraries(platform: "android" | "ios"): void {
  if (platform === "ios") {
    write("crypto/mobile/build/SyloCryptoMobile.xcframework/Info.plist", "plist");
    for (const slice of IOS_SLICES) {
      write(iosLibrary(slice), STORE_ORIGINS);
    }
    return;
  }
  for (const abi of ANDROID_ABIS) {
    write(androidLibrary(abi), STORE_ORIGINS);
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "eas-ship-"));
  mkdirSync(join(root, "apps/app/scripts"), { recursive: true });
  copyFileSync(SCRIPT, join(root, "apps/app/scripts/eas-ship.sh"));
  copyFileSync(SOURCEMAPS, join(root, "apps/app/scripts/sourcemaps.mts"));
  mkdirSync(join(root, "tools/src"), { recursive: true });
  copyFileSync(BUNDLE_BUDGET, join(root, "tools/src/bundle-budget.ts"));
  copyFileSync(BUDGET, join(root, "tools/bundle-budget.json"));
  mkdirSync(join(root, "tools/ci"), { recursive: true });
  copyFileSync(KEY_ORIGINS, join(root, "tools/ci/key-origins.sh"));
  chmodSync(join(root, "tools/ci/key-origins.sh"), 0o755);
  copyFileSync(EAS_JSON, join(root, "apps/app/eas.json"));
  write("bin/npx", NPX);
  write("bin/pnpm", PNPM);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("eas-ship.sh update", () => {
  it("publishes the staging update for android, starting no build, and checks it against Play's builds", () => {
    const shipped = run(["update"], { BUILDS: BUILT });
    expect(shipped.status).toBe(0);
    expect(shipped.stdout).toBe("");
    expect(shipped.asked).toEqual([
      `${EAS} update --non-interactive --channel staging --environment production --platform android --message main@0123456789ab`,
      "pnpm exec expo-updates runtimeversion:resolve --platform android",
      `${EAS} build:list --non-interactive --json --platform android --build-profile play --runtime-version fp-android-store --limit 5`,
    ]);
    expect(shipped.stderr).toContain("A Play build has fingerprint fp-android-store: the update reaches it.");
    expect(shipped.stderr).not.toContain("::warning::");
    expect(shipped.summarized).toBeUndefined();
  });

  it("warns, in the job's summary too, when no store build has the update's fingerprint, and still builds nothing", () => {
    for (const builds of ["[]", '[{"status":"ERRORED"},{"status":"CANCELED"}]']) {
      const shipped = run(["update"], { BUILDS: builds, FORCE_BUILD: "true" });
      expect(shipped.status, builds).toBe(0);
      expect(shipped.stdout, builds).toBe("");
      expect(shipped.stderr, builds).toContain(
        "::warning::No Play build has this commit's native fingerprint (fp-android-store), so its android update reaches no tester until the nightly run builds a Play build, or one is started by hand",
      );
      expect(shipped.summarized, builds).toContain("- No Play build has this commit's native fingerprint (fp-android-store)");
      expect(
        shipped.asked.filter((call) => / build --/.test(call)),
        builds,
      ).toEqual([]);
    }
    expect(run(["update"], { BUILDS: '[{"status":"IN_PROGRESS"}]' }).stderr).not.toContain("::warning::");
  });

  it("takes iOS too when PLATFORMS names it, checked against TestFlight's builds", () => {
    const shipped = run(["update"], { PLATFORMS: "android,ios", BUILDS: BUILT, IOS_BUILDS: "[]" });
    expect(shipped.stdout).toBe("");
    expect(shipped.asked.filter((call) => call.includes(" update "))).toHaveLength(2);
    expect(shipped.asked).toContain(
      `${EAS} build:list --non-interactive --json --platform ios --build-profile testflight --runtime-version fp-ios-store --limit 5`,
    );
    expect(shipped.stderr.match(/::warning::No \w+ build/g)).toEqual(["::warning::No TestFlight build"]);
    expect(shipped.asked.filter((call) => / build --/.test(call))).toEqual([]);
  });

  it("publishes each platform's update under the settings its store build is made with, so the update has that build's fingerprint", () => {
    const shipped = run(["update"], { PLATFORMS: "android,ios", BUILDS: BUILT });
    // as the stand-ins have it, and Expo's tool does: the store setting is in the update and in the fingerprint looked for, on both platforms
    expect(shipped.exportedAs).toEqual(["staging staging 1", "staging staging 1"]);
    for (const [platform, store] of [
      ["android", "play"],
      ["ios", "testflight"],
    ]) {
      expect(shipped.asked.join("\n")).toContain(`--build-profile ${store} --runtime-version fp-${platform}-store `);
    }
  });

  it("stops rather than ship under the wrong settings when a build profile can't be read", () => {
    const { testflight: _gone, ...build } = JSON.parse(readFileSync(EAS_JSON, "utf8")).build;
    write("apps/app/eas.json", JSON.stringify({ build }));
    const shipped = run(["update"], { PLATFORMS: "android,ios", BUILDS: BUILT });
    expect(shipped.status).not.toBe(0);
    expect(shipped.stderr).toContain("eas.json's settings for the testflight profile can't be read");
    expect(shipped.asked.filter((call) => call.includes(" update ") && call.includes("--platform ios"))).toEqual([]);
  });

  it("stops too when a setting can't be exported, and ships under a profile that sets nothing", () => {
    const eas = JSON.parse(readFileSync(EAS_JSON, "utf8"));
    const withPlay = (env: Record<string, string>) => write("apps/app/eas.json", JSON.stringify({ build: { ...eas.build, play: { env } } }));
    withPlay({ "1BAD": "x" });
    const refused = run(["update"], { BUILDS: BUILT });
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("eas.json's settings for the play profile hold one that can't be exported");
    expect(refused.asked).toEqual([]);
    withPlay({});
    expect(run(["update"], { BUILDS: BUILT })).toMatchObject({ status: 0, exportedAs: ["staging staging "] });
  });

  it("uploads each update's source maps with the GlitchTip token, which EAS's CLI never sees, and ships without the token or the upload", () => {
    const shipped = run(["update"], { PLATFORMS: "android,ios", GITHUB_ACTIONS: "true", BUILDS: BUILT });
    expect(shipped.status).toBe(0);
    expect(shipped.stderr.match(/::notice::There's no GlitchTip upload token .* the (android|ios) update's/g)).toHaveLength(2);
    const failing = run(["update"], { GLITCHTIP_UPLOAD_TOKEN: "upload-token", EXPO_PUBLIC_GLITCHTIP_DSN: "https://key@errors.example.com/2" });
    expect(failing.status).toBe(0);
    expect(failing.stderr).toContain("the android update's source maps weren't uploaded");
    expect(failing.leaked).toBe(false);
  });

  it("holds each platform's bundle to the size budget, and fails the run with the plain message only once everything is published and its source maps are up", () => {
    const within = run(["update"], { PLATFORMS: "android,ios", BUILDS: BUILT });
    expect(within.status).toBe(0);
    expect(within.stderr).toContain(`The android bundle is 26.00 MB, within its budget of ${mb(BUDGET_BYTES)}`);
    expect(within.stderr).toContain(`The ios bundle is 26.00 MB, within its budget of ${mb(BUDGET_BYTES)}`);
    for (const [bytes, said] of [
      [String(OVER_BYTES), `bundle is ${mb(OVER_BYTES)}, 0.90 MB over its budget of ${mb(BUDGET_BYTES)} (tools/bundle-budget.json)`],
      ["0", "index-0.hbc) is only 0 bytes"],
      ["none", "No Hermes bundle (.hbc) for"],
    ] as const) {
      const over = run(["update"], { PLATFORMS: "android,ios", BUNDLE_BYTES: bytes, GITHUB_ACTIONS: "true", BUILDS: BUILT });
      expect(over.status, bytes).not.toBe(0);
      expect(over.stderr, bytes).toContain(said);
      expect(over.stderr, bytes).toContain("the size budget (tools/bundle-budget.json) failed for: android ios; the updates are published");
      // both platforms are published, their source maps go up and their fingerprints are checked first: a publish is never left half done
      expect(
        over.asked.filter((call) => call.includes(" update ")),
        bytes,
      ).toHaveLength(2);
      expect(over.stderr.match(/::notice::There's no GlitchTip upload token/g), bytes).toHaveLength(2);
      expect(
        over.asked.filter((call) => call.includes("runtimeversion:resolve")),
        bytes,
      ).toHaveLength(2);
      // and the failure is the last thing the run says
      expect(over.stderr.trimEnd().split("\n").at(-1), bytes).toContain("failed for: android ios");
    }
  }, 30_000);

  it("does the same on the review channel: both platforms published before an over-budget bundle fails the run", () => {
    const over = run(["update", "review"], { BUNDLE_BYTES: String(OVER_BYTES), BUILDS: BUILT });
    expect(over.status).not.toBe(0);
    expect(over.asked.filter((call) => call.includes(" update "))).toHaveLength(2);
    expect(over.stderr.trimEnd().split("\n").at(-1)).toContain("failed for: android ios");
    expect(run(["update", "review"], { BUILDS: BUILT }).status).toBe(0);
  });

  it("refuses settings it can't use", () => {
    expect(run(["update"], { PLATFORMS: "ios" }).status).not.toBe(0);
    expect(run(["update"], { SHA: "main" }).status).not.toBe(0);
    expect(run(["update"], { EAS_CLI_VERSION: "latest" }).status).not.toBe(0);
  });

  it("ships nothing without staging's backend, which a staging build needs to sign anyone in", () => {
    for (const url of ["", "http://api.example.com", "https://api.example.com #x"]) {
      const shipped = run(["update"], { EXPO_PUBLIC_API_URL: url });
      expect(shipped.status, url).not.toBe(0);
      expect(shipped.asked, url).toEqual([]);
    }
  });
});

describe("eas-ship.sh build refuses a library that holds a key page origin a store build may not carry", () => {
  const refused = (platform: "android" | "ios", env: Record<string, string> = {}) => {
    const result = run(["build", platform], env);
    expect(result.status).not.toBe(0);
    expect(result.asked).toEqual([]);
    return result;
  };

  it("accepts the store origins on both platforms, with a dev origin exported beside them", () => {
    for (const platform of ["android", "ios"] as const) {
      libraries(platform);
      expect(run(["build", platform], { SYLO_DEV_KEY_ORIGIN: "https://keys.jack.sylo.im" }).asked).toHaveLength(1);
    }
  });

  it("refuses iOS with Info.plist alone, and with either slice library missing", () => {
    write("crypto/mobile/build/SyloCryptoMobile.xcframework/Info.plist", "plist");
    expect(refused("ios").stderr).toContain("tools/ci/rust.sh mobile ios release");
    for (const slice of IOS_SLICES) {
      libraries("ios");
      rmSync(join(root, iosLibrary(slice)));
      refused("ios");
    }
  });

  it("refuses an empty iOS slice library, and one slice or ABI that holds a dev origin, as a dev build", () => {
    libraries("ios");
    write(iosLibrary("ios-arm64"), "");
    refused("ios");
    for (const slice of IOS_SLICES) {
      libraries("ios");
      write(iosLibrary(slice), DEV_ORIGINS);
      expect(refused("ios").stderr).toContain("holds a key page origin a store build may not carry");
    }
    for (const abi of ANDROID_ABIS) {
      libraries("android");
      write(androidLibrary(abi), DEV_ORIGINS);
      refused("android", { SYLO_DEV_KEY_ORIGIN: "https://keys.jack.sylo.im" });
    }
  });

  it("refuses Android with one ABI missing", () => {
    for (const abi of ANDROID_ABIS) {
      libraries("android");
      rmSync(join(root, androidLibrary(abi)));
      refused("android");
    }
  });

  it("refuses a library that holds only staging's origin, an extra slice with a dev origin, and a library with none", () => {
    libraries("android");
    write(androidLibrary("x86"), `lib ${STAGING_KEY_PAGE}`);
    refused("android");
    libraries("ios");
    write("crypto/mobile/build/SyloCryptoMobile.xcframework/ios-x86_64-simulator/libsylo_crypto_mobile.a", DEV_ORIGINS);
    refused("ios");
    libraries("android");
    write(androidLibrary("x86"), "lib");
    refused("android");
  });
});

describe("eas-ship.sh build", () => {
  it("starts a platform's staging build only once the crypto core's libraries for it are in place", () => {
    const missing = run(["build", "android"]);
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("tools/ci/rust.sh mobile android release");
    expect(missing.asked).toEqual([]);
    libraries("android");
    const started = run(["build", "android"]);
    expect(started.status).toBe(0);
    expect(started.stdout).toBe("");
    expect(started.asked).toEqual([`${EAS} build --non-interactive --no-wait --profile staging --platform android`]);
    expect(run(["build", "ios"]).status).not.toBe(0);
  });

  it("hands the build its settings in apps/app/.env, as EAS's servers see none of this environment", () => {
    libraries("android");
    const release = { EXPO_PUBLIC_GLITCHTIP_DSN: "https://key@errors.example.com/2", EXPO_PUBLIC_SYLO_RELEASE: SHA };
    expect(run(["build", "android"], release).uploaded).toBe(
      `EXPO_PUBLIC_SYLO_ENV=staging\nEXPO_PUBLIC_API_URL=${API}\nEXPO_PUBLIC_GLITCHTIP_DSN=https://key@errors.example.com/2\nEXPO_PUBLIC_SYLO_RELEASE=${SHA}\nEXPO_PUBLIC_SYLO_BUILD_PROFILE=staging\n`,
    );
    expect(run(["build", "android"]).uploaded).toBe(`EXPO_PUBLIC_SYLO_ENV=staging\nEXPO_PUBLIC_API_URL=${API}\nEXPO_PUBLIC_SYLO_BUILD_PROFILE=staging\n`);
    expect(run(["build", "android"], { EXPO_PUBLIC_GLITCHTIP_DSN: "https://key@errors.example.com/2 x" }).asked).toEqual([]);
  });

  it("builds iOS for staging or for TestFlight, and Android for staging or for Play", () => {
    libraries("ios");
    expect(run(["build", "ios"]).asked).toEqual([`${EAS} build --non-interactive --no-wait --profile staging --platform ios`]);
    const testflight = run(["build", "ios", "testflight"]);
    expect(testflight.asked).toEqual([`${EAS} build --non-interactive --no-wait --platform ios --profile testflight --auto-submit-with-profile testflight`]);
    expect(testflight.uploaded).toBe(`EXPO_PUBLIC_SYLO_ENV=staging\nEXPO_PUBLIC_API_URL=${API}\nEXPO_PUBLIC_SYLO_BUILD_PROFILE=testflight\n`);
    expect(run(["build", "ios", "play"]).status).not.toBe(0);
    libraries("android");
    expect(run(["build", "android", "play"]).asked).toEqual([`${EAS} build --non-interactive --no-wait --platform android --profile play`]);
    expect(run(["build", "android", "testflight"]).status).not.toBe(0);
    expect(run(["build", "web"]).status).not.toBe(0);
  });

  it("submits a Play build to internal testing only when PLAY_SUBMIT is true, as EAS then holds the service account's key", () => {
    libraries("android");
    const plain = run(["build", "android", "play"], { PLAY_SUBMIT: "false" });
    expect(plain.status).toBe(0);
    expect(plain.asked).toEqual([`${EAS} build --non-interactive --no-wait --platform android --profile play`]);
    expect(plain.stderr).toContain("upload its .aab in Play Console");
    expect(plain.uploaded).toBe(`EXPO_PUBLIC_SYLO_ENV=staging\nEXPO_PUBLIC_API_URL=${API}\nEXPO_PUBLIC_SYLO_BUILD_PROFILE=play\n`);
    expect(run(["build", "android", "play"], { PLAY_SUBMIT: "true" }).asked).toEqual([
      `${EAS} build --non-interactive --no-wait --platform android --profile play --auto-submit-with-profile play`,
    ]);
    expect(run(["build", "android"], { PLAY_SUBMIT: "true" }).asked).toEqual([`${EAS} build --non-interactive --no-wait --profile staging --platform android`]);
    for (const value of ["yes", "TRUE", "1"]) {
      const refused = run(["build", "android", "play"], { PLAY_SUBMIT: value });
      expect(refused.status, value).not.toBe(0);
      expect(refused.asked, value).toEqual([]);
    }
  });
});

describe("eas-ship.sh update, when a staging update can't publish", () => {
  it("stops, whatever FORCE_BUILD says, as no build follows an update", () => {
    for (const force of ["false", "true"]) {
      const stopped = run(["update"], { FAIL_UPDATE: "1", FORCE_BUILD: force });
      expect(stopped.status, force).not.toBe(0);
      expect(stopped.stderr, force).toContain("the staging update for android did not publish");
      expect(
        stopped.asked.filter((call) => call.includes(" build")),
        force,
      ).toEqual([]);
    }
  });
});

describe("eas-ship.sh due", () => {
  /** Every EAS call that would publish or build, which `due` never makes. */
  const shipping = (asked: readonly string[]) => asked.filter((call) => / (update|build) --/.test(call));

  it("names each build asked for due when no build of its profile has the platform's fingerprint, each under that profile's own settings", () => {
    const due = run(["due", "testflight", "play", "staging"], { PLATFORMS: "android,ios" });
    expect(due.status).toBe(0);
    expect(due.stdout).toBe("android=true\nios=true\nplay=true\ntestflight=true\n");
    expect(due.asked).toEqual([
      "pnpm exec expo-updates runtimeversion:resolve --platform android",
      `${EAS} build:list --non-interactive --json --platform android --build-profile staging --runtime-version fp-android --limit 5`,
      "pnpm exec expo-updates runtimeversion:resolve --platform ios",
      `${EAS} build:list --non-interactive --json --platform ios --build-profile staging --runtime-version fp-ios --limit 5`,
      "pnpm exec expo-updates runtimeversion:resolve --platform android",
      `${EAS} build:list --non-interactive --json --platform android --build-profile play --runtime-version fp-android-store --limit 5`,
      "pnpm exec expo-updates runtimeversion:resolve --platform ios",
      `${EAS} build:list --non-interactive --json --platform ios --build-profile testflight --runtime-version fp-ios-store --limit 5`,
    ]);
    expect(due.summarized).toBe(
      [
        "- The staging build for android: starting, as none has this commit's native fingerprint (fp-android).",
        "- The staging build for ios: starting, as none has this commit's native fingerprint (fp-ios).",
        "- The Play build: starting, as none has this commit's native fingerprint (fp-android-store).",
        "- The TestFlight build: starting, as none has this commit's native fingerprint (fp-ios-store).",
        "",
      ].join("\n"),
    );
  });

  it("starts nothing it wasn't asked for: TestFlight alone is iOS's TestFlight build alone", () => {
    const due = run(["due", "testflight"], { PLATFORMS: "android,ios" });
    expect(due.stdout).toBe("android=false\nios=false\nplay=false\ntestflight=true\n");
    expect(due.asked).toEqual([
      "pnpm exec expo-updates runtimeversion:resolve --platform ios",
      `${EAS} build:list --non-interactive --json --platform ios --build-profile testflight --runtime-version fp-ios-store --limit 5`,
    ]);
    expect(run(["due", "play"]).stdout).toBe("android=false\nios=false\nplay=true\ntestflight=false\n");
  });

  it("skips a build whose profile already has the fingerprint, saying how to force it, unless it failed or the run forces it", () => {
    const skipped = run(["due", "testflight", "play"], { BUILDS: BUILT, IOS_BUILDS: '[{"status":"IN_PROGRESS"}]' });
    expect(skipped.status).toBe(0);
    expect(skipped.stdout).toBe("android=false\nios=false\nplay=false\ntestflight=false\n");
    expect(skipped.summarized).toContain(
      "- The TestFlight build: skipped, as one already has this commit's native fingerprint (fp-ios-store) and takes this commit by update. Run again with force ticked to build anyway.\n",
    );
    expect(skipped.stderr).toContain("::notice::The Play build: skipped, as one already has this commit's native fingerprint (fp-android-store)");
    const failed = run(["due", "play"], { BUILDS: '[{"status":"ERRORED"},{"status":"CANCELED"}]' });
    expect(failed.stdout).toBe("android=false\nios=false\nplay=true\ntestflight=false\n");
    const forced = run(["due", "testflight", "play"], { BUILDS: BUILT, FORCE_BUILD: "true" });
    expect(forced.stdout).toBe("android=false\nios=false\nplay=true\ntestflight=true\n");
    expect(forced.summarized).toBe("- The Play build: starting, as the run forces it.\n- The TestFlight build: starting, as the run forces it.\n");
    expect(forced.asked.filter((call) => call.includes("build:list"))).toEqual([]);
  });

  it("builds staging's iOS only while PLATFORMS names it, and says so when it doesn't", () => {
    const due = run(["due", "staging"]);
    expect(due.stdout).toBe("android=true\nios=false\nplay=false\ntestflight=false\n");
    expect(due.summarized).toContain("- The staging build for ios: skipped, as staging builds take iOS only while APP_IOS is true.\n");
    expect(due.asked.filter((call) => call.includes("ios"))).toEqual([]);
    expect(run(["due", "testflight"]).stdout).toBe("android=false\nios=false\nplay=false\ntestflight=true\n");
  });

  it("publishes nothing and starts no build, whatever it finds", () => {
    libraries("android");
    libraries("ios");
    for (const env of [{}, { BUILDS: BUILT }, { FORCE_BUILD: "true", PLATFORMS: "android,ios" }]) {
      expect(shipping(run(["due", "testflight", "play", "staging"], env).asked)).toEqual([]);
    }
  });

  it("refuses builds it doesn't know, none at all, and settings it can't use", () => {
    for (const args of [[], ["review"], ["Staging"], ["testflight", "all"], ["ios"]]) {
      const refused = run(["due", ...args]);
      expect(refused.status, args.join(" ")).not.toBe(0);
      expect(refused.stdout, args.join(" ")).toBe("");
      expect(refused.asked, args.join(" ")).toEqual([]);
    }
    expect(run(["due", "play"], { FORCE_BUILD: "yes" }).status).not.toBe(0);
    expect(run(["due", "staging"], { PLATFORMS: "ios" }).status).not.toBe(0);
  });
});

describe("eas-ship.sh update review", () => {
  it("checks the update against review builds, then publishes both platforms' update to the review channel alone", () => {
    const shipped = run(["update", "review"], { PLATFORMS: "android", BUILDS: BUILT });
    expect(shipped.status).toBe(0);
    expect(shipped.stdout).toBe("");
    expect(shipped.asked).toEqual([
      ...["android", "ios"].flatMap((platform) => [
        `pnpm exec expo-updates runtimeversion:resolve --platform ${platform}`,
        `${EAS} build:list --non-interactive --json --platform ${platform} --build-profile review --runtime-version fp-${platform}-store --limit 5`,
      ]),
      ...["android", "ios"].map(
        (platform) => `${EAS} update --non-interactive --channel review --environment production --platform ${platform} --message main@0123456789ab`,
      ),
    ]);
    expect(shipped.stderr).toContain("A review build for ios has fingerprint fp-ios-store: the update reaches it.");
    expect(shipped.stderr).not.toContain("::warning::");
    expect(shipped.stderr).not.toContain("::error::");
  });

  it("fails, publishing nothing and starting no build, when no review build has the update's fingerprint", () => {
    for (const builds of ["[]", '[{"status":"ERRORED"},{"status":"CANCELED"}]']) {
      const shipped = run(["update", "review"], { BUILDS: builds, FORCE_BUILD: "true" });
      expect(shipped.status, builds).not.toBe(0);
      expect(shipped.stdout, builds).toBe("");
      expect(
        shipped.stderr.match(/::error::No review build for (android|ios) has fingerprint fp-\1-store, so this update would reach no phone/g),
        builds,
      ).toHaveLength(2);
      expect(shipped.stderr, builds).toContain("error: no review build has this fingerprint: make new review builds instead");
      expect(
        shipped.asked.filter((call) => / (update|build) --/.test(call)),
        builds,
      ).toEqual([]);
    }
  });

  it("fails, publishing nothing, when only one platform has a review build with the update's fingerprint", () => {
    const shipped = run(["update", "review"], { BUILDS: BUILT, IOS_BUILDS: "[]" });
    expect(shipped.status).not.toBe(0);
    expect(shipped.stderr).toContain("A review build for android has fingerprint fp-android-store: the update reaches it.");
    expect(shipped.stderr.match(/::error::No review build for \w+ has fingerprint/g)).toEqual(["::error::No review build for ios has fingerprint"]);
    expect(shipped.stderr).toContain("error: no review build has this fingerprint: make new review builds instead");
    expect(shipped.asked.filter((call) => call.includes(" update "))).toEqual([]);
  });

  it("uploads its source maps as staging's, with the token EAS's CLI never sees", () => {
    const shipped = run(["update", "review"], { GITHUB_ACTIONS: "true", BUILDS: BUILT });
    expect(shipped.stderr.match(/::notice::There's no GlitchTip upload token .* the (android|ios) update's/g)).toHaveLength(2);
    const failing = run(["update", "review"], {
      GLITCHTIP_UPLOAD_TOKEN: "upload-token",
      EXPO_PUBLIC_GLITCHTIP_DSN: "https://key@errors.example.com/2",
      BUILDS: BUILT,
    });
    expect(failing.status).toBe(0);
    expect(failing.stderr).toContain("the ios update's source maps weren't uploaded");
    expect(failing.leaked).toBe(false);
  });

  it("is exported under the staging config, as staging's is, so it leaves the same media to the native build", () => {
    // app.config.ts gives SYLO_APP_PROFILE=staging its update settings, assetPatternsToBeBundled included, whatever the channel.
    const steering = { SYLO_APP_PROFILE: "review", EXPO_PUBLIC_SYLO_ENV: "review" };
    expect(run(["update", "review"], { ...steering, BUILDS: BUILT }).exportedAs).toEqual(["staging staging 1", "staging staging 1"]);
    expect(run(["update"], { ...steering, PLATFORMS: "android,ios" }).exportedAs).toEqual(["staging staging 1", "staging staging 1"]);
  });

  it("stops when the update can't publish, even with a native build asked for: a review update starts none", () => {
    const stopped = run(["update", "review"], { FAIL_UPDATE: "1", FORCE_BUILD: "true", BUILDS: BUILT });
    expect(stopped.status).not.toBe(0);
    expect(stopped.stderr).toContain("the review update for android did not publish");
    expect(stopped.asked.filter((call) => call.includes(" update "))).toHaveLength(1);
  });
});

describe("the review channel", () => {
  const AllStagingCommands: readonly (readonly string[])[] = [
    ["update"],
    ["update", "staging"],
    ["build", "android"],
    ["build", "ios"],
    ["build", "ios", "testflight"],
    ["build", "android", "play"],
  ];

  it("is published to by `update review` alone, whatever the environment says", () => {
    libraries("android");
    libraries("ios");
    const steering = { CHANNEL: "review", PROFILE: "review", EAS_CHANNEL: "review", PLATFORMS: "android,ios", PLAY_SUBMIT: "true", FORCE_BUILD: "true" };
    for (const command of AllStagingCommands) {
      const shipped = run(command, steering);
      expect(shipped.status, command.join(" ")).toBe(0);
      expect(
        shipped.asked.filter((call) => call.includes("review")),
        command.join(" "),
      ).toEqual([]);
    }
    const review = run(["update", "review"], { ...steering, BUILDS: BUILT });
    const published = review.asked.filter((call) => call.includes(" update "));
    expect(published).toHaveLength(2);
    expect(published.filter((call) => !call.includes(" --channel review "))).toEqual([]);
  });

  it("takes no other name, so a typo publishes nothing", () => {
    for (const channel of ["Review", "preview", "production", "review "]) {
      const refused = run(["update", channel]);
      expect(refused.status, channel).not.toBe(0);
      expect(refused.asked, channel).toEqual([]);
    }
  });
});

describe("eas-ship.sh build <platform> review", () => {
  it("starts a review build only once the crypto core's libraries for it are in place, with staging's settings and the review profile", () => {
    expect(run(["build", "ios", "review"]).asked).toEqual([]);
    libraries("ios");
    const release = { EXPO_PUBLIC_GLITCHTIP_DSN: "https://key@errors.example.com/2", EXPO_PUBLIC_SYLO_RELEASE: SHA, BUILT: buildAnswer("IOS", "42") };
    const ios = run(["build", "ios", "review"], release);
    expect(ios.status).toBe(0);
    expect(ios.stdout).toBe("");
    expect(ios.asked).toEqual([`${EAS} build --non-interactive --no-wait --json --platform ios --profile review --auto-submit-with-profile review`]);
    expect(ios.uploaded).toBe(
      `EXPO_PUBLIC_SYLO_ENV=staging\nEXPO_PUBLIC_API_URL=${API}\nEXPO_PUBLIC_GLITCHTIP_DSN=https://key@errors.example.com/2\nEXPO_PUBLIC_SYLO_RELEASE=${SHA}\nEXPO_PUBLIC_SYLO_BUILD_PROFILE=review\n`,
    );
  });

  it("names each build's version and build number in the job's summary, for whoever submits it", () => {
    libraries("ios");
    libraries("android");
    const ios = run(["build", "ios", "review"], { BUILT: buildAnswer("IOS", "42") });
    const page = (platform: "IOS" | "ANDROID") => `https://expo.dev/accounts/example/projects/sylo/builds/${BUILD_ID[platform]}`;
    expect(ios.summarized).toBe(`- Review build for ios: version 1.0.0, build 42, submitted to TestFlight once it's built (${page("IOS")})\n`);
    expect(ios.stderr).toContain("::notice::Review build for ios: version 1.0.0, build 42");
    const android = run(["build", "android", "review"], { BUILT: buildAnswer("ANDROID", "43"), PLAY_SUBMIT: "true" });
    expect(android.summarized).toBe(
      `- Review build for android: version 1.0.0, version code 43, submitted to Play's internal testing once it's built (${page("ANDROID")})\n`,
    );
  });

  it("submits Android's to Play's internal testing only when PLAY_SUBMIT is true", () => {
    libraries("android");
    const submitted = run(["build", "android", "review"], { BUILT: buildAnswer("ANDROID", "43"), PLAY_SUBMIT: "true" });
    expect(submitted.asked).toEqual([`${EAS} build --non-interactive --no-wait --json --platform android --profile review --auto-submit-with-profile review`]);
    const plain = run(["build", "android", "review"], { BUILT: buildAnswer("ANDROID", "43"), PLAY_SUBMIT: "false" });
    expect(plain.asked).toEqual([`${EAS} build --non-interactive --no-wait --json --platform android --profile review`]);
    expect(plain.summarized).toContain("version code 43, not submitted, as PLAY_SUBMIT isn't true: upload its .aab in Play Console");
    expect(plain.uploaded).toContain("EXPO_PUBLIC_SYLO_BUILD_PROFILE=review\n");
  });

  it("only warns when EAS's answer names no build it can read, as the build has started either way", () => {
    libraries("ios");
    for (const built of ["[]", "not json", buildAnswer("ANDROID", "42"), buildAnswer("IOS", "42; rm -rf")]) {
      const answered = run(["build", "ios", "review"], { BUILT: built });
      expect(answered.status, built).toBe(0);
      expect(answered.stderr, built).toContain("::warning::The ios review build started, but EAS's answer named no version and build number");
      expect(answered.summarized, built).toBeUndefined();
    }
  });
});

describe("eas-ship.sh build <platform> production", () => {
  const EasJson = readFileSync(fileURLToPath(new URL("../../apps/app/eas.json", import.meta.url)), "utf8");
  const EasProduction = readFileSync(fileURLToPath(new URL("../../apps/app/eas.production.json", import.meta.url)), "utf8");
  const Dsn = "https://0a1b2c3d@errors.sylo.im/3";
  /** The build settings this machine's own shell may hold, each emptied: a production build refuses every one, and an empty value is none. */
  const cleared = Object.fromEntries(
    Object.keys(process.env)
      .filter((name) => /^(EXPO_PUBLIC_|SYLO_APP_|SYLO_DEV_)/.test(name))
      .map((name) => [name, ""]),
  );
  const production = (platform: string, env: Readonly<Record<string, string>> = {}) =>
    run(["build", platform, "production"], { ...cleared, EXPO_PUBLIC_API_URL: "", EXPO_PUBLIC_SYLO_RELEASE: head, EXPO_PUBLIC_GLITCHTIP_DSN: Dsn, ...env });
  const config = () => readFileSync(join(root, "apps/app/eas.json"), "utf8");
  /** The eas.json EAS's CLI read as the build started, or undefined when none started. */
  const read = () => (existsSync(join(root, "calls.log.eas")) ? readFileSync(join(root, "calls.log.eas"), "utf8") : undefined);

  /** The checkout's commit, which a production build must name. */
  let head = "";
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const lock = () => join(root, ".git/sylo-eas-ship.lock");
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "--quiet", "--no-verify", "-m", message);
    head = git("rev-parse", "HEAD");
  };

  // A checkout as CI has it: everything committed, and what a run writes (the stand-ins' notes, the libraries, .env) ignored.
  beforeEach(() => {
    write("apps/app/eas.json", EasJson);
    write("apps/app/eas.production.json", EasProduction);
    write(".gitignore", "/bin/\n/calls.log*\n/summary.md\n/crypto/mobile/\n/apps/app/.env\n");
    libraries("ios");
    libraries("android");
    git("init", "--quiet");
    for (const [name, value] of [
      ["user.name", "test"],
      ["user.email", "test@example.com"],
      ["core.autocrlf", "false"],
      ["commit.gpgsign", "false"],
    ]) {
      git("config", name ?? "", value ?? "");
    }
    commit("a checkout");
  });

  it("starts the store build under production's own config, which stands in for eas.json only while the build starts", () => {
    const ios = production("ios", { BUILT: buildAnswer("IOS", "57") });
    expect(ios.status).toBe(0);
    expect(ios.stdout).toBe("");
    expect(ios.asked).toEqual([`${EAS} build --non-interactive --no-wait --json --platform ios --profile production --auto-submit-with-profile production`]);
    expect(read()).toBe(EasProduction);
    expect(config()).toBe(EasJson);
    expect(ios.summarized).toBe(
      `- Production build for ios: version 1.0.0, build 57, uploaded to App Store Connect once it's built (https://expo.dev/accounts/example/projects/sylo/builds/${BUILD_ID.IOS})\n`,
    );
  });

  it("hands the build production's environment, its DSN, the commit and its profile, and no address of any deployment", () => {
    expect(production("ios").uploaded).toBe(
      `EXPO_PUBLIC_SYLO_ENV=production\nEXPO_PUBLIC_GLITCHTIP_DSN=${Dsn}\nEXPO_PUBLIC_SYLO_RELEASE=${head}\nEXPO_PUBLIC_SYLO_BUILD_PROFILE=production\n`,
    );
    const silent = production("ios", { EXPO_PUBLIC_GLITCHTIP_DSN: "" });
    expect(silent.uploaded).toBe(`EXPO_PUBLIC_SYLO_ENV=production\nEXPO_PUBLIC_SYLO_RELEASE=${head}\nEXPO_PUBLIC_SYLO_BUILD_PROFILE=production\n`);
    expect(silent.stderr).toContain("::warning::The production build for ios reports no errors");
  });

  it("refuses to start with staging's backend, another edge, a dev variant, a test switch or any other build setting", () => {
    for (const [name, value] of [
      ["EXPO_PUBLIC_API_URL", API],
      ["EXPO_PUBLIC_API_URL", "https://app-api.sylo.im"],
      ["EXPO_PUBLIC_EDGE_URL", "wss://edge.staging.sylo.im/connect"],
      ["EXPO_PUBLIC_SYLO_ENV", "staging"],
      ["SYLO_APP_PROFILE", "staging"],
      ["EXPO_PUBLIC_SYLO_WEB_COMPANION", "1"],
      ["EXPO_PUBLIC_KEYRELEASE_KEY_SET", "x"],
      ["EXPO_PUBLIC_SYLO_CALLS", "on"],
      ["EXPO_PUBLIC_SOMETHING_NEW", "1"],
      ["SYLO_APP_VARIANT", "dev"],
      ["SYLO_APP_OWNER", "someone"],
      ["SYLO_DEV_UPDATES_URL", "https://updates.example.com/ota"],
      ["SYLO_DEV_KEY_ORIGIN", "https://keys.example.com"],
      ["EXPO_PUBLIC_GLITCHTIP_DSN", "https://key@errors.example.com/2"],
      ["EXPO_PUBLIC_GLITCHTIP_DSN", "https://key@example-1a2b.up.railway.app/2"],
      ["EXPO_PUBLIC_SYLO_RELEASE", ""],
      ["EXPO_PUBLIC_SYLO_RELEASE", "main"],
      // a commit's id, but not the one checked out
      ["EXPO_PUBLIC_SYLO_RELEASE", SHA],
      ["PLAY_SUBMIT", "yes"],
    ] as const) {
      const refused = production("android", { [name]: value });
      expect(refused.status, `${name}=${value}`).not.toBe(0);
      expect(refused.asked, `${name}=${value}`).toEqual([]);
      expect(refused.uploaded, `${name}=${value}`).toBeUndefined();
      expect(config(), `${name}=${value}`).toBe(EasJson);
    }
    expect(production("android", { EXPO_PUBLIC_SYLO_ENV: "production", SYLO_APP_PROFILE: "production" }).status).toBe(0);
    expect(production("web").status).not.toBe(0);
  });

  it("refuses a crypto library that is missing or holds an owner's key page origin, as every store build does", () => {
    write(androidLibrary("x86"), DEV_ORIGINS);
    const dev = production("android");
    expect(dev.status).not.toBe(0);
    expect(dev.stderr).toContain("holds a key page origin a store build may not carry");
    expect(dev.asked).toEqual([]);
    rmSync(join(root, iosLibrary("ios-arm64")));
    expect(production("ios").asked).toEqual([]);
  });

  it("uploads Android's to Play only when PLAY_SUBMIT is true, as a draft no tester is offered", () => {
    const plain = production("android", { BUILT: buildAnswer("ANDROID", "58") });
    expect(plain.asked).toEqual([`${EAS} build --non-interactive --no-wait --json --platform android --profile production`]);
    expect(plain.summarized).toContain("Production build for android: version 1.0.0, version code 58, not submitted, as PLAY_SUBMIT isn't true");
    const submitted = production("android", { BUILT: buildAnswer("ANDROID", "58"), PLAY_SUBMIT: "true" });
    expect(submitted.asked).toEqual([
      `${EAS} build --non-interactive --no-wait --json --platform android --profile production --auto-submit-with-profile production`,
    ]);
    expect(submitted.summarized).toContain("version code 58, uploaded to Play's internal testing as a draft once it's built");
    expect(JSON.parse(EasProduction).submit.production.android).toEqual({ track: "internal", releaseStatus: "draft" });
  });

  it("puts eas.json back when the build fails to start, and never starts without production's config beside it", () => {
    const failed = production("ios", { FAIL_BUILD: "1" });
    expect(failed.status).not.toBe(0);
    expect(read()).toBe(EasProduction);
    expect(config()).toBe(EasJson);
    rmSync(join(root, "apps/app/eas.production.json"));
    const missing = production("ios");
    expect(missing.status).not.toBe(0);
    expect(missing.asked).toEqual([]);
    expect(config()).toBe(EasJson);
  });

  it("is started by its own command alone: no staging command reads production's config or names its profile, whatever the environment says", () => {
    const steering = { PROFILE: "production", SYLO_APP_PROFILE: "production", EXPO_PUBLIC_SYLO_ENV: "production", PLATFORMS: "android,ios", BUILDS: BUILT };
    for (const command of [["update"], ["build", "android"], ["build", "ios", "testflight"], ["build", "android", "play"], ["build", "ios", "review"]]) {
      const shipped = run(command, steering);
      expect(shipped.status, command.join(" ")).toBe(0);
      expect(
        shipped.asked.filter((call) => /--profile production|--auto-submit-with-profile production/.test(call)),
        command.join(" "),
      ).toEqual([]);
      expect(read() ?? EasJson, command.join(" ")).toBe(EasJson);
      expect(config(), command.join(" ")).toBe(EasJson);
      expect(shipped.uploaded ?? "EXPO_PUBLIC_SYLO_ENV=staging\n", command.join(" ")).toContain("EXPO_PUBLIC_SYLO_ENV=staging\n");
    }
    for (const args of [
      ["update", "production"],
      ["due", "production"],
    ]) {
      const refused = run(args, steering);
      expect(refused.status, args.join(" ")).not.toBe(0);
      expect(refused.asked, args.join(" ")).toEqual([]);
    }
  });

  it("refuses to start beside another env file, which Expo would read over .env and EAS would upload; staging's commands don't mind one", () => {
    for (const name of [".env.local", ".env.production", ".env.production.local"]) {
      write(`apps/app/${name}`, "EXPO_PUBLIC_EDGE_URL=wss://edge.example.com/connect\n");
      const refused = production("ios");
      expect(refused.status, name).not.toBe(0);
      expect(refused.stderr, name).toContain(`would outrank .env: remove ${name}`);
      expect(refused.asked, name).toEqual([]);
      expect(refused.uploaded, name).toBeUndefined();
      expect(existsSync(lock()), name).toBe(false);
      rmSync(join(root, "apps/app", name));
    }
    write("apps/app/.env.local", "X=1\n");
    expect(run(["build", "android"]).status).toBe(0);
  });

  it("refuses a tree that is not exactly the commit: an untracked file, a changed one, or a commit made after the id was read", () => {
    write("apps/app/note.txt", "left behind\n");
    const untracked = production("ios");
    expect(untracked.status).not.toBe(0);
    expect(untracked.stderr).toContain("only from a clean tree");
    expect(untracked.stderr).toContain("apps/app/note.txt");
    expect(untracked.asked).toEqual([]);
    rmSync(join(root, "apps/app/note.txt"));
    write("apps/app/scripts/sourcemaps.mts", "changed\n");
    const changed = production("ios");
    expect(changed.stderr).toContain("only from a clean tree");
    expect(changed.asked).toEqual([]);
    const before = head;
    commit("another commit");
    const stale = production("ios", { EXPO_PUBLIC_SYLO_RELEASE: before });
    expect(stale.stderr).toContain(`must be the full id of the commit checked out (${head})`);
    expect(stale.asked).toEqual([]);
    expect(existsSync(lock())).toBe(false);
    expect(production("ios").status).toBe(0);
  });

  it("refuses an eas.json that is not the committed one or is not staging's config, saying how to put it back", () => {
    write("apps/app/eas.json", `${EasJson}\n`);
    const edited = production("ios");
    expect(edited.status).not.toBe(0);
    expect(edited.stderr).toContain("eas.json is not the committed one: put it back with `git checkout -- eas.json`");
    expect(edited.asked).toEqual([]);
    expect(config()).toBe(`${EasJson}\n`);
    write("apps/app/eas.json", EasProduction);
    commit("production's config committed as eas.json");
    const wrong = production("ios");
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toContain("eas.json holds no staging profile, or a production one");
    expect(wrong.asked).toEqual([]);
    expect(existsSync(lock())).toBe(false);
  });

  it("takes a lock for the swap, so a second build in the checkout, or one after a killed run, is refused until someone clears it", () => {
    mkdirSync(lock());
    writeFileSync(join(lock(), "eas.json"), EasJson);
    const held = production("ios");
    expect(held.status).not.toBe(0);
    expect(held.stderr).toContain("another build holds this checkout");
    expect(held.stderr).toContain("git checkout -- eas.json");
    expect(held.asked).toEqual([]);
    expect(held.uploaded).toBeUndefined();
    // the refused run leaves the other run's lock and config alone
    expect(existsSync(join(lock(), "eas.json"))).toBe(true);
    expect(config()).toBe(EasJson);
    rmSync(lock(), { recursive: true });
    expect(production("ios").status).toBe(0);
    expect(existsSync(lock())).toBe(false);
    expect(production("ios", { FAIL_BUILD: "1" }).status).not.toBe(0);
    expect(existsSync(lock())).toBe(false);
  });

  it("leaves every other command as it was: none looks at whether eas.json is the committed one, and none asks git anything", () => {
    // A git that only notes it was asked, as a function bash defines before the script runs (BASH_ENV): it stands before any git on the PATH,
    // on every platform. The test's own git above is the real one.
    write("git-noted.sh", 'git() { printf "git %s\\n" "$*" >>"$CALLS"; return 1; }\n');
    const noted = { BASH_ENV: join(root, "git-noted.sh").replaceAll("\\", "/") };
    const commands = [
      ["update"],
      ["update", "review"],
      ["due", "testflight", "play", "staging"],
      ["build", "android"],
      ["build", "android", "play"],
      ["build", "ios", "testflight"],
      ["build", "ios", "review"],
    ];
    const outcomes = () =>
      commands.map((command) => {
        const { status, stdout, asked, uploaded, summarized } = run(command, { ...noted, BUILDS: BUILT, PLATFORMS: "android,ios", FORCE_BUILD: "true" });
        return { command: command.join(" "), status, stdout, asked, uploaded, summarized };
      });
    const committed = outcomes();
    expect(committed.map((outcome) => outcome.status)).toEqual(commands.map(() => 0));
    expect(committed.flatMap((outcome) => outcome.asked).filter((call) => call.startsWith("git "))).toEqual([]);
    write("apps/app/eas.json", `${EasJson}\n`);
    expect(git("status", "--porcelain", "--", "apps/app/eas.json")).not.toBe("");
    expect(outcomes()).toEqual(committed);
  });
});
