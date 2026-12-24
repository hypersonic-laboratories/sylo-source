// biome-ignore-all lint/security/noSecrets: Kotlin, Swift and Rust source, which only looks random to the check.
// A device keeps the account's root key as a sealed record, at times the only copy on it, so a write that stops must leave the record that was there. How each
// platform does it is checked in its own tests: WholeFileTest.kt on the JVM and BlobKeychainTests.swift with `swift test`, which no CI job runs, and the Mac app's
// in keys/macos.rs, which only a Mac compiles. This holds the same rules in the sources on every run.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const MODULE = `${APP}modules/sylo-keys/`;
const DESKTOP = fileURLToPath(new URL("../../apps/desktop/src-tauri/src/keys/", import.meta.url));
const read = (path: string): string => readFileSync(`${MODULE}${path}`, "utf8");
/** A desktop key store's source without its tests. */
const desktop = (path: string): string => readFileSync(`${DESKTOP}${path}`, "utf8").split("#[cfg(test)]\nmod tests")[0] ?? "";
/** Expects `steps` in `source`, in that order. */
const inOrder = (source: string, steps: readonly string[]): void => {
  const at = steps.map((step) => source.indexOf(step));
  expect(at.every((index) => index > -1)).toBe(true);
  expect([...at].sort((left, right) => left - right)).toEqual(at);
};

describe("Android's records", () => {
  const module = read("android/src/main/java/expo/modules/sylo/keys/SyloKeysModule.kt");
  const whole = read("android/src/main/java/expo/modules/sylo/keys/WholeFile.kt");

  it("are read, written and erased through WholeFile alone, the Locked folder's sealed copy too", () => {
    expect(module).not.toMatch(/writeBytes|readBytes|writeText|OutputStream|InputStream|RandomAccessFile|renameTo|\.delete\(\)/);
    expect([...module.matchAll(/WholeFile\.(\w+)\((\w+\(\w+\))/g)].map((call) => `${call[1]} ${call[2]}`).sort()).toEqual([
      "erase blob(LOCK_BLOB)",
      "erase blob(LOCK_BLOB)",
      "erase blob(LOCK_BLOB)",
      "erase pageBlob(name)",
      "read blob(LOCK_BLOB)",
      "read pageBlob(name)",
      "sweep folder(it)",
      "write blob(LOCK_BLOB)",
      "write pageBlob(name)",
    ]);
  });

  it("are written beside the one there, put on the disk, and only then renamed over it", () => {
    inOrder(whole.slice(whole.indexOf("fun write("), whole.indexOf("fun read(")), [
      "FileOutputStream(writing)",
      "it.write(bytes)",
      "it.fd.sync()",
      "Files.move(writing.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE)",
      "syncFolder(file)",
    ]);
  });

  it("leave a stopped write under a name no caller can ask for, which goes when the module starts", () => {
    const [[, names = ""] = []] = module.matchAll(/BLOB_NAME = Regex\("(.+)"\)/g);
    const [[, writing = ""] = []] = whole.matchAll(/WRITING = "(.+)"/g);
    expect(new RegExp(names).test("sylo.vault.tag")).toBe(true);
    expect(writing).not.toBe("");
    expect(new RegExp(names).test(`sylo.vault.tag${writing}`)).toBe(false);
    expect(module).toMatch(/OnCreate \{\n\s+appContext\.reactContext\?\.let \{ WholeFile\.sweep\(folder\(it\)\) \}/);
  });
});

describe("the iPhone's records", () => {
  const module = read("ios/SyloKeysModule.swift");
  const blobs = read("ios/BlobKeychain.swift");

  it("are written by BlobKeychain alone, which changes an item where it is and deletes nothing", () => {
    expect(module).not.toMatch(/SecItemAdd|SecItemUpdate/);
    expect(module).toMatch(
      /func storeBlob\(name: String, bytes: Data\) throws \{\n {2}let status = BlobKeychain\.store\(name, bytes\)\n {2}guard status == errSecSuccess/,
    );
    expect(blobs).not.toContain("SecItemDelete");
  });

  it("have one protection, and the notification extension never gets the file that writes them", () => {
    expect(blobs.match(/kSecAttrAccessible as String: (\w+)/g)).toEqual(["kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly"]);
    const plugin = createRequire(`${APP}x.js`)(`${APP}plugins/with-sylo-notice-extension.js`) as { SOURCES: readonly string[] };
    expect(plugin.SOURCES.length).toBeGreaterThan(0);
    expect(plugin.SOURCES.filter((file) => file.endsWith("BlobKeychain.swift"))).toEqual([]);
  });
});

describe("the desktop's records", () => {
  it("on a Mac are changed where they are, and added only where there is none: nothing is deleted first", () => {
    const mac = desktop("macos.rs");
    const store = mac.slice(mac.indexOf("fn store("), mac.indexOf("fn load("));
    expect(store).toContain("self.0.keep_blob(");
    const keep = mac.slice(mac.indexOf("fn keep_blob("), mac.indexOf("/// The key under `alias` and its purpose"));
    inOrder(keep, ["update(&there, &attributes)", "changed != ERR_SEC_ITEM_NOT_FOUND", "add(&self.blob_query("]);
    expect(store + keep).not.toMatch(/SecItemDelete|erase|remove/);
  });

  it("on Windows, Linux and a development Mac are written beside the one there, put on the disk, and only then renamed over it", () => {
    const files = desktop("files.rs");
    inOrder(files.slice(files.indexOf("pub fn write("), files.indexOf("pub fn read(")), [
      "options.open(&temp)?",
      "file.write_all(bytes)?",
      "file.sync_all()?",
      "fs::rename(&temp, &path)",
      "fs::File::open(dir).and_then(|folder| folder.sync_all())",
    ]);
    for (const store of ["cng.rs", "soft.rs"]) {
      const source = desktop(store);
      expect(source.match(/fn store\(&self, name: &str, bytes: &\[u8\]\)[\s\S]+?\n {4}\}/)?.[0]).toContain("files::write(&self.0.dir, ");
      expect(source).not.toMatch(/fs::write|File::create|OpenOptions|fs::rename/);
    }
  });
});

it("the phones' are tested where they can run without a phone", () => {
  expect(existsSync(`${MODULE}android/src/test/java/expo/modules/sylo/keys/WholeFileTest.kt`)).toBe(true);
  expect(existsSync(`${MODULE}notice-extension/Tests/NoticeCoreTests/BlobKeychainTests.swift`)).toBe(true);
});
