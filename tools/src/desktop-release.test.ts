// biome-ignore-all lint/security/noSecrets: a made-up signature and archive address in fixtures, which only look random to the check.
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign as signWith } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assemble,
  CHANNEL_TABLE,
  channelPublicKey,
  checkHome,
  checkRelease,
  compareVersions,
  HOME_NAMES,
  HOME_SUMS,
  homeFolder,
  isNewer,
  parsePublicKey,
  parseVersion,
  promoteFiles,
  releaseFolder,
  verifyMinisign,
  withSignedSums,
} from "./desktop-release.ts";
import { macho, pe } from "./home-component.fixture.ts";
import { codeDigest, PIN_FILE, type Pin, type Program, readPin } from "./home-component.ts";

const BUILT = {
  version: "0.0.0-staging.12",
  base: "https://link.example",
  dmg: new TextEncoder().encode("the dmg"),
  archive: new TextEncoder().encode("the archive"),
  signature: "c2lnbmF0dXJl\n",
  now: new Date("2026-10-24T01:02:03.456Z"),
};

function text(body: Uint8Array | string): string {
  return typeof body === "string" ? body : new TextDecoder().decode(body);
}

describe("the release's files", () => {
  const { files } = assemble(BUILT);
  const byKey = new Map(files.map((file) => [file.key, file.body]));

  it("are the folder the link Worker reads, then current.json and the feed last", () => {
    expect(files.map((file) => file.key)).toEqual([
      "desktop/releases/0.0.0-staging.12/Sylo_0.0.0-staging.12_universal.dmg",
      "desktop/releases/0.0.0-staging.12/Sylo_0.0.0-staging.12_universal.app.tar.gz",
      "desktop/releases/0.0.0-staging.12/Sylo_0.0.0-staging.12_universal.app.tar.gz.sig",
      "desktop/releases/0.0.0-staging.12/SHA256SUMS",
      "desktop/releases/0.0.0-staging.12/release.json",
      "desktop/current.json",
      "desktop/latest.json",
    ]);
  });

  it("list the DMG as the Mac's download, with its size and SHA-256, and current.json is that manifest", () => {
    const digest = createHash("sha256").update("the dmg").digest("hex");
    expect(JSON.parse(text(byKey.get("desktop/current.json") ?? ""))).toEqual({
      version: "0.0.0-staging.12",
      downloads: { mac: { size: 7, sha256: digest } },
    });
    expect(byKey.get("desktop/current.json")).toBe(byKey.get("desktop/releases/0.0.0-staging.12/release.json"));
  });

  it("sum every file", () => {
    const sums = text(byKey.get("desktop/releases/0.0.0-staging.12/SHA256SUMS") ?? "")
      .trim()
      .split("\n");
    expect(sums).toHaveLength(3);
    const archive = createHash("sha256").update("the archive").digest("hex");
    expect(sums).toContain(`${archive}  Sylo_0.0.0-staging.12_universal.app.tar.gz`);
  });

  it("make the feed Tauri reads: one signed universal archive for both Macs, at the feed's own host", () => {
    const feed = JSON.parse(text(byKey.get("desktop/latest.json") ?? "")) as {
      version: string;
      pub_date: string;
      platforms: Record<string, { signature: string; url: string }>;
    };
    const url = "https://link.example/download/desktop/releases/0.0.0-staging.12/Sylo_0.0.0-staging.12_universal.app.tar.gz";
    expect(feed.version).toBe("0.0.0-staging.12");
    expect(feed.pub_date).toBe("2026-10-24T01:02:03Z");
    expect(feed.platforms).toEqual({ "darwin-aarch64": { signature: "c2lnbmF0dXJl", url }, "darwin-x86_64": { signature: "c2lnbmF0dXJl", url } });
  });

  it("refuse what the Worker or the updater wouldn't take", () => {
    expect(() => assemble({ ...BUILT, version: "1.2" })).toThrow(/version/);
    expect(() => assemble({ ...BUILT, version: "1.2.3-beta.1" })).toThrow(/version/);
    expect(() => assemble({ ...BUILT, base: "http://link.example" })).toThrow(/https/);
    expect(() => assemble({ ...BUILT, base: "https://link.example/download" })).toThrow(/https/);
    expect(() => assemble({ ...BUILT, base: "https://user@link.example" })).toThrow(/https/);
    expect(() => assemble({ ...BUILT, dmg: new Uint8Array() })).toThrow(/empty/);
    expect(() => assemble({ ...BUILT, signature: "two\nlines" })).toThrow(/signature/);
    expect(() => assemble({ ...BUILT, signature: "" })).toThrow(/signature/);
  });
});

