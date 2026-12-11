import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// A channel's Mac app's Keychain group (tools/ci/rust.sh `desktop bundle --channel <channel>`, signed with a Developer ID): the entitlements it
// is signed with and the provisioning profile that grants them are checked by `rust_checks.py profile|stamp-entitlements|channel-entitlements`.
// Here plists stand for what `security cms -D` and `codesign --display --entitlements - --xml` print; the signing itself is the release's.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CHECKS = join(ROOT, "tools/ci/rust_checks.py");
const MACOS = join(ROOT, "apps/desktop/src-tauri/macos");
const ID = "im.sylo.desktop.staging";
const PRODUCTION = "im.sylo.desktop";
const TEAM = "ABCDE12345";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "entitlements-"));
  made.push(dir);
  return dir;
}

function plist(entries: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${entries}</dict></plist>\n`;
}

const text = (key: string, value: string) => `<key>${key}</key><string>${value}</string>`;
const list = (key: string, values: readonly string[]) => `<key>${key}</key><array>${values.map((value) => `<string>${value}</string>`).join("")}</array>`;

const SIGNER = "the certificate that signed the app";

interface ProfileOptions {
  readonly appId?: string;
  readonly groups?: readonly string[];
  readonly expires?: string;
  readonly allDevices?: boolean;
  /** A development profile: it names the Macs it provisions instead of provisioning every device. */
  readonly devices?: readonly string[];
}

/** A decoded Developer ID provisioning profile. */
function profile(options: ProfileOptions = {}): string {
  const granted = [
    text("com.apple.application-identifier", options.appId ?? `${TEAM}.${ID}`),
    text("com.apple.developer.team-identifier", TEAM),
    list("keychain-access-groups", options.groups ?? [`${TEAM}.*`]),
  ].join("");
  return plist(
    [
      list("TeamIdentifier", [TEAM]),
      list("Platform", ["OSX"]),
      `<key>DeveloperCertificates</key><array><data>${Buffer.from(SIGNER).toString("base64")}</data></array>`,
      `<key>ExpirationDate</key><date>${options.expires ?? "2099-01-01T00:00:00Z"}</date>`,
      options.devices === undefined
        ? `<key>ProvisionsAllDevices</key>${options.allDevices === false ? "<false/>" : "<true/>"}`
        : list("ProvisionedDevices", options.devices),
      `<key>Entitlements</key><dict>${granted}</dict>`,
    ].join(""),
  );
}

function run(args: readonly string[]): { readonly status: number | null; readonly out: string } {
  const result = spawnSync("python3", ["-I", CHECKS, ...args], { encoding: "utf8" });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

function write(name: string, content: string): string {
  const path = join(scratch(), name);
  writeFileSync(path, content);
  return path;
}

/** The certificate codesign extracted from the app's signature, as a DER file. */
function signer(certificate: string = SIGNER): string {
  return write("signer0", certificate);
}

describe("the staging app's profile", () => {
  it("passes for a Developer ID profile of the app that grants the Keychain group", () => {
    expect(run(["profile", write("p.plist", profile()), ID]).status).toBe(0);
    expect(run(["profile", write("p.plist", profile({ groups: [`${TEAM}.${ID}`] })), ID]).status).toBe(0);
  });

  it("refuses another app's profile, an expired one, one with no Keychain group and one for named devices", () => {
    const refused = (options: ProfileOptions) => run(["profile", write("p.plist", profile(options)), ID]);
    expect(refused({ appId: `${TEAM}.im.sylo.desktop` }).out).toContain("App ID");
    expect(refused({ expires: "2020-01-01T00:00:00Z" }).out).toContain("expired");
    expect(refused({ groups: [`${TEAM}.im.sylo.other`] }).out).toContain("Keychain group");
    expect(refused({ allDevices: false }).out).toContain("Developer ID");
    for (const options of [{ appId: "X.other" }, { expires: "2020-01-01T00:00:00Z" }, { groups: [] }, { allDevices: false }]) {
      expect(refused(options).status).toBe(1);
    }
  });
});

describe("the staging app's entitlements", () => {
  const template = join(MACOS, "Sylo.staging.entitlements");

  /** The entitlements stamped from a profile, as codesign would print them back. */
  function stamped(source: string = profile()): string {
    const dir = scratch();
    const out = join(dir, "e.plist");
    const result = run(["stamp-entitlements", template, write("p.plist", source), ID, out]);
    expect(result.status).toBe(0);
    return readFileSync(out, "utf8");
  }

  it("takes its team from the profile and holds the Keychain group of this app alone", () => {
    const entitlements = stamped();
    expect(entitlements).not.toContain("TEAM_ID");
    expect(entitlements).toContain(`<string>${TEAM}.${ID}</string>`);
    expect(entitlements).toContain(`<string>${TEAM}</string>`);
    expect(run(["channel-entitlements", write("s.plist", entitlements), write("p.plist", profile()), ID, signer()]).status).toBe(0);
  });

  it("is refused when it claims anything more, or another group", () => {
    const profilePath = write("p.plist", profile());
    const extra = stamped().replace("</dict>\n</plist>", "<key>com.apple.security.get-task-allow</key><true/></dict></plist>");
    const refusedExtra = run(["channel-entitlements", write("s.plist", extra), profilePath, ID, signer()]);
    expect(refusedExtra.status).toBe(1);
    expect(refusedExtra.out).toContain("get-task-allow");
    const other = stamped().replace(`<string>${TEAM}.${ID}</string>\n  </array>`, `<string>${TEAM}.im.sylo.other</string>\n  </array>`);
    expect(run(["channel-entitlements", write("s.plist", other), profilePath, ID, signer()]).status).toBe(1);
    const plain = readFileSync(join(MACOS, "Sylo.entitlements"), "utf8");
    expect(run(["channel-entitlements", write("s.plist", plain), profilePath, ID, signer()]).status).toBe(1);
  });

  it("is refused when the profile doesn't list the certificate that signed it", () => {
    const refused = run(["channel-entitlements", write("s.plist", stamped()), write("p.plist", profile()), ID, signer("another certificate")]);
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("doesn't list");
  });

  it("refuses to be stamped from a profile that isn't this app's", () => {
    const out = join(scratch(), "e.plist");
    expect(run(["stamp-entitlements", template, write("p.plist", profile({ appId: `${TEAM}.other` })), ID, out]).status).toBe(1);
  });

  it("holds no hyphen in its comment, which the system's entitlement parser refuses to read", () => {
    const comment = readFileSync(template, "utf8")
      .replace(/^[\s\S]*?<!--/, "")
      .replace(/-->[\s\S]*$/, "");
    expect(comment).toContain("entitlements");
    expect(comment).not.toContain("-");
  });

  it("leaves a build with no profile claiming no Keychain group: it signs with apple-events and audio input alone", () => {
    const plain = readFileSync(join(MACOS, "Sylo.entitlements"), "utf8");
    expect(plain.match(/<key>/g)).toHaveLength(2);
    expect(plain).toContain("com.apple.security.automation.apple-events");
    expect(plain).toContain("com.apple.security.device.audio-input");
  });
});

describe("the production app's entitlements", () => {
  const template = join(MACOS, "Sylo.production.entitlements");
  const own = profile({ appId: `${TEAM}.${PRODUCTION}` });

  it("claims what staging's does for its own identifier, and names nothing of staging's", () => {
    const staging = readFileSync(join(MACOS, "Sylo.staging.entitlements"), "utf8");
    const production = readFileSync(template, "utf8");
    const body = (file: string) => file.slice(file.indexOf("<plist"));
    expect(body(production)).toBe(body(staging).replaceAll(ID, PRODUCTION));
    expect(production).not.toContain("staging");
  });

  it("is stamped from production's profile and passes as the signature of a production app signed by a certificate it lists", () => {
    const out = join(scratch(), "e.plist");
    expect(run(["stamp-entitlements", template, write("p.plist", own), PRODUCTION, out]).status).toBe(0);
    const entitlements = readFileSync(out, "utf8");
    expect(entitlements).not.toContain("TEAM_ID");
    expect(entitlements.match(new RegExp(`<string>${TEAM}\\.${PRODUCTION.replaceAll(".", "\\.")}</string>`, "g"))).toHaveLength(2);
    expect(run(["channel-entitlements", write("s.plist", entitlements), write("p.plist", own), PRODUCTION, signer()]).status).toBe(0);
    // Signed as staging's app, a production app is refused, and so is staging's as production's.
    expect(run(["channel-entitlements", write("s.plist", entitlements), write("p.plist", profile()), ID, signer()]).status).toBe(1);
  });

  it("refuses to be stamped from staging's profile, or checked against it", () => {
    const out = join(scratch(), "e.plist");
    const refused = run(["stamp-entitlements", template, write("p.plist", profile()), PRODUCTION, out]);
    expect(refused.status).toBe(1);
    expect(refused.out).toContain("App ID");
    expect(run(["profile", write("p.plist", profile()), PRODUCTION]).status).toBe(1);
    expect(run(["profile", write("p.plist", own), PRODUCTION]).status).toBe(0);
  });

  it("holds no hyphen in its comment, which the system's entitlement parser refuses to read", () => {
    const comment = readFileSync(template, "utf8")
      .replace(/^[\s\S]*?<!--/, "")
      .replace(/-->[\s\S]*$/, "");
    expect(comment).toContain("entitlements");
    expect(comment).not.toContain("-");
  });
});

describe("an owner's development build with its own profile", () => {
  const template = join(MACOS, "Sylo.owner.entitlements");
  const development = (options: ProfileOptions = {}) => profile({ devices: ["00000000-0000000000000000"], ...options });

  it("takes a profile that names Macs, and refuses a Developer ID one or one with no device", () => {
    expect(run(["profile", write("p.plist", development()), ID, "development"]).status).toBe(0);
    expect(run(["profile", write("p.plist", profile()), ID, "development"]).out).toContain("development one");
    expect(run(["profile", write("p.plist", development({ devices: [] })), ID, "development"]).status).toBe(1);
    expect(run(["profile", write("p.plist", development()), ID]).out).toContain("Developer ID");
    expect(run(["profile", write("p.plist", development({ expires: "2020-01-01T00:00:00Z" })), ID, "development"]).status).toBe(1);
  });

  it("is stamped with the team and the build's own identifier, and holds the Keychain group of this app alone", () => {
    const out = join(scratch(), "e.plist");
    expect(run(["stamp-entitlements", template, write("p.plist", development()), ID, out, "development"]).status).toBe(0);
    const entitlements = readFileSync(out, "utf8");
    expect(entitlements).not.toMatch(/TEAM_ID|APP_ID/);
    expect(entitlements).toContain(`<string>${TEAM}.${ID}</string>`);
    const profilePath = write("p.plist", development());
    expect(run(["channel-entitlements", write("s.plist", entitlements), profilePath, ID, signer(), "development"]).status).toBe(0);
    const plain = readFileSync(join(MACOS, "Sylo.entitlements"), "utf8");
    expect(run(["channel-entitlements", write("s.plist", plain), profilePath, ID, signer(), "development"]).status).toBe(1);
    const taskAllow = entitlements.replace("</dict>\n</plist>", "<key>com.apple.security.get-task-allow</key><true/></dict></plist>");
    expect(run(["channel-entitlements", write("s.plist", taskAllow), profilePath, ID, signer(), "development"]).out).toContain("get-task-allow");
  });

  it("refuses to be stamped from a profile that isn't this app's", () => {
    const out = join(scratch(), "e.plist");
    expect(run(["stamp-entitlements", template, write("p.plist", development({ appId: `${TEAM}.other` })), ID, out, "development"]).status).toBe(1);
  });

  it("holds no hyphen in its comment, which the system's entitlement parser refuses to read", () => {
    const comment = readFileSync(template, "utf8")
      .replace(/^[\s\S]*?<!--/, "")
      .replace(/-->[\s\S]*$/, "");
    expect(comment).toContain("entitlements");
    expect(comment).not.toContain("-");
  });
});

describe("a voice message from the Mac app", () => {
  const audioInput = "com.apple.security.device.audio-input";
  const holds = (file: string) => new RegExp(`<key>${audioInput.replaceAll(".", "\\.")}</key>\\s*<true/>`).test(readFileSync(join(MACOS, file), "utf8"));

  // breaks if the Info.plist says nothing of the microphone: WKWebView then hides navigator.mediaDevices, so the composer's mic can't record
  it("says in the Info.plist why the app uses the microphone, in Sylo's voice", () => {
    const info = readFileSync(join(MACOS, "Info.plist"), "utf8");
    const why = info.match(/<key>NSMicrophoneUsageDescription<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
    expect(why ?? "(no usage string)").toMatch(/^Your Sylo /);
  });

  // breaks if a build is signed without audio input: the hardened runtime then refuses the microphone to the window
  it("is allowed audio input by every build's entitlements: ad hoc, staging, production and an owner's", () => {
    expect(
      ["Sylo.entitlements", "Sylo.staging.entitlements", "Sylo.production.entitlements", "Sylo.owner.entitlements"].filter((file) => !holds(file)),
    ).toEqual([]);
  });

  // breaks if the channel's signature check refuses audio input, or lets a build that lost it pass
  it("is checked in a channel's signature: the stamped staging app passes with it and is refused without it", () => {
    const out = join(scratch(), "e.plist");
    expect(run(["stamp-entitlements", join(MACOS, "Sylo.staging.entitlements"), write("p.plist", profile()), ID, out]).status).toBe(0);
    const entitlements = readFileSync(out, "utf8");
    const profilePath = write("p.plist", profile());
    expect(run(["channel-entitlements", write("s.plist", entitlements), profilePath, ID, signer()]).status).toBe(0);
    const without = entitlements.replace(new RegExp(`\\s*<key>${audioInput.replaceAll(".", "\\.")}</key>\\s*<true/>`), "");
    expect(without).not.toContain(audioInput);
    const refused = run(["channel-entitlements", write("s.plist", without), profilePath, ID, signer()]);
    expect(refused.status).toBe(1);
    expect(refused.out).toContain(audioInput);
  });
});
