// The runtime component's pin (apps/desktop/src-tauri/src/home/pin.rs) against what it is pinned to: the workerd apps/home runs and tests on,
// Cloudflare's packages by the lockfile's integrity, and each program's code, the same digest the app computes; and the entitlements a Mac's
// component is signed with.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { macho, pe } from "./home-component.fixture.ts";
import {
  archiveProblems,
  checkedPin,
  codeDigest,
  homeWorkerd,
  integrityOf,
  LOCKFILE,
  lockedIntegrity,
  PIN_FILE,
  type Pin,
  PROGRAMS,
  type Program,
  packed,
  pinLines,
  pinProblems,
  programFrom,
  programName,
  programsOf,
  readPin,
  systemOfBytes,
  tarballUrl,
} from "./home-component.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

describe("the digest of a Mac's code", () => {
  const digest = (program: Uint8Array) => codeDigest(program, "darwin");

  it("is the app's, for the vector both check, and the same however the program is signed", () => {
    const ours = digest(macho("the runtime", "our signature"));
    // src/home/component/macos.rs, `a_programs_code_digest_is_the_same_however_it_is_signed`, checks the same vector.
    // biome-ignore lint/security/noSecrets: a SHA-256, the vector's digest.
    expect(ours).toBe("5ffc3cdf9eb08123bb5277ee34db71d2b872f57d6b563514cee40119868025d8");
    expect(digest(macho("the runtime", "another, much longer signature, with a certificate chain"))).toBe(ours);
    expect(digest(macho("the runtime", ""))).toBe(ours);
    expect(digest(macho("the runtimf", "our signature"))).not.toBe(ours);
  });

  it("is none for anything but one signed thin 64-bit Mach-O with nothing after its signature", () => {
    const program = Buffer.from(macho("the runtime", "our signature"));
    const changed = (at: number, value: number) => {
      const copy = Buffer.from(program);
      copy.writeUInt32LE(value, at);
      return copy;
    };
    expect(digest(Buffer.concat([program, Buffer.from([0])]))).toBeUndefined();
    expect(digest(program.subarray(0, program.length - 1))).toBeUndefined();
    expect(digest(program.subarray(0, 40))).toBeUndefined();
    expect(digest(new Uint8Array())).toBeUndefined();
    expect(digest(changed(0, 0xcafebabe))).toBeUndefined();
    expect(digest(changed(16, 1))).toBeUndefined();
    expect(digest(changed(20, 0x7fffffff))).toBeUndefined();
    expect(digest(changed(20, 72 + 16 + 16))).toBeUndefined();
    expect(digest(changed(112, 32 + 72 + 16 + 2))).toBeUndefined();
    expect(digest(changed(116, 3))).toBeUndefined();
    expect(digest(pe("the runtime"))).toBeUndefined();
  });
});