describe("a release for every system", () => {
  const bytes = (value: string) => new TextEncoder().encode(value);
  const All = {
    ...BUILT,
    windows: { file: bytes("the setup"), signature: "d2luc2ln\n" },
    appimage: { file: bytes("the appimage"), signature: "YXBwc2ln\n" },
    deb: bytes("the deb"),
  };
  const { files } = assemble(All);
  const byKey = new Map(files.map((file) => [file.key, file.body]));
  const folder = "desktop/releases/0.0.0-staging.12/Sylo_0.0.0-staging.12_";

  it("hold each system's file under the names the Worker knows, the files first and the two that promote the release last", () => {
    expect(files.map((file) => file.key)).toEqual([
      `${folder}universal.dmg`,
      `${folder}universal.app.tar.gz`,
      `${folder}universal.app.tar.gz.sig`,
      `${folder}x64-setup.exe`,
      `${folder}x64-setup.exe.sig`,
      `${folder}amd64.AppImage`,
      `${folder}amd64.AppImage.sig`,
      `${folder}amd64.deb`,
      "desktop/releases/0.0.0-staging.12/SHA256SUMS",
      "desktop/releases/0.0.0-staging.12/release.json",
      "desktop/current.json",
      "desktop/latest.json",
    ]);
    expect(text(byKey.get(`${folder}x64-setup.exe.sig`) ?? "")).toBe("d2luc2ln\n");
  });

  it("list every download of the page, each with its size and SHA-256, and sum every file", () => {
    const sha = (value: string) => createHash("sha256").update(value).digest("hex");
    expect(JSON.parse(text(byKey.get("desktop/current.json") ?? ""))).toEqual({
      version: "0.0.0-staging.12",
      downloads: {
        mac: { size: 7, sha256: sha("the dmg") },
        windows: { size: 9, sha256: sha("the setup") },
        "linux-appimage": { size: 12, sha256: sha("the appimage") },
        "linux-deb": { size: 7, sha256: sha("the deb") },
      },
    });
    const sums = text(byKey.get("desktop/releases/0.0.0-staging.12/SHA256SUMS") ?? "")
      .trim()
      .split("\n");
    expect(sums).toHaveLength(8);
    expect(sums).toContain(`${sha("the setup")}  Sylo_0.0.0-staging.12_x64-setup.exe`);
    expect(sums).toContain(`${sha("the deb")}  Sylo_0.0.0-staging.12_amd64.deb`);
  });

  it("say in the manifest that Windows' setup is unsigned only when told so, and never without a setup", () => {
    const unsigned = assemble({ ...All, windowsUnsigned: true }).files;
    const manifest = (key: string) => JSON.parse(text(unsigned.find((file) => file.key === key)?.body ?? "")) as Record<string, unknown>;
    expect(manifest("desktop/releases/0.0.0-staging.12/release.json").windowsSigned).toBe(false);
    expect(manifest("desktop/current.json").windowsSigned).toBe(false);
    // Nothing else of the release differs: the same files, sums and feed, the setup's updater signature among them.
    const rest = (list: typeof files) => list.filter((file) => !file.key.endsWith(".json")).map((file) => [file.key, text(file.body)]);
    expect(rest(unsigned)).toEqual(rest(files));
    expect(unsigned.map((file) => file.key)).toEqual(files.map((file) => file.key));
    for (const told of [All, { ...All, windowsUnsigned: false }]) {
      expect(text(assemble(told).files.find((file) => file.key === "desktop/current.json")?.body ?? "")).not.toContain("windowsSigned");
    }
    expect(() => assemble({ ...BUILT, windowsUnsigned: true })).toThrow(/without Windows' setup/);
  });

  it("put Windows' setup and the AppImage in the feed (the AppImage under its bundle type alone), and never the .deb", () => {
    const feed = JSON.parse(text(byKey.get("desktop/latest.json") ?? "")) as { platforms: Record<string, { signature: string; url: string }> };
    expect(Object.keys(feed.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "linux-x86_64-appimage", "windows-x86_64", "windows-x86_64-nsis"]);
    expect(feed.platforms["windows-x86_64-nsis"]).toEqual({ signature: "d2luc2ln", url: `https://link.example/download/${folder}x64-setup.exe` });
    expect(feed.platforms["linux-x86_64-appimage"]).toEqual({ signature: "YXBwc2ln", url: `https://link.example/download/${folder}amd64.AppImage` });
    expect(JSON.stringify(feed)).not.toContain(".deb");
  });

  it("are the Mac's alone when the other systems' builds failed: nothing of them listed or offered", () => {
    const only = assemble(BUILT).files.map((file) => file.key);
    expect(only.some((key) => key.includes("setup") || key.includes("AppImage") || key.includes(".deb"))).toBe(false);
    const feed = JSON.parse(text(assemble(BUILT).files.at(-1)?.body ?? "")) as { platforms: object };
    expect(Object.keys(feed.platforms)).toEqual(["darwin-aarch64", "darwin-x86_64"]);
  });

  it("refuse a system's file that is empty or whose signature isn't one line", () => {
    expect(() => assemble({ ...All, windows: { file: new Uint8Array(), signature: "c2ln" } })).toThrow(/empty/);
    expect(() => assemble({ ...All, appimage: { file: bytes("x"), signature: "two\nlines" } })).toThrow(/signature/);
    expect(() => assemble({ ...All, deb: new Uint8Array() })).toThrow(/empty/);
  });
});

describe("which release may take the feed", () => {
  const feed = (version: string) => JSON.stringify({ version, platforms: {} });
  const order = (a: string, b: string) => compareVersions(parseVersion(a) as never, parseVersion(b) as never);

  it("orders staging builds by number, and a release after its own staging builds", () => {
    expect(order("0.0.0-staging.9", "0.0.0-staging.10")).toBe(-1);
    expect(order("0.0.0-staging.10", "0.0.0-staging.9")).toBe(1);
    expect(order("0.0.0-staging.10", "0.0.0-staging.10")).toBe(0);
    expect(order("1.2.3-staging.99", "1.2.3")).toBe(-1);
    expect(order("1.2.4", "1.2.3")).toBe(1);
    expect(order("1.10.0", "1.9.9")).toBe(1);
  });

  it("takes the feed only with a newer version, so an older run can't go back", () => {
    expect(isNewer("0.0.0-staging.13", feed("0.0.0-staging.12"))).toBe(true);
    expect(isNewer("0.0.0-staging.12", feed("0.0.0-staging.12"))).toBe(false);
    expect(isNewer("0.0.0-staging.11", feed("0.0.0-staging.12"))).toBe(false);
    expect(isNewer("0.0.0-staging.11", undefined)).toBe(true);
    expect(isNewer("0.0.0-staging.11", "not json")).toBe(true);
    expect(isNewer("nonsense", undefined)).toBe(false);
  });
});

// A minisign key made for this run with node's Ed25519, in Tauri's wrapping (base64 of minisign's own lines), and a signer that writes what
// `tauri signer sign --app-version` writes: a signature over the file's BLAKE2b-512 and a signed trusted comment naming the version. Nothing
// of it is kept; the shell tests below check real `tauri signer` output the same way.
function minisignKey(): { publicKey: string; keyId: string; sign(file: Uint8Array, version: string): string } {
  const pair = generateKeyPairSync("ed25519");
  const raw = Buffer.from(String(pair.publicKey.export({ format: "jwk" }).x), "base64url");
  const id = randomBytes(8);
  const wrap = (lines: readonly string[]): string => Buffer.from(`${lines.join("\n")}\n`).toString("base64");
  const publicKey = wrap([
    `untrusted comment: minisign public key: ${id.toString("hex").toUpperCase()}`,
    Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64"),
  ]);
  const sign = (file: Uint8Array, version: string): string => {
    const signature = signWith(null, createHash("blake2b512").update(file).digest(), pair.privateKey);
    const comment = `timestamp:1792958256\tfile:f.bin\tversion:${version}`;
    const global = signWith(null, Buffer.concat([signature, Buffer.from(comment)]), pair.privateKey);
    return wrap([
      "untrusted comment: signature from tauri secret key",
      Buffer.concat([Buffer.from("ED"), id, signature]).toString("base64"),
      `trusted comment: ${comment}`,
      global.toString("base64"),
    ]);
  };
  return { publicKey, keyId: id.toString("hex"), sign };
}
const FIXTURE = minisignKey();
const FIXTURE_KEY = FIXTURE.publicKey;
const FIXTURE_ID = FIXTURE.keyId.toUpperCase();
const FIXTURE_SIG = FIXTURE.sign(new TextEncoder().encode("hello"), "1.2.3");
// An armored block as `gpg --armor --detach-sign` frames one; its body is no signature, as releaseFolder only checks the armor.
const ARMOR = ["-----BEGIN PGP SIGNATURE-----", "", Buffer.from("not a signature").toString("base64"), "-----END PGP SIGNATURE-----", ""].join("\n");

describe("the updater's signatures", () => {
  const hello = new TextEncoder().encode("hello");

  it("hold for the file they were made over, by the key the app trusts, and say the version they are bound to", () => {
    expect(verifyMinisign(FIXTURE_KEY, hello, FIXTURE_SIG)).toEqual({ version: "1.2.3" });
    expect(parsePublicKey(FIXTURE_KEY).keyId).toBe(FIXTURE.keyId);
  });

  it("fail for another file, another key, or a trusted comment changed", () => {
    expect(() => verifyMinisign(FIXTURE_KEY, new TextEncoder().encode("hellO"), FIXTURE_SIG)).toThrow(/doesn't hold for the file/);
    const lines = Buffer.from(FIXTURE_SIG, "base64").toString("utf8").split("\n");
    const otherComment = Buffer.from([lines[0], lines[1], lines[2]?.replace("1.2.3", "9.9.9"), lines[3], ""].join("\n")).toString("base64");
    expect(() => verifyMinisign(FIXTURE_KEY, hello, otherComment)).toThrow(/trusted comment/);
    // The staging app's key, which didn't make this signature.
    const appKey = channelPublicKey("staging");
    expect(() => verifyMinisign(appKey, hello, FIXTURE_SIG)).toThrow(`signed by key ${FIXTURE_ID}, not`);
    expect(() => verifyMinisign(FIXTURE_KEY, hello, "bm90IGEgc2lnbmF0dXJl")).toThrow(/minisign/);
  });
});

/** A copy of the repo at `repo` whose apps of both channels trust `key`: its channel table, as the app's names keys. */
function trustIn(repo: string, key: string): void {
  const path = join(repo, "apps/desktop/src-tauri", CHANNEL_TABLE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `const KEY: &str =\n    "${key}";\npub const CHANNELS: [Channel; 2] = [\n    Channel { name: "staging", identifier: "x", feed: "x", key: Some(KEY) },\n    Channel { name: "production", identifier: "x", feed: "x", key: Some(KEY) },\n];\n`,
  );
}

describe("the key each channel's app trusts", () => {
  // The channel table as the reader is handed it, whatever path it asks for.
  const table = (body: string) => () => body;

  it("is read from the app's channel table, a constant or a literal", () => {
    expect(() => channelPublicKey("staging")).not.toThrow();
    const constant = `const STAGING_KEY: &str =\n    "${FIXTURE_KEY}";\nChannel { name: "staging", identifier: "a", feed: "b", key: Some(STAGING_KEY) },\n`;
    expect(channelPublicKey("staging", table(constant))).toBe(FIXTURE_KEY);
    const literal = `Channel { name: "production", identifier: "a", feed: "b", key: Some("${FIXTURE_KEY}") }`;
    expect(channelPublicKey("production", table(literal))).toBe(FIXTURE_KEY);
  });

  it("is none for a channel whose key doesn't exist yet, so nothing is published for it", () => {
    const none = `Channel { name: "production", identifier: "a", feed: "b", key: None }`;
    expect(() => channelPublicKey("production", table(none))).toThrow("the production app trusts no updater key yet");
    expect(() => channelPublicKey("staging", table(none))).toThrow("has no staging channel");
    expect(() => channelPublicKey("beta")).toThrow("no channel named 'beta'");
    const broken = `Channel { name: "staging", identifier: "a", feed: "b", key: Some("not a key") }`;
    expect(() => channelPublicKey("staging", table(broken))).toThrow();
  });
});

describe("GPG's signatures in a release", () => {
  const bytes = (value: string) => new TextEncoder().encode(value);
  const built = {
    ...BUILT,
    appimage: { file: bytes("the appimage"), signature: "YXBwc2ln\n", asc: ARMOR },
    deb: bytes("the deb"),
    debAsc: ARMOR,
  };
  const folder = "desktop/releases/0.0.0-staging.12/";

  it("sit beside the AppImage and the .deb, in the sums, and SHA256SUMS.asc goes right after SHA256SUMS", () => {
    const keys = releaseFolder(built).map((file) => file.key);
    expect(keys).toContain(`${folder}Sylo_0.0.0-staging.12_amd64.AppImage.asc`);
    expect(keys).toContain(`${folder}Sylo_0.0.0-staging.12_amd64.deb.asc`);
    const sums = text(releaseFolder(built).find((file) => file.key.endsWith("SHA256SUMS"))?.body ?? "");
    expect(sums).toContain("  Sylo_0.0.0-staging.12_amd64.deb.asc\n");
    const order = withSignedSums(keys, "0.0.0-staging.12");
    expect(order.indexOf(`${folder}SHA256SUMS.asc`)).toBe(order.indexOf(`${folder}SHA256SUMS`) + 1);
    expect(() => withSignedSums(order, "0.0.0-staging.12")).toThrow(/already/);
  });

  it("are one armored block each, and never on Windows' setup or a .deb that isn't there", () => {
    expect(() => releaseFolder({ ...built, debAsc: "not armor" })).toThrow(/armored block/);
    expect(() => releaseFolder({ ...built, windows: { file: bytes("setup"), signature: "c2ln", asc: ARMOR } })).toThrow(/Authenticode/);
    const { deb: _deb, ...withoutDeb } = built;
    expect(() => releaseFolder(withoutDeb)).toThrow(/without the \.deb/);
  });
});

describe("a release before it is promoted", () => {
  const hello = new TextEncoder().encode("hello");
  // A release folder whose updater archive is the fixture's file and signature, as a production release 1.2.3 holds it.
  function folder(): Map<string, Uint8Array | string> {
    const files = releaseFolder({ ...BUILT, version: "1.2.3", archive: hello, signature: FIXTURE_SIG });
    return new Map(files.map(({ key, body }) => [key.slice(key.lastIndexOf("/") + 1), body]));
  }
  const check = (files: Map<string, Uint8Array | string>, signedSums = false) =>
    checkRelease({ version: "1.2.3", folder: files, publicKey: FIXTURE_KEY, signedSums });

  it("holds when every file is the one its sums and manifest name, and every updater file is signed for its version", () => {
    expect(check(folder())).toEqual([]);
  });

  it("names each file that changed, a name the layout doesn't have, and a file missing", () => {
    const changed = folder();
    changed.set("Sylo_1.2.3_universal.dmg", "another dmg");
    expect(check(changed)).toEqual([
      "Sylo_1.2.3_universal.dmg's SHA-256 isn't the one SHA256SUMS lists",
      "release.json's size or SHA-256 of Sylo_1.2.3_universal.dmg isn't the file's",
    ]);
    const extra = folder();
    extra.set("index.html", "<html>");
    expect(check(extra)).toEqual(["index.html isn't a name the release layout has", "index.html isn't in SHA256SUMS"]);
    const missing = folder();
    missing.delete("Sylo_1.2.3_universal.app.tar.gz.sig");
    expect(check(missing)).toContain("SHA256SUMS lists Sylo_1.2.3_universal.app.tar.gz.sig, which the release doesn't hold");
    expect(check(missing)).toContain("Sylo_1.2.3_universal.app.tar.gz and its .sig come together");
  });

  it("refuses a signature bound to another version, by another key, and production's sums without GPG's signature once it has a Linux file", () => {
    const other = new Map(
      releaseFolder({ ...BUILT, version: "1.2.4", archive: hello, signature: FIXTURE_SIG }).map(({ key, body }) => [key.slice(key.lastIndexOf("/") + 1), body]),
    );
    expect(checkRelease({ version: "1.2.4", folder: other, publicKey: FIXTURE_KEY, signedSums: false })).toEqual([
      "Sylo_1.2.4_universal.app.tar.gz.sig is bound to version 1.2.3, not 1.2.4",
    ]);
    const appKey = channelPublicKey("staging");
    expect(checkRelease({ version: "1.2.3", folder: folder(), publicKey: appKey, signedSums: false })[0]).toContain(`signed by key ${FIXTURE_ID}`);
    const unsignedSums = "no SHA256SUMS.asc: a production release with a Linux file has its sums GPG-signed";
    const built = (more: object) => {
      const files = releaseFolder({ ...BUILT, version: "1.2.3", archive: hello, signature: FIXTURE_SIG, ...more });
      return new Map(files.map(({ key, body }) => [key.slice(key.lastIndexOf("/") + 1), body]));
    };
    // The Mac's and Windows' alone, production's release while Linux is left out of it: no GPG signature to ask for.
    expect(check(folder(), true)).toEqual([]);
    expect(check(built({ windows: { file: hello, signature: FIXTURE_SIG } }), true)).toEqual([]);
    for (const linux of [{ deb: new TextEncoder().encode("the deb") }, { appimage: { file: hello, signature: FIXTURE_SIG } }]) {
      const withLinux = built(linux);
      expect(check(withLinux, true), Object.keys(linux)[0]).toEqual([unsignedSums]);
      // Staging's sums go without GPG while its environment has no key.
      expect(check(withLinux, false), Object.keys(linux)[0]).toEqual([]);
      withLinux.set("SHA256SUMS.asc", ARMOR);
      expect(check(withLinux, true), Object.keys(linux)[0]).toEqual([]);
    }
  });

  it("is promoted by the same current.json and feed its assembly wrote", () => {
    const now = new Date("2026-10-24T01:02:03Z");
    const promoted = promoteFiles("1.2.3", "https://sylo.example", folder(), now);
    const assembled = assemble({ ...BUILT, version: "1.2.3", base: "https://sylo.example", archive: hello, signature: FIXTURE_SIG, now }).files.slice(-2);
    expect(promoted.map((file) => [file.key, text(file.body)])).toEqual(assembled.map((file) => [file.key, text(file.body)]));
  });
});

// The layout this writes is the one the link Worker serves: every key one apps/link/src/release.ts knows, and the manifest one it reads.
// Each program as the component's tests make one, the pin naming their code (the real pin's version and packages), and their packs.
const PROGRAMS: Readonly<Record<Program, Uint8Array>> = {
  "darwin-arm64": macho("the Apple Silicon runtime", "signed in CI"),
  "darwin-x64": macho("the Intel runtime", "signed in CI"),
  "windows-x64": pe("the Windows runtime", "signed in CI", 0x1234),
};
const TEST_PIN: Pin = {
  ...readPin(readFileSync(fileURLToPath(new URL(`../../${PIN_FILE}`, import.meta.url)), "utf8")),
  digests: {
    "darwin-arm64": codeDigest(PROGRAMS["darwin-arm64"], "darwin") ?? "",
    "darwin-x64": codeDigest(PROGRAMS["darwin-x64"], "darwin") ?? "",
    "windows-x64": codeDigest(PROGRAMS["windows-x64"], "windows") ?? "",
  },
};
const PACKS: Readonly<Record<Program, Uint8Array>> = {
  "darwin-arm64": gzipSync(PROGRAMS["darwin-arm64"]),
  "darwin-x64": gzipSync(PROGRAMS["darwin-x64"]),
  "windows-x64": gzipSync(PROGRAMS["windows-x64"]),
};
const MAC: readonly Program[] = ["darwin-arm64", "darwin-x64"];
/** Both groups' names, in the order they go up: the Mac's, then Windows'. */
const ALL_HOME_NAMES = [...HOME_NAMES.darwin, ...HOME_NAMES.windows];

describe("the runtime component's folder", () => {
  const key = minisignKey();
  const signed = (version: string, signer = key, ids: readonly Program[] = ["darwin-arm64", "darwin-x64", "windows-x64"]) =>
    Object.fromEntries(ids.map((id) => [id, { file: PACKS[id], signature: signer.sign(PACKS[id], version) }]));
  const byName = (files: readonly { key: string; body: Uint8Array | string }[]) =>
    new Map(files.map(({ key: name, body }) => [name.slice(name.lastIndexOf("/") + 1), body]));
  const at = (names: readonly string[]) => names.map((name) => `home/${TEST_PIN.version}/${name}`);

  it("holds each group under home/<version>/, the Mac's first, each its packs and their signatures and its sums file last", () => {
    expect(HOME_NAMES).toEqual({
      darwin: ["workerd-darwin-arm64.gz", "workerd-darwin-arm64.gz.sig", "workerd-darwin-x64.gz", "workerd-darwin-x64.gz.sig", "SHA256SUMS"],
      windows: ["workerd-windows-x64.gz", "workerd-windows-x64.gz.sig", "SHA256SUMS-windows"],
    });
    expect(HOME_SUMS).toEqual({ darwin: "SHA256SUMS", windows: "SHA256SUMS-windows" });
    const files = homeFolder(TEST_PIN.version, signed(TEST_PIN.version));
    expect(files.map((file) => file.key)).toEqual(at(ALL_HOME_NAMES));
    const lines = (body: Uint8Array | string | undefined) =>
      text(body ?? "")
        .trim()
        .split("\n");
    expect(lines(files[4]?.body).map((line) => line.slice(66))).toEqual(HOME_NAMES.darwin.slice(0, 4));
    expect(lines(files[7]?.body).map((line) => line.slice(66))).toEqual(HOME_NAMES.windows.slice(0, 2));
    // Either group alone, as a release whose other system's build failed lays it out.
    expect(homeFolder(TEST_PIN.version, signed(TEST_PIN.version, key, MAC)).map((file) => file.key)).toEqual(at(HOME_NAMES.darwin));
    expect(homeFolder(TEST_PIN.version, signed(TEST_PIN.version, key, ["windows-x64"])).map((file) => file.key)).toEqual(at(HOME_NAMES.windows));
    expect(() => homeFolder(TEST_PIN.version, signed(TEST_PIN.version, key, ["darwin-x64", "windows-x64"]))).toThrow(
      "the Mac's group is workerd-darwin-arm64.gz and workerd-darwin-x64.gz together, not workerd-darwin-x64.gz alone",
    );
    expect(() => homeFolder(TEST_PIN.version, {})).toThrow("the component has no pack");
    expect(() => homeFolder("1.2.3-staging.4", signed("1.2.3-staging.4"))).toThrow("isn't a runtime component's version");
    expect(() => homeFolder(TEST_PIN.version, { ...signed(TEST_PIN.version), "darwin-x64": { file: new Uint8Array(), signature: "c2ln" } })).toThrow(
      "isn't empty",
    );
  });

  it("holds as a home checks it: each group's sums, the channel's signatures bound to its version, the pinned code", () => {
    expect(checkHome(byName(homeFolder(TEST_PIN.version, signed(TEST_PIN.version))), TEST_PIN, key.publicKey)).toEqual([]);
    expect(checkHome(byName(homeFolder(TEST_PIN.version, signed(TEST_PIN.version, key, MAC))), TEST_PIN, key.publicKey)).toEqual([]);
    expect(checkHome(byName(homeFolder(TEST_PIN.version, signed(TEST_PIN.version, key, ["windows-x64"]))), TEST_PIN, key.publicKey)).toEqual([]);
  });

  it("names a pack changed, signed by another key or for another version, code that isn't pinned, and a file missing or unknown", () => {
    const folder = byName(homeFolder(TEST_PIN.version, signed(TEST_PIN.version)));
    const changed = new Map(folder);
    changed.set("workerd-darwin-x64.gz", gzipSync(macho("another runtime", "signed in CI")));
    const problems = checkHome(changed, TEST_PIN, key.publicKey);
    expect(problems).toContain("workerd-darwin-x64.gz's SHA-256 isn't the one SHA256SUMS lists");
    expect(problems.some((problem) => problem.startsWith("workerd-darwin-x64.gz.sig: the signature doesn't hold"))).toBe(true);
    expect(problems).toContain(`workerd-darwin-x64.gz unpacks to code that isn't the ${TEST_PIN.version} ${PIN_FILE} pins for darwin-x64`);
    expect(checkHome(folder, TEST_PIN, minisignKey().publicKey).filter((problem) => problem.endsWith("the key the app trusts"))).toHaveLength(3);
    const otherVersion = byName(homeFolder(TEST_PIN.version, signed("1.20260815.1")));
    expect(checkHome(otherVersion, TEST_PIN, key.publicKey)).toContain(`workerd-darwin-arm64.gz.sig is bound to version 1.20260815.1, not ${TEST_PIN.version}`);
    const missing = new Map(folder);
    missing.delete("workerd-darwin-arm64.gz.sig");
    missing.set("workerd", "a program");
    expect(checkHome(missing, TEST_PIN, key.publicKey)).toEqual(
      expect.arrayContaining(["workerd isn't a name the component's folder has", "the component's folder has no workerd-darwin-arm64.gz.sig"]),
    );
  });

  it("names Windows' group changed or half there, and a sums file that lists another group's file", () => {
    const folder = byName(homeFolder(TEST_PIN.version, signed(TEST_PIN.version)));
    const changed = new Map(folder);
    changed.set("workerd-windows-x64.gz", gzipSync(pe("another runtime")));
    expect(checkHome(changed, TEST_PIN, key.publicKey)).toEqual(
      expect.arrayContaining([
        "workerd-windows-x64.gz's SHA-256 isn't the one SHA256SUMS-windows lists",
        `workerd-windows-x64.gz unpacks to code that isn't the ${TEST_PIN.version} ${PIN_FILE} pins for windows-x64`,
      ]),
    );
    // A Mac's program in Windows' pack: its code isn't read as Windows'.
    const crossed = byName(
      homeFolder(TEST_PIN.version, { "windows-x64": { file: PACKS["darwin-arm64"], signature: key.sign(PACKS["darwin-arm64"], TEST_PIN.version) } }),
    );
    expect(checkHome(crossed, TEST_PIN, key.publicKey)).toEqual([
      `workerd-windows-x64.gz unpacks to code that isn't the ${TEST_PIN.version} ${PIN_FILE} pins for windows-x64`,
    ]);
    const half = new Map(folder);
    half.delete("SHA256SUMS-windows");
    expect(checkHome(half, TEST_PIN, key.publicKey)).toEqual(["the component's folder has no SHA256SUMS-windows"]);
    const listed = new Map(byName(homeFolder(TEST_PIN.version, signed(TEST_PIN.version, key, ["windows-x64"]))));
    listed.set("SHA256SUMS-windows", `${text(listed.get("SHA256SUMS-windows") ?? "")}${"0".repeat(64)}  workerd-darwin-x64.gz\n`);
    expect(checkHome(listed, TEST_PIN, key.publicKey)).toEqual([
      "SHA256SUMS-windows lists workerd-darwin-x64.gz, which isn't one of its group's files",
      "SHA256SUMS-windows lists 3 files, not its group's 2",
    ]);
    expect(checkHome(new Map(), TEST_PIN, key.publicKey)).toEqual([
      "the component's folder holds no group: SHA256SUMS or SHA256SUMS-windows and the packs it lists",
    ]);
  });
});

describe("the link Worker's layout", () => {
  it("serves every file of a release with every system and signature, and reads its manifest", async () => {
    const link = (await import(new URL("../../apps/link/src/release.ts", import.meta.url).href)) as {
      releaseFileKey(version: string, file: string): string | undefined;
      parseRelease(text: string): { version: string; files: readonly unknown[] } | undefined;
      CURRENT_KEY: string;
      FEED_KEY: string;
      isFeed(text: string): boolean;
    };
    const bytes = (value: string) => new TextEncoder().encode(value);
    const { files } = assemble({
      ...BUILT,
      windows: { file: bytes("setup"), signature: "c2ln" },
      appimage: { file: bytes("appimage"), signature: "c2ln", asc: ARMOR },
      deb: bytes("deb"),
      debAsc: ARMOR,
    });
    const folder = "desktop/releases/0.0.0-staging.12/";
    for (const { key } of files.filter((file) => file.key.startsWith(folder))) {
      expect(link.releaseFileKey("0.0.0-staging.12", key.slice(folder.length)), key).toBe(key);
    }
    expect(link.releaseFileKey("0.0.0-staging.12", "SHA256SUMS.asc")).toBe(`${folder}SHA256SUMS.asc`);
    const current = files.find((file) => file.key === link.CURRENT_KEY);
    expect(link.parseRelease(text(current?.body ?? ""))?.files).toHaveLength(4);
    // The page leaves the unsigned mark alone: the manifest reads as the same release.
    const marked = JSON.stringify({ ...(JSON.parse(text(current?.body ?? "")) as object), windowsSigned: false });
    expect(link.parseRelease(marked)).toEqual(link.parseRelease(text(current?.body ?? "")));
    expect(link.isFeed(text(files.find((file) => file.key === link.FEED_KEY)?.body ?? ""))).toBe(true);
  });

  it("offers production's release without Linux as Linux not offered yet: no dead link, no key line, nothing of it in the feed", async () => {
    const link = (await import(new URL("../../apps/link/src/release.ts", import.meta.url).href)) as {
      parseRelease(text: string): { version: string; files: readonly { download: string }[] } | undefined;
      isFeed(text: string): boolean;
      CURRENT_KEY: string;
      FEED_KEY: string;
    };
    const { downloadPage } = (await import(new URL("../../apps/link/src/download-page.ts", import.meta.url).href)) as {
      downloadPage(input: { release: unknown; system: "mac" | "windows" | "linux" | undefined; key: unknown; signedSums: boolean }): string;
    };
    const bytes = (value: string) => new TextEncoder().encode(value);
    const { files } = assemble({ ...BUILT, version: "1.4.0", base: "https://sylo.example", windows: { file: bytes("setup"), signature: "c2ln" } });
    expect(files.map((file) => file.key).join("\n")).not.toMatch(/AppImage|\.deb|\.asc|linux/i);
    const current = text(files.find((file) => file.key === link.CURRENT_KEY)?.body ?? "");
    const release = link.parseRelease(current);
    expect(release?.files.map((file) => file.download)).toEqual(["mac", "windows"]);
    const feed = text(files.find((file) => file.key === link.FEED_KEY)?.body ?? "");
    expect(link.isFeed(feed)).toBe(true);
    const platforms = Object.keys((JSON.parse(feed) as { platforms: object }).platforms).sort();
    expect(platforms).toEqual(["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "windows-x86_64-nsis"]);
    // A Linux machine is told Linux is coming, with the Mac's and Windows' under Other systems, and no address or key of a Linux file.
    const key = { armored: "", fingerprint: "148B4DB73FD0E479F590B4EC03822F162BE35B0B" };
    const onLinux = downloadPage({ release, system: "linux", key, signedSums: false });
    expect(onLinux).toContain('<h1>Sylo for Linux</h1><p class="lede">Coming soon.</p>');
    expect(onLinux).toContain("<h2>Mac</h2>");
    expect(onLinux).toContain("<h2>Windows</h2>");
    for (const system of ["mac", "windows", "linux", undefined] as const) {
      const page = downloadPage({ release, system, key, signedSums: false });
      expect(page, system).not.toMatch(/AppImage|\.deb|gpg|SHA256SUMS|<h2>Linux<\/h2>/);
    }
    expect(downloadPage({ release, system: undefined, key, signedSums: false }).match(/<h2>/g)).toHaveLength(2);
  });

  it("serves every file of the runtime component, under the version the app pins", async () => {
    const link = (await import(new URL("../../apps/link/src/release.ts", import.meta.url).href)) as {
      homeFileKey(version: string, file: string): string | undefined;
    };
    const key = minisignKey();
    const files = homeFolder(
      TEST_PIN.version,
      Object.fromEntries(Object.entries(PACKS).map(([id, file]) => [id, { file, signature: key.sign(file, TEST_PIN.version) }])),
    );
    expect(files).toHaveLength(ALL_HOME_NAMES.length);
    for (const { key: name } of files) {
      expect(link.homeFileKey(TEST_PIN.version, name.slice(name.lastIndexOf("/") + 1)), name).toBe(name);
    }
  });
});

// tools/ci/desktop-release.sh in a copy of what it reads, with a minisign key and a GPG key made for the test, the copy's apps trusting them,
// and a curl that keeps what it is sent in a folder instead of a bucket. It needs the Tauri CLI (pnpm install) and gpg, or it is skipped.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TAURI_CLI = join(ROOT, "apps/desktop/node_modules/@tauri-apps/cli/tauri.js");
const HAS_GPG = spawnSync("gpg", ["--version"]).status === 0;
const FakeCurl = `#!/usr/bin/env bash
# Keeps each upload under $STORE and answers each read from there: the 404 of a key that isn't there, or the file.
# It reads its config from standard input first, as curl does with \`--config -\`: one that exited without reading would leave the script's
# \`curl_config | curl\` to fail under pipefail whenever its printf came after the exit.
cat >/dev/null
out=""; put=""; write=""; url=""
while (($#)); do
  case "$1" in
    --output) out="$2"; shift 2 ;;
    -T) put="$2"; shift 2 ;;
    --write-out) write="$2"; shift 2 ;;
    --) url="$2"; shift 2 ;;
    *) shift ;;
  esac
done
key="\${url#"$ENDPOINT"/}"
key="\${key#*/}"
if [[ -n $put ]]; then
  mkdir -p "$(dirname "$STORE/$key")"; cp "$put" "$STORE/$key"; echo "$key" >>"$STORE/.order"; exit 0
fi
# A bucket that fails a read: $FAIL_READ names the key.
if [[ -n \${FAIL_READ:-} && $key == "$FAIL_READ" ]]; then [[ -z $write ]] || printf 500; exit 0; fi
if [[ -f $STORE/$key ]]; then
  cp "$STORE/$key" "$out"; [[ -z $write ]] || printf 200; exit 0
fi
[[ -z $write ]] || printf 404
[[ -n $write ]] || exit 22
`;

describe("tools/ci/desktop-release.sh", { timeout: 120_000 }, () => {
  let dir: string;
  let repo: string;
  let gnupg: string;
  let env: Record<string, string | undefined> = {};

  function file(name: string, body: string | Uint8Array): string {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
    return path;
  }

  function sh(...args: string[]): { status: number | null; stderr: string } {
    const result = spawnSync("bash", [join(repo, "tools/ci/desktop-release.sh"), ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(dir, "bin")}${delimiter}${process.env.PATH ?? ""}`, ENDPOINT: "https://r2.example", ...env },
    });
    return { status: result.status, stderr: result.stderr };
  }

  beforeEach(({ skip }) => {
    skip(!existsSync(TAURI_CLI), "the Tauri CLI isn't installed (pnpm install)");
    skip(!HAS_GPG, "gpg isn't installed");
    skip(process.platform === "win32", "gpg's home and the fake curl are a POSIX shell's");
    dir = mkdtempSync(join(tmpdir(), "sylo-release-"));
    repo = join(dir, "repo");
    for (const path of [
      "tools/ci/desktop-release.sh",
      "tools/src/desktop-release.ts",
      "tools/src/home-component.ts",
      "pnpm-lock.yaml",
      "apps/desktop/src-tauri/tauri.staging.json",
      "apps/desktop/src-tauri/tauri.production.json",
    ]) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), readFileSync(join(ROOT, path)));
    }
    // The copy's app pins the test's programs: the real pin's version and packages, their code.
    const pin = readFileSync(join(ROOT, PIN_FILE), "utf8");
    const real = readPin(pin);
    mkdirSync(dirname(join(repo, PIN_FILE)), { recursive: true });
    writeFileSync(
      join(repo, PIN_FILE),
      Object.entries(TEST_PIN.digests).reduce((written, [id, digest]) => written.replace(real.digests[id as Program], digest), pin),
    );
    mkdirSync(join(repo, "apps/desktop/node_modules/@tauri-apps"), { recursive: true });
    symlinkSync(join(ROOT, "apps/desktop/node_modules/@tauri-apps/cli"), join(repo, "apps/desktop/node_modules/@tauri-apps/cli"));
    // The updater's key, made for the test, whose public half the copy's apps of both channels trust.
    spawnSync("node", [TAURI_CLI, "signer", "generate", "--ci", "--password", "test-password", "--write-keys", join(dir, "updater.key")]);
    writeFileSync(join(repo, "apps/desktop/src-tauri/tauri.conf.json"), readFileSync(join(ROOT, "apps/desktop/src-tauri/tauri.conf.json")));
    trustIn(repo, readFileSync(join(dir, "updater.key.pub"), "utf8").trim());
    mkdirSync(join(repo, "apps/link/src"), { recursive: true });
    // A GPG key made for the test: its signing subkey exported as LINUX_GPG_SUBKEY is, and its public half the copy publishes.
    gnupg = mkdtempSync("/tmp/sylo-gpg-test.");
    const gpg = (...args: string[]) => spawnSync("gpg", ["--homedir", gnupg, "--batch", "--quiet", ...args], { encoding: "utf8" });
    gpg("--passphrase", "gpg-pass", "--pinentry-mode", "loopback", "--quick-gen-key", "Sylo Test <test@invalid>", "ed25519", "cert", "1d");
    const fingerprints = gpg("--with-colons", "--list-keys").stdout.match(/^fpr:+([0-9A-F]{40}):/gm) ?? [];
    const primary = fingerprints[0]?.match(/[0-9A-F]{40}/)?.[0] ?? "";
    gpg("--passphrase", "gpg-pass", "--pinentry-mode", "loopback", "--quick-add-key", primary, "ed25519", "sign", "1d");
    const sub = (gpg("--with-colons", "--list-keys", primary).stdout.match(/^fpr:+([0-9A-F]{40}):/gm) ?? [])[1]?.match(/[0-9A-F]{40}/)?.[0] ?? "";
    const armoredPublic = gpg("--armor", "--export", primary).stdout;
    const secretSub = gpg("--passphrase", "gpg-pass", "--pinentry-mode", "loopback", "--armor", "--export-secret-subkeys", `${sub}!`).stdout;
    writeFileSync(join(repo, "apps/link/src/release-key.ts"), `export const RELEASE_KEY_ARMORED = ${JSON.stringify(armoredPublic)};\n`);
    env = {
      TAURI_SIGNING_PRIVATE_KEY: readFileSync(join(dir, "updater.key"), "utf8"),
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "test-password",
      LINUX_GPG_SUBKEY: secretSub,
      LINUX_GPG_PASSPHRASE: "gpg-pass",
      LINUX_GPG_FINGERPRINT: primary,
      DESKTOP_RELEASE_ENDPOINT: "https://r2.example",
      DESKTOP_RELEASE_ACCESS_KEY_ID: "id",
      DESKTOP_RELEASE_SECRET_ACCESS_KEY: "secret",
      STORE: join(dir, "store"),
    };
    mkdirSync(join(dir, "bin"), { recursive: true });
    chmodSync(file("bin/curl", FakeCurl), 0o755);
    for (const [name, body] of [
      ["in/Sylo.dmg", "the dmg"],
      ["in/Sylo.app.tar.gz", "the archive"],
      ["in/Setup.exe", "the setup"],
      ["in/Sylo.AppImage", "the appimage"],
      ["in/Sylo.deb", "the deb"],
      ["in/home/workerd-darwin-arm64.gz", PACKS["darwin-arm64"]],
      ["in/home/workerd-darwin-x64.gz", PACKS["darwin-x64"]],
      ["in/home/workerd-windows-x64.gz", PACKS["windows-x64"]],
      ["in/mac-home/workerd-darwin-arm64.gz", PACKS["darwin-arm64"]],
      ["in/mac-home/workerd-darwin-x64.gz", PACKS["darwin-x64"]],
    ] as const) {
      file(name, body);
    }
  });
  afterEach(() => {
    if (gnupg !== undefined) {
      spawnSync("gpgconf", ["--homedir", gnupg, "--kill", "gpg-agent"]);
      rmSync(gnupg, { recursive: true, force: true });
    }
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
    env = {};
  });

  const inputs = (only = false) => [
    "--dmg",
    join(dir, "in/Sylo.dmg"),
    "--archive",
    join(dir, "in/Sylo.app.tar.gz"),
    ...(only ? [] : ["--exe", join(dir, "in/Setup.exe"), "--appimage", join(dir, "in/Sylo.AppImage"), "--deb", join(dir, "in/Sylo.deb")]),
  ];
  const stored = (key: string) => readFileSync(join(dir, "store", key), "utf8");
  const order = () => readFileSync(join(dir, "store/.order"), "utf8").trim().split("\n");

  it("signs and publishes staging's release, current.json and the feed last, and nothing again for a version that isn't newer", () => {
    const made = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "release"), ...inputs());
    expect(made.stderr).toContain("assembled");
    expect(made.status).toBe(0);
    expect(existsSync(join(dir, "release/desktop/releases/0.0.0-staging.7/SHA256SUMS.asc"))).toBe(true);
    const published = sh("publish", "staging", join(dir, "release"));
    expect(published.stderr).toContain("published 0.0.0-staging.7 to the staging channel");
    expect(published.status).toBe(0);
    expect(order().slice(-2)).toEqual(["desktop/current.json", "desktop/latest.json"]);
    const feed = JSON.parse(stored("desktop/latest.json")) as { platforms: Record<string, { url: string }> };
    expect(Object.keys(feed.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "linux-x86_64-appimage", "windows-x86_64", "windows-x86_64-nsis"]);
    expect(feed.platforms).toMatchObject({
      "darwin-aarch64": { url: `https://${STAGING_LINK_HOST}/download/desktop/releases/0.0.0-staging.7/Sylo_0.0.0-staging.7_universal.app.tar.gz` },
    });
    const again = sh("publish", "staging", join(dir, "release"));
    expect(again.stderr).toContain("is not newer than the feed live: nothing published");
    expect(order().filter((key) => key === "desktop/latest.json")).toHaveLength(1);
  });

  it("stops, publishing nothing, when the bucket fails to say which feed is live", () => {
    expect(sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "release"), ...inputs(true)).status).toBe(0);
    env.FAIL_READ = "desktop/latest.json";
    const failed = sh("publish", "staging", join(dir, "release"));
    expect(failed.stderr).toContain("sylo-desktop-staging answered HTTP 500 to desktop/latest.json");
    expect(failed.status).toBe(1);
    expect(existsSync(join(dir, "store"))).toBe(false);
  });

  it("skips GPG on staging without its key, saying so, and refuses production's with a Linux file without it", () => {
    env.LINUX_GPG_SUBKEY = undefined;
    const staging = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "staging"), ...inputs());
    expect(staging.stderr).toContain("staging has no GPG key (LINUX_GPG_SUBKEY)");
    expect(staging.status).toBe(0);
    expect(existsSync(join(dir, "staging/desktop/releases/0.0.0-staging.7/SHA256SUMS.asc"))).toBe(false);
    const production = sh("assemble", "production", "0.0.0", "--out", join(dir, "production"), ...inputs());
    expect(production.stderr).toContain("a production release is GPG-signed");
    expect(production.status).toBe(1);
    const deb = sh("assemble", "production", "0.0.0", "--out", join(dir, "deb"), ...inputs(true), "--deb", join(dir, "in/Sylo.deb"));
    expect(deb.stderr).toContain("a production release is GPG-signed");
    expect(deb.status).toBe(1);
  });

  it("publishes and promotes production's release without Linux: no Linux file, no GPG signature or key, and nothing of Linux offered", () => {
    // No GPG key in the environment, and none committed: a release without Linux needs neither.
    env.LINUX_GPG_SUBKEY = undefined;
    env.LINUX_GPG_PASSPHRASE = undefined;
    env.LINUX_GPG_FINGERPRINT = undefined;
    env.GITHUB_STEP_SUMMARY = join(dir, "summary.md");
    writeFileSync(join(repo, "apps/link/src/release-key.ts"), 'export const RELEASE_KEY_ARMORED = "";\n');
    const windows = ["--dmg", join(dir, "in/Sylo.dmg"), "--archive", join(dir, "in/Sylo.app.tar.gz"), "--exe", join(dir, "in/Setup.exe")];
    const made = sh("assemble", "production", "0.0.0", "--out", join(dir, "release"), ...windows, "--home", join(dir, "in/home"));
    expect(made.stderr).toContain("production's release 0.0.0 has no Linux file: it carries no GPG signature, and no GPG key is read");
    expect(made.status).toBe(0);
    const folder = join(dir, "release/desktop/releases/0.0.0");
    expect(readFileSync(join(dir, "release/UPLOAD_ORDER"), "utf8")).not.toMatch(/AppImage|\.deb|\.asc/);
    expect(readFileSync(join(folder, "SHA256SUMS"), "utf8")).not.toMatch(/AppImage|\.deb/);
    expect(Object.keys(JSON.parse(readFileSync(join(folder, "release.json"), "utf8")).downloads)).toEqual(["mac", "windows"]);
    const published = sh("publish", "production", join(dir, "release"));
    expect(published.status).toBe(0);
    expect(order().filter((key) => /AppImage|\.deb|\.asc/.test(key))).toEqual([]);
    const promoted = sh("promote", "production", "0.0.0");
    expect(promoted.stderr).toContain("release 0.0.0 has no Linux file and no GPG signature: nothing is checked against the published release key");
    expect(promoted.stderr).toContain("promoted 0.0.0");
    expect(promoted.status).toBe(0);
    const feed = JSON.parse(stored("desktop/latest.json")) as { platforms: object };
    expect(Object.keys(feed.platforms).sort()).toEqual(["darwin-aarch64", "darwin-x86_64", "windows-x86_64", "windows-x86_64-nsis"]);
    expect(Object.keys(JSON.parse(stored("desktop/current.json")).downloads)).toEqual(["mac", "windows"]);
    // Linux left out is no failure and no warning, in the log or the run's summary.
    expect(`${made.stderr}${published.stderr}${promoted.stderr}`).not.toMatch(/::warning::|::error::|GPG key \(LINUX_GPG_SUBKEY\)/);
    expect(existsSync(join(dir, "summary.md"))).toBe(false);
  });

  it("still refuses to promote production's release with a Linux file whose sums lost their GPG signature", () => {
    expect(sh("assemble", "production", "0.0.0", "--out", join(dir, "release"), ...inputs()).status).toBe(0);
    expect(sh("publish", "production", join(dir, "release")).status).toBe(0);
    rmSync(join(dir, "store/desktop/releases/0.0.0/SHA256SUMS.asc"));
    const refused = sh("promote", "production", "0.0.0");
    expect(refused.stderr).toContain("no SHA256SUMS.asc: a production release with a Linux file has its sums GPG-signed");
    expect(refused.status).toBe(1);
    expect(existsSync(join(dir, "store/desktop/latest.json"))).toBe(false);
  });

  it("rehearses production's release without Linux end to end: no throwaway GPG key, and promote's checks on disk pass", () => {
    env.TAURI_SIGNING_PRIVATE_KEY = undefined;
    env.LINUX_GPG_SUBKEY = undefined;
    const windows = ["--dmg", join(dir, "in/Sylo.dmg"), "--archive", join(dir, "in/Sylo.app.tar.gz"), "--exe", join(dir, "in/Setup.exe")];
    const dry = sh("assemble", "production", "0.0.0", "--out", join(dir, "dry"), ...windows, "--dry-run");
    expect(dry.status).toBe(0);
    expect(dry.stderr).not.toContain("throwaway GPG key");
    expect(sh("publish", "production", join(dir, "dry"), "--dry-run", join(dir, "bucket")).status).toBe(0);
    const pubkey = readFileSync(join(dir, "dry/DRY_RUN_UPDATER_KEY.pub"), "utf8").trim();
    const promoted = sh("promote", "production", "0.0.0", "--from", join(dir, "bucket"), "--dry-run", join(dir, "promoted"), "--pubkey", pubkey);
    expect(promoted.stderr).toContain("dry run: release 0.0.0 checked");
    expect(promoted.status).toBe(0);
    expect(Object.keys(JSON.parse(readFileSync(join(dir, "promoted/desktop/latest.json"), "utf8")).platforms)).not.toContain("linux-x86_64-appimage");
  });

  it("refuses to sign without the updater's key unless it is a dry run, which signs with throwaway keys and says so", () => {
    env.TAURI_SIGNING_PRIVATE_KEY = undefined;
    env.LINUX_GPG_SUBKEY = undefined;
    const refused = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "refused"), ...inputs());
    expect(refused.stderr).toContain("needs the updater's key in TAURI_SIGNING_PRIVATE_KEY");
    expect(refused.status).toBe(1);
    const dry = sh("assemble", "production", "0.0.0", "--out", join(dir, "dry"), ...inputs(), "--dry-run");
    expect(dry.stderr).toContain("dry run: the updater's files are signed with a throwaway key");
    expect(dry.stderr).toContain("dry run: the Linux files and SHA256SUMS are signed with a throwaway GPG key");
    expect(dry.status).toBe(0);
    const bucket = sh("publish", "production", join(dir, "dry"), "--dry-run", join(dir, "bucket"));
    expect(bucket.status).toBe(0);
    expect(existsSync(join(dir, "store"))).toBe(false);
    expect(existsSync(join(dir, "bucket/desktop/latest.json"))).toBe(false);
    const promoted = sh(
      "promote",
      "production",
      "0.0.0",
      "--from",
      join(dir, "bucket"),
      "--dry-run",
      join(dir, "promoted"),
      "--pubkey",
      readFileSync(join(dir, "dry/DRY_RUN_UPDATER_KEY.pub"), "utf8").trim(),
    );
    expect(promoted.stderr).toContain("dry run: release 0.0.0 checked");
    expect(promoted.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "promoted/desktop/latest.json"), "utf8")).version).toBe("0.0.0");
  });

  it("publishes production's files alone, never over a release already there, and promotes it only once every file checks out", () => {
    expect(sh("assemble", "production", "0.0.0", "--out", join(dir, "release"), ...inputs()).status).toBe(0);
    const published = sh("publish", "production", join(dir, "release"));
    expect(published.stderr).toContain("nothing is on offer until promote");
    expect(published.status).toBe(0);
    expect(order().some((key) => key === "desktop/latest.json" || key === "desktop/current.json")).toBe(false);
    expect(order()).toContain("desktop/releases/0.0.0/SHA256SUMS.asc");
    const twice = sh("publish", "production", join(dir, "release"));
    expect(twice.stderr).toContain("a production release never changes");
    expect(twice.status).toBe(1);
    // A file changed in the bucket after it was published: promote refuses, and writes nothing.
    const deb = join(dir, "store/desktop/releases/0.0.0/Sylo_0.0.0_amd64.deb");
    writeFileSync(deb, "another deb");
    const refused = sh("promote", "production", "0.0.0");
    expect(refused.stderr).toContain("Sylo_0.0.0_amd64.deb's SHA-256 isn't the one SHA256SUMS lists");
    expect(refused.status).toBe(1);
    expect(existsSync(join(dir, "store/desktop/latest.json"))).toBe(false);
    writeFileSync(deb, "the deb");
    const promoted = sh("promote", "production", "0.0.0");
    expect(promoted.stderr).toContain("promoted 0.0.0");
    expect(promoted.status).toBe(0);
    expect(order().slice(-2)).toEqual(["desktop/current.json", "desktop/latest.json"]);
    expect(JSON.parse(stored("desktop/latest.json")).platforms["windows-x86_64-nsis"].url).toBe(
      "https://sylo.im/download/desktop/releases/0.0.0/Sylo_0.0.0_x64-setup.exe",
    );
    expect(sh("promote", "staging", "0.0.0").stderr).toContain("promote is production's");
    expect(`${published.stderr}${promoted.stderr}${stored("desktop/current.json")}`).not.toMatch(/NOT signed|windowsSigned/);
  });

  it("says an unsigned Windows setup as a warning, in the run's summary and in the manifest, signed for the updater all the same", () => {
    env.GITHUB_STEP_SUMMARY = join(dir, "summary.md");
    const made = sh("assemble", "production", "0.0.0", "--out", join(dir, "release"), ...inputs(), "--windows-unsigned");
    expect(made.stderr).toContain("::warning::Windows' setup in production's release 0.0.0 is NOT signed");
    expect(made.status).toBe(0);
    expect(readFileSync(join(dir, "summary.md"), "utf8")).toMatch(/^> \[!WARNING\]\n> Windows' setup in production's release 0\.0\.0 is NOT signed/);
    expect(JSON.parse(readFileSync(join(dir, "release/desktop/releases/0.0.0/release.json"), "utf8")).windowsSigned).toBe(false);
    // The updater's signature is the channel's own, whatever Authenticode says: made, checked at assembly, and checked again by promote.
    expect(existsSync(join(dir, "release/desktop/releases/0.0.0/Sylo_0.0.0_x64-setup.exe.sig"))).toBe(true);
    expect(sh("publish", "production", join(dir, "release")).status).toBe(0);
    const promoted = sh("promote", "production", "0.0.0");
    expect(promoted.stderr).toContain("promoted 0.0.0");
    expect(promoted.status).toBe(0);
    expect(JSON.parse(stored("desktop/current.json")).windowsSigned).toBe(false);
    expect(JSON.parse(stored("desktop/latest.json")).platforms["windows-x86_64-nsis"].signature).not.toBe("");
    const bare = sh("assemble", "production", "0.0.1", "--out", join(dir, "bare"), ...inputs(true), "--windows-unsigned");
    expect(bare.stderr).toContain("--windows-unsigned says --exe is unsigned, and there is no --exe");
    expect(bare.status).toBe(1);
  });

  it("signs the runtime component and publishes it first, under home/<its version>/, each group only once", () => {
    const home = (name: string) => `home/${TEST_PIN.version}/${name}`;
    const made = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "release"), ...inputs(true), "--home", join(dir, "in/home"));
    expect(made.stderr).toContain(`the runtime component ${TEST_PIN.version} is laid out under home/${TEST_PIN.version}/ and holds as a home checks it`);
    expect(made.status).toBe(0);
    // A bucket that can't say whether a group is there stops the run before anything goes up.
    for (const sums of ["SHA256SUMS", "SHA256SUMS-windows"]) {
      env.FAIL_READ = home(sums);
      const failed = sh("publish", "staging", join(dir, "release"));
      expect(failed.stderr).toContain(`sylo-desktop-staging answered HTTP 500 to ${home(sums)}`);
      expect(failed.status).toBe(1);
      expect(existsSync(join(dir, "store/.order"))).toBe(false);
    }
    env.FAIL_READ = undefined;
    const published = sh("publish", "staging", join(dir, "release"));
    expect(published.stderr).toContain(`published the Mac's runtime component under home/${TEST_PIN.version}/`);
    expect(published.stderr).toContain(`published Windows' runtime component under home/${TEST_PIN.version}/`);
    expect(published.status).toBe(0);
    expect(order().slice(0, ALL_HOME_NAMES.length)).toEqual(ALL_HOME_NAMES.map(home));
    expect(order().slice(-2)).toEqual(["desktop/current.json", "desktop/latest.json"]);
    expect(readFileSync(join(dir, "store", home("workerd-darwin-x64.gz")))).toEqual(Buffer.from(PACKS["darwin-x64"]));
    expect(readFileSync(join(dir, "store", home("workerd-windows-x64.gz")))).toEqual(Buffer.from(PACKS["windows-x64"]));
    // The next release pins the same component: both groups are left as they are.
    expect(sh("assemble", "staging", "0.0.0-staging.8", "--out", join(dir, "next"), ...inputs(true), "--home", join(dir, "in/home")).status).toBe(0);
    const next = sh("publish", "staging", join(dir, "next"));
    expect(next.stderr).toContain(`the Mac's runtime component under home/${TEST_PIN.version}/ is in sylo-desktop-staging already, and is left as it is`);
    expect(next.stderr).toContain(`Windows' runtime component under home/${TEST_PIN.version}/ is in sylo-desktop-staging already, and is left as it is`);
    expect(next.status).toBe(0);
    expect(order().filter((key) => key.startsWith("home/"))).toHaveLength(ALL_HOME_NAMES.length);
    expect(order().at(-1)).toBe("desktop/latest.json");
  });

  it("publishes Windows' group into a component's folder the Mac's went up in before, leaving the Mac's as it is", () => {
    const home = (name: string) => `home/${TEST_PIN.version}/${name}`;
    expect(sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "mac"), ...inputs(true), "--home", join(dir, "in/mac-home")).status).toBe(0);
    expect(sh("publish", "staging", join(dir, "mac")).status).toBe(0);
    expect(order().filter((key) => key.startsWith("home/"))).toEqual(HOME_NAMES.darwin.map(home));
    const mac = readFileSync(join(dir, "store", home("SHA256SUMS")));
    expect(sh("assemble", "staging", "0.0.0-staging.8", "--out", join(dir, "both"), ...inputs(true), "--home", join(dir, "in/home")).status).toBe(0);
    const both = sh("publish", "staging", join(dir, "both"));
    expect(both.stderr).toContain(`the Mac's runtime component under home/${TEST_PIN.version}/ is in sylo-desktop-staging already, and is left as it is`);
    expect(both.stderr).toContain(`published Windows' runtime component under home/${TEST_PIN.version}/`);
    expect(both.status).toBe(0);
    expect(order().filter((key) => key.startsWith("home/"))).toEqual(ALL_HOME_NAMES.map(home));
    expect(readFileSync(join(dir, "store", home("SHA256SUMS")))).toEqual(mac);
  });

  it("lays the runtime component out in a dry run, signed with the throwaway key, and refuses one whose code isn't pinned", () => {
    env.TAURI_SIGNING_PRIVATE_KEY = undefined;
    env.LINUX_GPG_SUBKEY = undefined;
    const dry = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "dry"), ...inputs(true), "--home", join(dir, "in/home"), "--dry-run");
    expect(dry.status).toBe(0);
    expect(sh("publish", "staging", join(dir, "dry"), "--dry-run", join(dir, "bucket")).status).toBe(0);
    const laid = readFileSync(join(dir, "bucket/.order"), "utf8").trim().split("\n");
    expect(laid.slice(0, ALL_HOME_NAMES.length)).toEqual(ALL_HOME_NAMES.map((name) => `home/${TEST_PIN.version}/${name}`));
    expect(existsSync(join(dir, "store"))).toBe(false);
    // One Mac's pack without the other's is refused before anything is signed, and so is a folder with no pack.
    rmSync(join(dir, "in/mac-home/workerd-darwin-x64.gz"));
    const half = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "half"), ...inputs(true), "--home", join(dir, "in/mac-home"), "--dry-run");
    expect(half.stderr).toContain("holds one Mac's pack without the other's");
    expect(half.status).toBe(1);
    mkdirSync(join(dir, "in/no-home"));
    const none = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "none"), ...inputs(true), "--home", join(dir, "in/no-home"), "--dry-run");
    expect(none.stderr).toContain("no pack of the runtime component in");
    expect(none.status).toBe(1);
    file("in/home/workerd-darwin-x64.gz", gzipSync(macho("a runtime nobody pinned", "signed")));
    const refused = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "refused"), ...inputs(true), "--home", join(dir, "in/home"), "--dry-run");
    expect(refused.stderr).toContain(`workerd-darwin-x64.gz unpacks to code that isn't the ${TEST_PIN.version}`);
    expect(refused.stderr).toContain("the runtime component doesn't hold as a home checks it");
    expect(refused.status).toBe(1);
  });

  it("refuses a release signed by a key the channel's app doesn't trust", () => {
    trustIn(repo, FIXTURE_KEY);
    const refused = sh("assemble", "staging", "0.0.0-staging.7", "--out", join(dir, "release"), ...inputs(true));
    expect(refused.stderr).toContain(`not ${FIXTURE_ID}, the key the app trusts`);
    expect(refused.status).toBe(1);
  });
});
