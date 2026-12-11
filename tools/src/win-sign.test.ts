import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// tools/ci/win-sign.sh, Windows' signing for the desktop release (Azure Artifact Signing through signtool): everything it decides before it
// reaches Windows or the network. The signing itself runs only on a Windows runner with the switch on (docs/ops/desktop-release.md says how
// the first signed release is checked).
const SCRIPT = fileURLToPath(new URL("../ci/win-sign.sh", import.meta.url));
const TEXT = readFileSync(SCRIPT, "utf8");
const SETTINGS = {
  WIN_SIGNING: "on",
  WIN_SIGNING_ENDPOINT: "https://weu.codesigning.azure.net/",
  WIN_SIGNING_ACCOUNT: "sylo-signing",
  WIN_SIGNING_PROFILE: "sylo-desktop",
  WIN_PUBLISHER: "Example Ltd",
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sylo-win-sign-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function sign(args: readonly string[], settings: Readonly<Record<string, string>> = {}) {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !name.startsWith("WIN_") && name !== "GITHUB_OUTPUT") {
      env[name] = value;
    }
  }
  return spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env: { ...env, RUNNER_TEMP: dir, ...settings } });
}

describe("setup", () => {
  it("says the build goes unsigned, and writes nothing, while WIN_SIGNING isn't on", () => {
    const result = sign(["setup"], { GITHUB_OUTPUT: join(dir, "output") });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("::notice::WIN_SIGNING is not on: the Windows app, its uninstaller and its setup go unsigned");
    expect(result.stdout).toBe("");
    expect(() => readFileSync(join(dir, "output"))).toThrow();
  });

  it("names every value the windows-signing environment lacks once the switch is on", () => {
    const result = sign(["setup"], { WIN_SIGNING: "on" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "WIN_SIGNING is on, but the windows-signing environment has no WIN_SIGNING_ENDPOINT WIN_SIGNING_ACCOUNT WIN_SIGNING_PROFILE WIN_PUBLISHER",
    );
  });

  it("refuses an endpoint that isn't Artifact Signing's, and names that aren't Azure's", () => {
    expect(sign(["setup"], { ...SETTINGS, WIN_SIGNING_ENDPOINT: "https://evil.example/" }).stderr).toContain("not an Artifact Signing endpoint");
    expect(sign(["setup"], { ...SETTINGS, WIN_SIGNING_ENDPOINT: "http://weu.codesigning.azure.net/" }).stderr).toContain("not an Artifact Signing endpoint");
    expect(sign(["setup"], { ...SETTINGS, WIN_SIGNING_PROFILE: 'a"b' }).stderr).toContain("are Azure names");
  });

  it("signs on Windows alone", ({ skip }) => {
    skip(process.platform === "win32", "this is Windows");
    const result = sign(["setup"], SETTINGS);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Windows signing runs on Windows");
    expect(sign(["sign", "x.exe"], SETTINGS).stderr).toContain("Windows signing runs on Windows");
  });

  it("pins signtool and the signing library by version and nuget.org's SHA-512, from Microsoft's packages alone", () => {
    expect(TEXT).toMatch(/^readonly SIGNTOOL_PACKAGE=microsoft\.windows\.sdk\.buildtools$/m);
    expect(TEXT).toMatch(/^readonly DLIB_PACKAGE=microsoft\.artifactsigning\.client$/m);
    expect(TEXT).toMatch(/^readonly SIGNTOOL_VERSION=\d+\.\d+\.\d+\.\d+$/m);
    expect(TEXT).toMatch(/^readonly DLIB_VERSION=\d+\.\d+\.\d+$/m);
    expect(TEXT).toMatch(/^readonly SIGNTOOL_SHA512=[0-9a-f]{128}$/m);
    expect(TEXT).toMatch(/^readonly DLIB_SHA512=[0-9a-f]{128}$/m);
    expect(TEXT).toContain(`"https://api.nuget.org/v3-flatcontainer/$\{package}/$\{version}/$\{package}.$\{version}.nupkg"`);
    // The library signs in with Azure CLI's sign-in alone, and every signature is timestamped by Microsoft's authority.
    expect(TEXT).toContain('"ExcludeCredentials":["EnvironmentCredential","WorkloadIdentityCredential","ManagedIdentityCredential"');
    expect(TEXT).not.toMatch(/"ExcludeCredentials":\[[^\]]*AzureCliCredential/);
    expect(TEXT).toContain("readonly TIMESTAMP=http://timestamp.acs.microsoft.com");
    // The bundler stays offline; the one sign command runs without its proxy variables.
    expect(TEXT).toContain("env -u HTTPS_PROXY -u https_proxy -u HTTP_PROXY -u http_proxy -u ALL_PROXY -u all_proxy");
  });
});

describe("verify", () => {
  it("checks the signer against WIN_PUBLISHER, and needs it", () => {
    expect(sign(["verify", "x.exe"]).stderr).toContain("verify checks the signer against WIN_PUBLISHER, which isn't set");
    expect(sign(["verify"], { WIN_PUBLISHER: "x" }).stderr).toContain("usage: win-sign.sh verify <file>");
  });

  it("reads the organization of a certificate's subject as Windows prints it, a quoted one too", () => {
    const organization = (subject: string) => sign(["organization", subject]).stdout.trim();
    expect(organization("CN=Example Ltd, O=Example Ltd, L=London, S=London, C=GB")).toBe("Example Ltd");
    expect(organization('CN=Sylo, O="Example, Inc.", L=London, C=GB')).toBe("Example, Inc.");
    expect(organization("O=First Org, CN=x")).toBe("First Org");
    expect(organization("CN=No Org, C=GB")).toBe("");
  });
});
