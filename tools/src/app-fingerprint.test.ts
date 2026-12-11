import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The app's Android fingerprint (its runtime version) as CI resolves it, with the call apps/app/scripts/eas-ship.sh makes, and as EAS's servers
// resolve it again for the build: there app.config.ts names the Firebase file EAS wrote from its secret file variable, which CI never has.
// EAS refuses a build whose fingerprint differs from the one CI started it with.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const APP = join(ROOT, "apps/app");
const RESOLVE = [join(APP, "node_modules/expo-updates/bin/cli.js"), "runtimeversion:resolve", "--platform", "android"];
/** EAS names the file after a hash, in a folder of its own beside the checkout. */
const SECRET_NAME = "3d41334f";

type Source = { readonly type: string; readonly filePath?: string; readonly reasons: readonly string[]; readonly hash: string | null };
type Resolved = { readonly runtimeVersion: string; readonly fingerprintSources: readonly Source[] };

/** The fingerprint for a staging build, with GOOGLE_SERVICES_JSON naming `googleServices` or unset; no .env file read, as on EAS. */
function resolve(googleServices: string | undefined): Resolved {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "GOOGLE_SERVICES_JSON"));
  const result = spawnSync(process.execPath, RESOLVE, {
    cwd: APP,
    encoding: "utf8",
    env: {
      ...inherited,
      SYLO_APP_PROFILE: "staging",
      EXPO_NO_DOTENV: "1",
      EXPO_NO_TELEMETRY: "1",
      ...(googleServices === undefined ? {} : { GOOGLE_SERVICES_JSON: googleServices }),
    },
  });
  if (result.status !== 0) {
    throw new Error(`runtimeversion:resolve failed: ${result.stderr}`);
  }
  return JSON.parse(result.stdout) as Resolved;
}

const isExternalFile = (source: Source): boolean => source.reasons.includes("expoConfigExternalFile");

describe("the app's Android fingerprint", () => {
  let scratch = "";
  let secret: string;
  let withoutFile: Resolved;
  let withFile: Resolved;

  beforeAll(() => {
    // Inside the repository, so apps/app reaches it through `../` as it reaches EAS's; a temporary folder on another drive has no relative path.
    const cache = join(ROOT, "node_modules/.cache");
    mkdirSync(cache, { recursive: true });
    scratch = mkdtempSync(join(cache, "app-fingerprint-"));
    mkdirSync(join(scratch, "eas-environment-secrets"));
    secret = join(scratch, "eas-environment-secrets", SECRET_NAME);
    writeFileSync(secret, `${JSON.stringify({ project_info: { project_id: "example" }, client: [] })}\n`);
    withoutFile = resolve(undefined);
    withFile = resolve(secret);
  }, 180_000);

  afterAll(() => {
    if (scratch !== "") {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("is the same with the Firebase file EAS writes as without it, so EAS accepts the build CI started", () => {
    expect(withoutFile.fingerprintSources.some((source) => source.filePath?.includes("eas-environment-secrets"))).toBe(false);
    expect(withFile.runtimeVersion).toBe(withoutFile.runtimeVersion);
  });

  it("still finds the file in the Android config, which copies it into the build for notifications, and leaves its contents out", () => {
    const path = relative(APP, secret).replaceAll("\\", "/");
    expect(path).toMatch(/^\.\.\/.*\/eas-environment-secrets\/[0-9a-f]+$/);
    const named = withFile.fingerprintSources.filter((source) => isExternalFile(source) && source.filePath === path);
    expect(named).toEqual([expect.objectContaining({ type: "file", hash: null })]);
  });
});