describe("the digest of Windows' code", () => {
  const digest = (program: Uint8Array) => codeDigest(program, "windows");
  // Where the fixture's optional header starts, and its certificate table's entry (data directory 4).
  const opt = 88;
  const certificates = opt + 144;

  it("is the app's, for the vectors both check, and the same signed or not", () => {
    const ours = digest(pe("the runtime"));
    // src/home/component/windows/tests.rs, `a_programs_code_digest_is_the_tools_and_the_same_however_it_is_signed`, checks the same vectors.
    // biome-ignore lint/security/noSecrets: a SHA-256, the vector's digest.
    expect(ours).toBe("bc2365105ebab713aca7280d9ca4fbac3babab7b4dd37cc611a0e103a6eb4308");
    expect(digest(pe("the runtime", "our signature", 0x1234))).toBe(ours);
    expect(digest(pe("the runtime", "another, much longer signature, with a certificate chain", 99))).toBe(ours);
    // biome-ignore lint/security/noSecrets: a SHA-256, the vector's digest.
    expect(digest(pe("the runtimf"))).toBe("70c86f5df3efb63624fd98c57786933a82a95c94cc5200f6c155de90ba53e6af");
    // Up to 7 zero bytes after the last section are signtool's padding; the code ends before them.
    expect(digest(Buffer.concat([pe("the runtime"), Buffer.alloc(7)]))).toBe(ours);
    expect(systemOfBytes(pe("the runtime"))).toBe("windows");
    expect(systemOfBytes(macho("the runtime", "our signature"))).toBe("darwin");
  });

  it("is none for anything but an x64 PE32+ with nothing after its last section but padding and the certificate table", () => {
    const unsigned = Buffer.from(pe("the runtime"));
    const signed = Buffer.from(pe("the runtime", "our signature", 0x1234));
    const changed = (program: Buffer, at: number, value: number, width: 2 | 4 = 4) => {
      const copy = Buffer.from(program);
      if (width === 2) {
        copy.writeUInt16LE(value, at);
      } else {
        copy.writeUInt32LE(value, at);
      }
      return copy;
    };
    expect(digest(unsigned)).toBeDefined();
    expect(digest(new Uint8Array())).toBeUndefined();
    expect(digest(unsigned.subarray(0, 600))).toBeUndefined();
    expect(digest(signed.subarray(0, signed.length - 1))).toBeUndefined();
    expect(digest(Buffer.concat([signed, Buffer.from([0])]))).toBeUndefined();
    expect(digest(Buffer.concat([unsigned, Buffer.alloc(8)]))).toBeUndefined();
    expect(digest(Buffer.concat([unsigned, Buffer.from([0, 0, 1])]))).toBeUndefined();
    expect(digest(changed(unsigned, 0, 0x5a4e, 2))).toBeUndefined();
    expect(digest(changed(unsigned, 64, 0))).toBeUndefined();
    expect(digest(changed(unsigned, 68, 0x14c, 2))).toBeUndefined();
    expect(digest(changed(unsigned, opt, 0x10b, 2))).toBeUndefined();
    expect(digest(changed(unsigned, 70, 0, 2))).toBeUndefined();
    expect(digest(changed(unsigned, opt + 108, 4))).toBeUndefined();
    expect(digest(changed(unsigned, certificates, 512))).toBeUndefined();
    expect(digest(macho("the runtime", "our signature"))).toBeUndefined();
    // A certificate table that doesn't start on 8 bytes: the same table after 4 zero bytes, its entry saying so.
    const table = signed.subarray(unsigned.length);
    const misaligned = Buffer.concat([unsigned, Buffer.alloc(4), table]);
    misaligned.writeUInt32LE(unsigned.length + 4, certificates);
    misaligned.writeUInt32LE(table.length, certificates + 4);
    expect(digest(misaligned)).toBeUndefined();
    const aligned = Buffer.concat([unsigned, table]);
    aligned.writeUInt32LE(unsigned.length, certificates);
    aligned.writeUInt32LE(table.length, certificates + 4);
    expect(digest(aligned)).toBe(digest(unsigned));
    // A section that starts inside the headers, or ends past the file.
    expect(digest(changed(unsigned, opt + 240 + 20, 256))).toBeUndefined();
    expect(digest(changed(unsigned, opt + 240 + 16, 1024))).toBeUndefined();
  });
});

describe("the pin", () => {
  const pin = readPin(read(PIN_FILE));
  const lock = read(LOCKFILE);

  it("is the workerd apps/home runs and tests on: wrangler's, in the lockfile and as installed", () => {
    expect(pin.version).toBe(homeWorkerd(lock));
    // apps/home/src/workerd.ts's `home`: the workerd its wrangler resolves to, as pnpm installed it.
    const home = createRequire(join(ROOT, "apps/home/package.json"));
    const workerd = createRequire(home.resolve("wrangler/package.json"))("workerd/package.json") as { version: string };
    expect(workerd.version).toBe(pin.version);
  });

  it("names Cloudflare's three packages by the integrity the lockfile checks them by", () => {
    expect(pinProblems(pin, lock)).toEqual([]);
    expect(PROGRAMS.map(({ package: name }) => name)).toEqual([
      "@cloudflare/workerd-darwin-arm64",
      "@cloudflare/workerd-darwin-64",
      "@cloudflare/workerd-windows-64",
    ]);
    for (const { id, package: name } of PROGRAMS) {
      const integrity = lockedIntegrity(lock, name, pin.version);
      expect(integrity, name).toBeDefined();
      expect(pin.packages[id]).toEqual({ name, integrity });
    }
    expect(new Set(Object.values(pin.digests)).size).toBe(PROGRAMS.length);
    expect(checkedPin().version).toBe(pin.version);
  });

  it("fails when apps/home moves to another workerd, or a package's integrity isn't the lockfile's", () => {
    const moved = lock.replaceAll(`\n      workerd: ${pin.version}\n`, "\n      workerd: 1.20990101.1\n");
    expect(moved).not.toBe(lock);
    expect(pinProblems(pin, moved)).toContain(`${PIN_FILE} pins workerd ${pin.version}, but apps/home runs and tests on 1.20990101.1 (${LOCKFILE})`);
    const other: Pin = { ...pin, packages: { ...pin.packages, "darwin-x64": { ...pin.packages["darwin-x64"], integrity: "sha512-AAAA" } } };
    expect(pinProblems(other, lock)).toEqual([
      `@cloudflare/workerd-darwin-64@${pin.version}'s integrity in ${PIN_FILE} isn't the one ${LOCKFILE} checks it by`,
    ]);
    const windows: Pin = { ...pin, packages: { ...pin.packages, "windows-x64": { name: "@cloudflare/workerd-windows-arm64", integrity: "sha512-AAAA" } } };
    expect(pinProblems(windows, lock)).toEqual([
      `${PIN_FILE} names @cloudflare/workerd-windows-arm64 for windows-x64, not @cloudflare/workerd-windows-64`,
      `@cloudflare/workerd-windows-64@${pin.version}'s integrity in ${PIN_FILE} isn't the one ${LOCKFILE} checks it by`,
    ]);
    expect(pinProblems({ ...pin, version: "1.0.0" }, lock)[0]).toContain(`apps/home runs and tests on ${pin.version}`);
  });

  it("is written back as pin.rs holds it", () => {
    const text = read(PIN_FILE);
    const lines = pinLines(pin.version, pin.digests, pin.packages);
    for (const line of lines.split("\n")) {
      expect(text).toContain(line);
    }
    expect(lines).toContain(`\n    windows_x64: sha256("${pin.digests["windows-x64"]}"),\n};\n`);
    expect(lines).toContain('pub const WINDOWS_X64: Package = Package {\n    name: "@cloudflare/workerd-windows-64",\n');
    expect(readPin(lines)).toEqual(pin);
    expect(() => readPin(lines.replace(/ {4}windows_x64: .*\n/, ""))).toThrow("has no PIN windows_x64 digest");
  });

  it("is compiled in, and a channel's build that pins none doesn't compile", () => {
    const component = read("apps/desktop/src-tauri/src/home/component.rs");
    expect(component).toContain("pub const PINNED: Option<Pin> = Some(super::pin::PIN);");
    expect(read(PIN_FILE)).toMatch(/const _: \(\) = assert!\(\s*allowed\(crate::updates::channel::compiled\(\), super::component::PINNED\.is_some\(\)\)/);
  });
});

describe("a program from its package", () => {
  // A package as npm packs one: a gzipped ustar of package/package.json and package/bin/workerd.
  function tgz(files: Readonly<Record<string, Uint8Array | string>>): Uint8Array {
    const blocks: Buffer[] = [];
    for (const [name, body] of Object.entries(files)) {
      const data = Buffer.from(body);
      const header = Buffer.alloc(512);
      header.write(name, 0, "latin1");
      header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, "latin1");
      header.write("0", 156, "latin1");
      blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
    return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
  }
  const program = macho("the runtime", "linker's signature");
  const manifest = JSON.stringify({ name: "@cloudflare/workerd-darwin-arm64", version: "1.2.3" });
  const tarball = tgz({ "package/package.json": manifest, "package/bin/workerd": program });
  const macBin = "package/bin/workerd";
  const windows = pe("the runtime");
  const windowsTarball = tgz({
    "package/package.json": JSON.stringify({ name: "@cloudflare/workerd-windows-64", version: "1.2.3" }),
    "package/bin/workerd.exe": windows,
  });

  it("is taken only from the tarball the pin names by integrity, and only as that package and version", () => {
    const pinned = { name: "@cloudflare/workerd-darwin-arm64", integrity: integrityOf(tarball) };
    expect(Buffer.from(programFrom(tarball, pinned, "1.2.3", macBin)).equals(Buffer.from(program))).toBe(true);
    expect(() => programFrom(tarball, { ...pinned, integrity: integrityOf(new Uint8Array([1])) }, "1.2.3", macBin)).toThrow("by integrity");
    expect(() => programFrom(tarball, pinned, "1.2.4", macBin)).toThrow("says it is @cloudflare/workerd-darwin-arm64@1.2.3");
    const empty = tgz({ "package/package.json": manifest });
    expect(() => programFrom(empty, { ...pinned, integrity: integrityOf(empty) }, "1.2.3", macBin)).toThrow("holds no program");
    expect(tarballUrl("@cloudflare/workerd-darwin-64", "1.20260926.1")).toBe(
      "https://registry.npmjs.org/@cloudflare/workerd-darwin-64/-/workerd-darwin-64-1.20260926.1.tgz",
    );
  });

  it("is Windows' at bin/workerd.exe and a Mac's at bin/workerd, as each package holds it, under the names a folder of programs has", () => {
    const pinned = { name: "@cloudflare/workerd-windows-64", integrity: integrityOf(windowsTarball) };
    const bin = PROGRAMS.find(({ id }) => id === "windows-x64")?.bin ?? "";
    expect(bin).toBe("package/bin/workerd.exe");
    expect(Buffer.from(programFrom(windowsTarball, pinned, "1.2.3", bin)).equals(Buffer.from(windows))).toBe(true);
    expect(() => programFrom(windowsTarball, pinned, "1.2.3", macBin)).toThrow("holds no program at bin/workerd");
    expect(PROGRAMS.filter(({ system }) => system === "darwin").map(({ bin: at }) => at)).toEqual([macBin, macBin]);
    expect(PROGRAMS.map(({ id }) => programName(id))).toEqual(["workerd-darwin-arm64", "workerd-darwin-x64", "workerd-windows-x64.exe"]);
    expect([programsOf("darwin"), programsOf("windows")]).toEqual([["darwin-arm64", "darwin-x64"], ["windows-x64"]]);
  });

  it("is packed only when its code is the pinned one, and a pack is checked the same way", () => {
    const pin: Pin = {
      ...readPin(read(PIN_FILE)),
      digests: { "darwin-arm64": codeDigest(program, "darwin") ?? "", "darwin-x64": "0".repeat(64), "windows-x64": codeDigest(windows, "windows") ?? "" },
    };
    const archive = packed(program, "darwin-arm64", pin);
    expect(archiveProblems(archive, "darwin-arm64", pin)).toEqual([]);
    expect(() => packed(macho("another runtime", ""), "darwin-arm64", pin)).toThrow("not the");
    expect(() => packed(program, "darwin-x64", pin)).toThrow("not the");
    expect(archiveProblems(archive, "darwin-x64", pin)[0]).toContain("isn't the");
    expect(archiveProblems(new Uint8Array([1, 2, 3]), "darwin-arm64", pin)[0]).toContain("isn't one gzipped program");
    // Windows' by its own digest: a signed copy packs as the unsigned one does, and neither system's program is read as the other's.
    const windowsArchive = packed(pe("the runtime", "our signature", 0x1234), "windows-x64", pin);
    expect(archiveProblems(windowsArchive, "windows-x64", pin)).toEqual([]);
    expect(archiveProblems(windowsArchive, "darwin-arm64", pin)[0]).toContain("pins for darwin-arm64");
    expect(() => packed(pe("another runtime"), "windows-x64", pin)).toThrow("not the");
    expect(() => packed(program, "windows-x64", pin)).toThrow("can't be read");
  });
});

describe("the component's entitlements", () => {
  it("are exactly what V8 needs on each Mac, as the app's check and the release's take them, and the app itself has none of them", () => {
    const keys = (arch: string) =>
      [...read(`apps/desktop/src-tauri/macos/workerd-${arch}.entitlements`).matchAll(/<key>([^<]+)<\/key>\s*<(\w+)\/>/g)].map((found) => [found[1], found[2]]);
    const jit = "com.apple.security.cs.allow-jit";
    const memory = "com.apple.security.cs.allow-unsigned-executable-memory";
    expect(keys("arm64")).toEqual([[jit, "true"]]);
    expect(keys("x64")).toEqual([
      [jit, "true"],
      [memory, "true"],
    ]);
    const component = read("apps/desktop/src-tauri/src/home/component/macos.rs");
    expect(component).toContain(`pub const JIT: &str = "${jit}";`);
    expect(component).toContain(`pub const UNSIGNED_EXECUTABLE_MEMORY: &str = "${memory}";`);
    expect(component).toContain("Arch::Arm64 => &[JIT],\n        Arch::X64 => &[JIT, UNSIGNED_EXECUTABLE_MEMORY],");
    const rust = read("tools/ci/rust.sh");
    expect(rust).toContain(`readonly HOME_COMPONENT_ENTITLEMENTS_ARM64=(${jit})\n`);
    expect(rust).toContain(`readonly HOME_COMPONENT_ENTITLEMENTS_X64=(${jit} ${memory})\n`);
    const app = read("apps/desktop/src-tauri/macos/Sylo.entitlements");
    expect(app).not.toContain(jit);
    expect(app).not.toContain(memory);
  });
});

// Cloudflare's program, as pnpm installed it beside apps/home's wrangler, or undefined where it didn't: it installs this computer's alone.
const installed = (id: Program): string | undefined => {
  try {
    const home = createRequire(join(ROOT, "apps/home/package.json"));
    const workerd = createRequire(home.resolve("wrangler/package.json"));
    const program = PROGRAMS.find((found) => found.id === id);
    const path = program === undefined ? "" : join(workerd.resolve(`${program.package}/package.json`), `../${program.bin.replace(/^package\//, "")}`);
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined;
  }
};

// Cloudflare's program for this Mac, signed again here as the component is: its code is what the pin says. Only on a Mac, where codesign
// exists; tools/ci/rust.sh desktop home-component checks both architectures' programs in CI, after the Developer ID signs them.
const HOST: Program = process.arch === "arm64" ? "darwin-arm64" : "darwin-x64";

describe.runIf(process.platform === "darwin" && installed(HOST) !== undefined)("this Mac's program", () => {
  it("signed as the component is, has the code this build pins", { timeout: 60_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "sylo-home-component-"));
    try {
      const copy = join(dir, "workerd");
      copyFileSync(installed(HOST) ?? "", copy);
      const signed = spawnSync("codesign", [
        "--force",
        "--sign",
        "-",
        "--options",
        "runtime",
        "--identifier",
        "im.sylo.workerd",
        "--entitlements",
        join(ROOT, `apps/desktop/src-tauri/macos/workerd-${HOST.slice("darwin-".length)}.entitlements`),
        copy,
      ]);
      expect(signed.status).toBe(0);
      expect(codeDigest(readFileSync(copy), "darwin")).toBe(readPin(read(PIN_FILE)).digests[HOST]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Cloudflare's program for Windows, as pnpm installed it on a Windows machine: its code is what the pin says, unsigned as Cloudflare ships it
// and with a certificate table appended and its checksum set, as signtool leaves it. tools/ci/rust.sh desktop home-component checks it in CI.
describe.runIf(installed("windows-x64") !== undefined)("Windows' program", () => {
  it("has the code this build pins, signed or not", { timeout: 60_000 }, () => {
    const program = readFileSync(installed("windows-x64") ?? "");
    const pinned = readPin(read(PIN_FILE)).digests["windows-x64"];
    expect(codeDigest(program, "windows")).toBe(pinned);
    expect(program.length % 8).toBe(0);
    const opt = program.readUInt32LE(0x3c) + 24;
    const table = Buffer.alloc(1000, "a certificate table");
    const signed = Buffer.concat([program, table]);
    signed.writeUInt32LE(0xdeadbeef, opt + 64);
    signed.writeUInt32LE(program.length, opt + 144);
    signed.writeUInt32LE(table.length, opt + 148);
    expect(codeDigest(signed, "windows")).toBe(pinned);
    expect(codeDigest(signed.subarray(0, signed.length - 1), "windows")).toBeUndefined();
  });
});
