// Your Sylo's runtime component (docs/ops/desktop-release.md, "The runtime component"): Cloudflare's workerd for each Mac and for Windows on
// x64, which a home downloads when it first needs it, signed again by us. The app pins it (apps/desktop/src-tauri/src/home/pin.rs): the version
// apps/home runs and tests on, Cloudflare's three packages by the integrity pnpm-lock.yaml checks them by, and the SHA-256 of each program's
// code. This takes the programs from those packages and nothing else, checks them against the pin, and packs them as a home downloads them;
// tools/ci/rust.sh desktop home-component signs them in between (a Mac's notarized too), and tools/ci/desktop-release.sh signs the packs for
// the channel and publishes them under download/home/<version>/. Nothing here holds a key.
//
//   node tools/src/home-component.ts version                  the pinned version
//   node tools/src/home-component.ts fetch --out <folder> [--bump] [--system darwin|windows]
//                                                             each program, or one system's (workerd-darwin-<arm64|x64>, workerd-windows-x64.exe),
//                                                             from Cloudflare's package as the lockfile names it, downloaded from the npm
//                                                             registry and refused unless its integrity is the lockfile's and the pin's; with
//                                                             --bump, the lockfile's alone, for the version apps/home moved to, to make its pin from
//   node tools/src/home-component.ts pack --from <folder> --out <folder> --system darwin|windows
//                                                             that system's signed programs, each checked against the pinned digest of its code,
//                                                             then gzipped as workerd-<program>.gz (what a home downloads), with its size
//   node tools/src/home-component.ts digest <file>            a program's code digest (below), a Mac's or Windows' by its first bytes, or why it has none
//   node tools/src/home-component.ts pin <folder>             the lines of pin.rs for the three programs in <folder>: what a workerd bump pastes in,
//                                                             after `fetch --bump` and signing the Macs' (ad hoc is enough: the digest doesn't read
//                                                             the signature; Windows' needs none)
//
// The digest of a Mac's code is the SHA-256 of the Mach-O up to its code signature, with the three sizes signing sets (the signature's own,
// and __LINKEDIT's in the file and in memory) read as zero; anything after the signature refuses it. Windows' is the SHA-256 of the PE as
// Authenticode hashes one: up to the end of its last section, less the CheckSum and the certificate table's entry, with nothing after but
// signtool's padding and the certificate table. Signing again never changes either, so each is fixed by Cloudflare's program alone, the
// same unsigned, signed ad hoc here, with our certificate in CI, or again next year. The app computes them the same way
// (src/home/component, `code_digest`), and both tests check the same vectors.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const PIN_FILE = "apps/desktop/src-tauri/src/home/pin.rs";
export const LOCKFILE = "pnpm-lock.yaml";
const REGISTRY = "https://registry.npmjs.org";

/**
 * Each program of the component: its id as the component's files name it, the system it runs on, its digest's field in pin.rs's `PIN` and
 * its package's const there, Cloudflare's package, and the program's place in that package's tarball. Cloudflare makes none for Windows on ARM.
 */
export const PROGRAMS = [
  { id: "darwin-arm64", system: "darwin", field: "arm64", pin: "ARM64", package: "@cloudflare/workerd-darwin-arm64", bin: "package/bin/workerd" },
  { id: "darwin-x64", system: "darwin", field: "x64", pin: "X64", package: "@cloudflare/workerd-darwin-64", bin: "package/bin/workerd" },
  { id: "windows-x64", system: "windows", field: "windows_x64", pin: "WINDOWS_X64", package: "@cloudflare/workerd-windows-64", bin: "package/bin/workerd.exe" },
] as const;
export type Program = (typeof PROGRAMS)[number]["id"];
export const SYSTEMS = ["darwin", "windows"] as const;
export type System = (typeof SYSTEMS)[number];

const SYSTEM_OF = Object.fromEntries(PROGRAMS.map((program) => [program.id, program.system])) as Readonly<Record<Program, System>>;
export const systemOf = (id: Program): System => SYSTEM_OF[id];
/** One system's programs, in the pin's order. */
export const programsOf = (system: System): Program[] => PROGRAMS.filter((program) => program.system === system).map((program) => program.id);

/** The program's name in a folder of them, and the file a home downloads. */
export const programName = (id: Program): string => `workerd-${id}${systemOf(id) === "windows" ? ".exe" : ""}`;
export const archiveName = (id: Program): string => `workerd-${id}.gz`;

/** The most a program or its pack may be: workerd is about 130 MB on a Mac, 95 MB on Windows, 35 MB gzipped (the app's own limits are 256 MB and 96 MB). */
const MAX_PROGRAM = 256 * 1024 * 1024;
const MAX_ARCHIVE = 96 * 1024 * 1024;

// --- the digest of a program's code ------------------------------------------------------------------------------------------------------

const MH_MAGIC_64 = 0xfeedfacf;
const LC_SEGMENT_64 = 0x19;
const LC_CODE_SIGNATURE = 0x1d;
const HEADER = 32;
const MAX_COMMANDS = 1024 * 1024;
const MAX_SIGNATURE = 16 * 1024 * 1024;
const LINKEDIT = "__LINKEDIT\0\0\0\0\0\0";

/** A little-endian number of `width` bytes (2, 4 or 8) at `at`, or undefined past the end or above 2^53. */
function numberAt(program: Uint8Array, offset: number, width: 2 | 4 | 8): number | undefined {
  if (offset + width > program.length) {
    return undefined;
  }
  const view = new DataView(program.buffer, program.byteOffset + offset, width);
  if (width === 2) {
    return view.getUint16(0, true);
  }
  const low = view.getUint32(0, true);
  const high = width === 8 ? view.getUint32(4, true) : 0;
  return high < 2 ** 21 ? high * 2 ** 32 + low : undefined;
}

/** Where a load command's numbers sit: its own place, then the two offsets the digest reads (code signature, or __LINKEDIT's file range). */
interface Found {
  readonly at: number;
  readonly offset: number;
  readonly size: number;
}

interface Commands {
  readonly end: number;
  readonly signature: Found;
  readonly linkedit: Found;
}

/** One load command at `at`, before `end`: its size, and what it is when it is one of the two the digest reads; undefined for a broken one. */
function command(program: Uint8Array, at: number, end: number): { size: number; signature?: Found; linkedit?: Found } | undefined {
  const [kind, size] = [numberAt(program, at, 4), numberAt(program, at + 4, 4)];
  if (kind === undefined || size === undefined || size < 8 || size % 8 !== 0 || at + size > end) {
    return undefined;
  }
  if (kind === LC_CODE_SIGNATURE) {
    const [offset, length] = [numberAt(program, at + 8, 4), numberAt(program, at + 12, 4)];
    return size === 16 && offset !== undefined && length !== undefined ? { size, signature: { at, offset, size: length } } : undefined;
  }
  if (kind !== LC_SEGMENT_64 || Buffer.from(program.subarray(at + 8, at + 24)).toString("latin1") !== LINKEDIT) {
    return { size };
  }
  const [offset, length] = [numberAt(program, at + 40, 8), numberAt(program, at + 48, 8)];
  return size >= 72 && offset !== undefined && length !== undefined ? { size, linkedit: { at, offset, size: length } } : undefined;
}

/** The two load commands the digest reads, each exactly once, and where the load commands end; undefined for anything else. */
function commands(program: Uint8Array): Commands | undefined {
  const [count, commandsSize] = [numberAt(program, 16, 4), numberAt(program, 20, 4)];
  if (numberAt(program, 0, 4) !== MH_MAGIC_64 || count === undefined || commandsSize === undefined || commandsSize > MAX_COMMANDS) {
    return undefined;
  }
  const end = HEADER + commandsSize;
  let [at, signature, linkedit]: [number, Found | undefined, Found | undefined] = [HEADER, undefined, undefined];
  for (let index = 0; index < count; index += 1) {
    const found = command(program, at, end);
    if (found === undefined || (found.signature && signature) || (found.linkedit && linkedit)) {
      return undefined;
    }
    signature = found.signature ?? signature;
    linkedit = found.linkedit ?? linkedit;
    at += found.size;
  }
  return signature && linkedit && end <= program.length ? { end, signature, linkedit } : undefined;
}

/** A Mac's code digest, hex; undefined for anything but one signed thin 64-bit Mach-O, signed last. */
function machoDigest(program: Uint8Array): string | undefined {
  const found = commands(program);
  if (found === undefined) {
    return undefined;
  }
  const { end, signature, linkedit } = found;
  const fits =
    signature.offset >= end &&
    signature.size <= MAX_SIGNATURE &&
    signature.offset + signature.size === program.length &&
    linkedit.offset <= signature.offset &&
    linkedit.offset + linkedit.size === program.length;
  if (!fits) {
    return undefined;
  }
  const head = Buffer.from(program.subarray(0, end));
  head.fill(0, signature.at + 12, signature.at + 16);
  head.fill(0, linkedit.at + 32, linkedit.at + 40);
  head.fill(0, linkedit.at + 48, linkedit.at + 56);
  return createHash("sha256").update(head).update(program.subarray(end, signature.offset)).digest("hex");
}

const MZ = 0x5a4d;
const PE_SIGNATURE = 0x4550;
const PE_X64 = 0x8664;
const PE32_PLUS = 0x20b;

/** What Windows' digest reads of a PE's headers: where its sections may start, its section table, and the two fields it leaves out. */
interface PeHeaders {
  /** SizeOfHeaders. */
  readonly headers: number;
  /** The section table, and its number of 40-byte entries. */
  readonly table: number;
  readonly count: number;
  /** The optional header's CheckSum, and data directory 4's entry, the certificate table's place and size. */
  readonly checksumAt: number;
  readonly certificatesAt: number;
}

/** An x64 PE32+'s headers, with a section table and a certificate table's entry inside them; undefined for anything else. */
function peHeaders(program: Uint8Array): PeHeaders | undefined {
  const u16 = (at: number) => numberAt(program, at, 2);
  const u32 = (at: number) => numberAt(program, at, 4);
  const pe = program.length < 64 || u16(0) !== MZ ? undefined : u32(0x3c);
  if (pe === undefined || pe + 24 > program.length || u32(pe) !== PE_SIGNATURE || u16(pe + 4) !== PE_X64) {
    return undefined;
  }
  // The COFF header's NumberOfSections and SizeOfOptionalHeader; the optional header starts where it ends, at pe + 24, and holds
  // NumberOfRvaAndSizes at 108, then that many data directories of 8 bytes from 112: the certificate table's, index 4, at 144.
  const [count, optionalSize, opt] = [u16(pe + 6) ?? 0, u16(pe + 20) ?? 0, pe + 24];
  const [directories, headers, table] = [u32(opt + 108), u32(opt + 60), opt + optionalSize];
  if (count < 1 || count > 96 || u16(opt) !== PE32_PLUS || directories === undefined || directories < 5 || optionalSize < 112 + 8 * directories) {
    return undefined;
  }
  if (headers === undefined || table + 40 * count > headers || headers > program.length) {
    return undefined;
  }
  return { headers, table, count, checksumAt: opt + 64, certificatesAt: opt + 144 };
}

/** Where the PE's last section ends in the file, or its headers with none; undefined when a section starts in the headers or ends past the file. */
function sectionsEnd(program: Uint8Array, { headers, table, count }: PeHeaders): number | undefined {
  let end = headers;
  for (let index = 0; index < count; index += 1) {
    // SizeOfRawData and PointerToRawData, of a section header that lies before `headers`.
    const [size, pointer] = [numberAt(program, table + 40 * index + 16, 4) ?? 0, numberAt(program, table + 40 * index + 20, 4) ?? 0];
    if (size === 0) {
      continue;
    }
    if (pointer < headers || pointer + size > program.length) {
      return undefined;
    }
    end = Math.max(end, pointer + size);
  }
  return end;
}

/**
 * Where the PE's own bytes end: at its certificate table, which starts on 8 bytes after the sections and ends the file, or at the file's end
 * when it has none; undefined for a table anywhere else.
 */
function certificatesStart(program: Uint8Array, certificatesAt: number, end: number): number | undefined {
  const [offset, size] = [numberAt(program, certificatesAt, 4) ?? 0, numberAt(program, certificatesAt + 4, 4) ?? 0];
  if (size === 0) {
    return offset === 0 ? program.length : undefined;
  }
  return offset % 8 === 0 && offset >= end && offset + size === program.length && size <= MAX_SIGNATURE ? offset : undefined;
}

/**
 * Windows' code digest, hex: the PE as Authenticode hashes it, so the same signed or not; undefined for anything but an x64 PE32+ whose
 * sections all lie after its headers and within the file, with nothing after the last but up to 7 zero bytes and the certificate table.
 */
function peDigest(program: Uint8Array): string | undefined {
  const found = peHeaders(program);
  const end = found === undefined ? undefined : sectionsEnd(program, found);
  const content = found === undefined || end === undefined ? undefined : certificatesStart(program, found.certificatesAt, end);
  if (found === undefined || end === undefined || content === undefined || content - end > 7 || program.subarray(end, content).some((byte) => byte !== 0)) {
    return undefined;
  }
  const { checksumAt, certificatesAt } = found;
  return createHash("sha256")
    .update(program.subarray(0, checksumAt))
    .update(program.subarray(checksumAt + 4, certificatesAt))
    .update(program.subarray(certificatesAt + 8, end))
    .digest("hex");
}

/** The SHA-256 (hex) of a program's code as the app reads it for that system; undefined for anything that isn't one it reads. */
export function codeDigest(program: Uint8Array, system: System): string | undefined {
  return system === "darwin" ? machoDigest(program) : peDigest(program);
}

/** The system whose kind of program this is, by its first bytes: Windows' begin with `MZ`, and anything else is read as a Mac's. */
export function systemOfBytes(program: Uint8Array): System {
  return program[0] === 0x4d && program[1] === 0x5a ? "windows" : "darwin";
}

// --- the pin ------------------------------------------------------------------------------------------------------------------------------

export interface Package {
  readonly name: string;
  readonly integrity: string;
}

export interface Pin {
  readonly version: string;
  /** Each program's code digest, hex. */
  readonly digests: Readonly<Record<Program, string>>;
  readonly packages: Readonly<Record<Program, Package>>;
}

/** The pin as pin.rs writes it: `PIN`'s version and three digests, and the three packages' consts. Throws on anything it can't read. */
export function readPin(text: string): Pin {
  const pin = text.match(/pub const PIN: Pin = Pin \{([^}]*)\};/)?.[1];
  const field = (body: string | undefined, pattern: RegExp, what: string): string => {
    const found = body?.match(pattern)?.[1];
    if (found === undefined) {
      throw new Error(`${PIN_FILE} has no ${what}`);
    }
    return found;
  };
  const version = field(pin, /\bversion: "([0-9.]+)"/, "PIN version");
  const digests = {} as Record<Program, string>;
  const packages = {} as Record<Program, Package>;
  for (const { id, field: name, pin: constant } of PROGRAMS) {
    digests[id] = field(pin, new RegExp(`\\b${name}: sha256\\("([0-9a-f]{64})"\\)`), `PIN ${name} digest`);
    const body = text.match(new RegExp(`pub const ${constant}: Package = Package \\{([^}]*)\\};`))?.[1];
    packages[id] = {
      name: field(body, /\bname: "([^"]+)"/, `${constant} name`),
      integrity: field(body, /\bintegrity: "(sha512-[A-Za-z0-9+/]+={0,2})"/, `${constant} integrity`),
    };
  }
  return { version, digests, packages };
}

export function pinLines(version: string, digests: Readonly<Record<Program, string>>, packages: Readonly<Record<Program, Package>>): string {
  return [
    "pub const PIN: Pin = Pin {",
    `    version: "${version}",`,
    ...PROGRAMS.map(({ id, field }) => `    ${field}: sha256("${digests[id]}"),`),
    "};",
    ...PROGRAMS.flatMap(({ id, pin }) => [
      `pub const ${pin}: Package = Package {`,
      `    name: "${packages[id].name}",`,
      `    integrity: "${packages[id].integrity}",`,
      "};",
    ]),
  ].join("\n");
}

// --- the lockfile -------------------------------------------------------------------------------------------------------------------------

/** The lines of one top-level section of a version 9 lockfile (`importers:`, `packages:`, `snapshots:`), without its heading. */
function section(lock: string, name: string): string[] {
  const lines = lock.split("\n");
  const start = lines.indexOf(`${name}:`);
  if (start === -1) {
    throw new Error(`${LOCKFILE} has no ${name} section`);
  }
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => /^\S/.test(line));
  return next === -1 ? rest : rest.slice(0, next);
}

/** The lines of the entry `key:` at two spaces in a section, up to the next entry. */
function entry(lines: readonly string[], key: string): string[] | undefined {
  const start = lines.findIndex((line) => line === `  ${key}:` || line === `  '${key}':`);
  if (start === -1) {
    return undefined;
  }
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((line) => /^ {2}\S/.test(line));
  return next === -1 ? rest : rest.slice(0, next);
}

/** The version an importer's dependency resolves to in a version 9 lockfile, peers included (`4.143.0(@types/node@26.6.3)`), as its snapshot is keyed. */
function importerVersion(lock: string, importer: string, name: string): string | undefined {
  const lines = entry(section(lock, "importers"), importer);
  const at = lines?.findIndex((line) => line === `      ${name}:` || line === `      '${name}':`) ?? -1;
  return at === -1 ? undefined : lines?.[at + 2]?.match(/^ {8}version: (\S+)$/)?.[1];
}

/** The version a snapshot's own dependency `name` resolves to, as that dependency's snapshot is keyed. */
function snapshotDependency(lock: string, key: string, name: string): string | undefined {
  return entry(section(lock, "snapshots"), key)
    ?.map((line) => (line.startsWith(`      ${name}: `) ? line.slice(`      ${name}: `.length) : undefined))
    .find((version) => version !== undefined);
}

/** The importers (workspace packages) that list the dependency `name`. */
export function importersOf(lock: string, name: string): string[] {
  const importers: string[] = [];
  let importer: string | undefined;
  for (const line of section(lock, "importers")) {
    importer = line.match(/^ {2}(\S+):$/)?.[1] ?? importer;
    if (importer !== undefined && (line === `      ${name}:` || line === `      '${name}':`) && !importers.includes(importer)) {
      importers.push(importer);
    }
  }
  return importers;
}

function requireVersion9(lock: string): void {
  if (!/^lockfileVersion: '9\.0'$/m.test(lock)) {
    throw new Error(`${LOCKFILE} isn't lockfile version 9.0: update this reader for the new format`);
  }
}

/** The workerd an importer's wrangler builds and runs its Worker on, as the lockfile resolves both. */
export function wranglerWorkerd(lock: string, importer: string): string {
  requireVersion9(lock);
  const wrangler = importerVersion(lock, importer, "wrangler");
  if (wrangler === undefined) {
    throw new Error(`${LOCKFILE} names no wrangler for ${importer}`);
  }
  const workerd = snapshotDependency(lock, `wrangler@${wrangler}`, "workerd");
  if (workerd === undefined) {
    throw new Error(`${LOCKFILE}'s wrangler@${wrangler} brings no workerd`);
  }
  return workerd;
}

/** The workerd version apps/home runs and tests on: the one its wrangler (a dev dependency, `src/workerd.ts`) brings. */
export function homeWorkerd(lock: string): string {
  return wranglerWorkerd(lock, "apps/home");
}

/** The workerd an importer's Workers test pool runs its tests on: the one the pool's miniflare starts, as the lockfile resolves both. */
export function poolWorkerd(lock: string, importer: string): string {
  requireVersion9(lock);
  const pool = importerVersion(lock, importer, "@cloudflare/vitest-pool-workers");
  if (pool === undefined) {
    throw new Error(`${LOCKFILE} names no @cloudflare/vitest-pool-workers for ${importer}`);
  }
  const miniflare = snapshotDependency(lock, `@cloudflare/vitest-pool-workers@${pool}`, "miniflare");
  const workerd = miniflare === undefined ? undefined : snapshotDependency(lock, `miniflare@${miniflare}`, "workerd");
  if (workerd === undefined) {
    throw new Error(`${LOCKFILE}'s @cloudflare/vitest-pool-workers@${pool} brings no workerd through its miniflare`);
  }
  return workerd;
}

/** The integrity the lockfile checks a package by, or undefined when it doesn't hold that package at that version. */
export function lockedIntegrity(lock: string, name: string, version: string): string | undefined {
  return entry(section(lock, "packages"), `${name}@${version}`)
    ?.map((line) => line.match(/^ {4}resolution: \{integrity: (sha512-[A-Za-z0-9+/]+={0,2})\}$/)?.[1])
    .find((integrity) => integrity !== undefined);
}

/** What is wrong between the pin and the lockfile: the version apps/home runs, and each package's integrity at it. */
export function pinProblems(pin: Pin, lock: string): string[] {
  const problems: string[] = [];
  const home = homeWorkerd(lock);
  if (pin.version !== home) {
    problems.push(`${PIN_FILE} pins workerd ${pin.version}, but apps/home runs and tests on ${home} (${LOCKFILE})`);
  }
  for (const { id, package: name } of PROGRAMS) {
    const { name: pinned, integrity } = pin.packages[id];
    if (pinned !== name) {
      problems.push(`${PIN_FILE} names ${pinned} for ${id}, not ${name}`);
    }
    const locked = lockedIntegrity(lock, name, pin.version);
    if (locked === undefined) {
      problems.push(`${LOCKFILE} holds no ${name}@${pin.version}`);
    } else if (locked !== integrity) {
      problems.push(`${name}@${pin.version}'s integrity in ${PIN_FILE} isn't the one ${LOCKFILE} checks it by`);
    }
  }
  return problems;
}

// --- the packages -------------------------------------------------------------------------------------------------------------------------

export function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** The npm registry's address of a package's tarball, as pnpm fetches it. */
export function tarballUrl(name: string, version: string): string {
  return `${REGISTRY}/${name}/-/${name.slice(name.indexOf("/") + 1)}-${version}.tgz`;
}

/** The files of a gzipped tar (ustar, as npm packs a package), by name. */
export function untar(tgz: Uint8Array): Map<string, Uint8Array> {
  const tar = gunzipSync(tgz, { maxOutputLength: MAX_PROGRAM + 1024 * 1024 });
  const files = new Map<string, Uint8Array>();
  const text = (from: number, length: number): string =>
    tar
      .subarray(from, from + length)
      .toString("latin1")
      .replace(/\0.*$/s, "");
  let at = 0;
  while (at + 512 <= tar.length && tar[at] !== 0) {
    const prefix = text(at + 345, 155);
    const name = prefix === "" ? text(at, 100) : `${prefix}/${text(at, 100)}`;
    const size = Number.parseInt(text(at + 124, 12).trim() || "0", 8);
    const kind = text(at + 156, 1);
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.length) {
      throw new Error("the package isn't a whole tar");
    }
    if (kind === "" || kind === "0") {
      if (files.has(name)) {
        throw new Error(`the package holds ${name} twice`);
      }
      files.set(name, tar.subarray(at + 512, at + 512 + size));
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * A program from its package's tarball, at `bin` in it, once the tarball is the one the pin and the lockfile name by integrity. Throws
 * otherwise.
 */
export function programFrom(tgz: Uint8Array, pinned: Package, version: string, bin: string): Uint8Array {
  if (integrityOf(tgz) !== pinned.integrity) {
    throw new Error(`${pinned.name}@${version}'s tarball isn't the one ${LOCKFILE} pins by integrity`);
  }
  const files = untar(tgz);
  const manifest = JSON.parse(Buffer.from(files.get("package/package.json") ?? "{}").toString("utf8")) as { name?: unknown; version?: unknown };
  if (manifest.name !== pinned.name || manifest.version !== version) {
    throw new Error(`${pinned.name}@${version}'s tarball says it is ${String(manifest.name)}@${String(manifest.version)}`);
  }
  const program = files.get(bin);
  if (program === undefined || program.length === 0 || program.length > MAX_PROGRAM) {
    throw new Error(`${pinned.name}@${version} holds no program at ${bin.replace(/^package\//, "")}`);
  }
  return program;
}

/** The pin and the lockfile as this checkout has them, checked against each other. */
export function checkedPin(read: (path: string) => string = (path) => readFileSync(join(ROOT, path), "utf8")): Pin {
  const pin = readPin(read(PIN_FILE));
  const problems = pinProblems(pin, read(LOCKFILE));
  if (problems.length > 0) {
    throw new Error(problems.join("; "));
  }
  return pin;
}

/** What a bump fetches by: the version apps/home runs now and the lockfile's packages at it, before the pin names them. */
function lockfilePin(lock: string): Pin {
  const version = homeWorkerd(lock);
  const digests = {} as Record<Program, string>;
  const packages = {} as Record<Program, Package>;
  for (const { id, package: name } of PROGRAMS) {
    const integrity = lockedIntegrity(lock, name, version);
    if (integrity === undefined) {
      throw new Error(`${LOCKFILE} holds no ${name}@${version}`);
    }
    digests[id] = "";
    packages[id] = { name, integrity };
  }
  return { version, digests, packages };
}

/** The `--system` a mode was given: one of SYSTEMS, or undefined when none was. Throws on any other. */
function systemOption(given: string | undefined): System | undefined {
  if (given !== undefined && !(SYSTEMS as readonly string[]).includes(given)) {
    throw new Error(`no system named '${given}': ${SYSTEMS.join(" or ")}`);
  }
  return given as System | undefined;
}

async function fetchCommand(args: readonly string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { out: { type: "string" }, bump: { type: "boolean", default: false }, system: { type: "string" } },
    strict: true,
  });
  if (!values.out) {
    process.stderr.write("usage: home-component.ts fetch --out FOLDER [--bump] [--system darwin|windows]\n");
    return 2;
  }
  const system = systemOption(values.system);
  const pin = values.bump ? lockfilePin(readFileSync(join(ROOT, LOCKFILE), "utf8")) : checkedPin();
  mkdirSync(values.out, { recursive: true });
  for (const { id, bin } of PROGRAMS.filter((program) => system === undefined || program.system === system)) {
    const pinned = pin.packages[id];
    const url = tarballUrl(pinned.name, pin.version);
    const response = await fetch(url, { redirect: "error" });
    if (!response.ok) {
      throw new Error(`${url} answered ${response.status}`);
    }
    const program = programFrom(new Uint8Array(await response.arrayBuffer()), pinned, pin.version, bin);
    writeFileSync(join(values.out, programName(id)), program, { mode: 0o755 });
    process.stderr.write(`${programName(id)}: ${pinned.name}@${pin.version}, its integrity the lockfile's, ${program.length} bytes\n`);
  }
  return 0;
}

/** A program as a home downloads it, checked against the pin: its pack, gzipped whole, which unpacks to exactly it. Throws otherwise. */
export function packed(program: Uint8Array, id: Program, pin: Pin): Uint8Array {
  const digest = codeDigest(program, systemOf(id));
  if (digest !== pin.digests[id]) {
    throw new Error(`${programName(id)}'s code ${digest === undefined ? "can't be read" : `is ${digest}`}, not the ${pin.digests[id]} ${PIN_FILE} pins`);
  }
  const archive = gzipSync(program, { level: 9 });
  if (archive.length > MAX_ARCHIVE || !gunzipSync(archive).equals(program)) {
    throw new Error(`${archiveName(id)} doesn't hold ${programName(id)} within ${MAX_ARCHIVE} bytes`);
  }
  return archive;
}

/** What is wrong with a pack a home would download: it must unpack to a program whose code is the pinned one. */
export function archiveProblems(archive: Uint8Array, id: Program, pin: Pin): string[] {
  let program: Buffer;
  try {
    program = gunzipSync(archive, { maxOutputLength: MAX_PROGRAM });
  } catch {
    return [`${archiveName(id)} isn't one gzipped program within ${MAX_PROGRAM} bytes`];
  }
  const digest = codeDigest(program, systemOf(id));
  return digest === pin.digests[id] ? [] : [`${archiveName(id)} unpacks to code that isn't the ${pin.version} ${PIN_FILE} pins for ${id}`];
}

function packCommand(args: readonly string[]): number {
  const { values } = parseArgs({ args, options: { from: { type: "string" }, out: { type: "string" }, system: { type: "string" } }, strict: true });
  const system = systemOption(values.system);
  if (!values.from || !values.out || system === undefined) {
    process.stderr.write("usage: home-component.ts pack --from FOLDER --out FOLDER --system darwin|windows\n");
    return 2;
  }
  const pin = checkedPin();
  mkdirSync(values.out, { recursive: true });
  for (const id of programsOf(system)) {
    const program = readFileSync(join(values.from, programName(id)));
    const archive = packed(program, id, pin);
    writeFileSync(join(values.out, archiveName(id)), archive);
    const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
    process.stderr.write(`${archiveName(id)}: workerd ${pin.version}, ${mb(archive.length)} MB (${mb(program.length)} MB unpacked)\n`);
  }
  return 0;
}

function pinCommand(args: readonly string[]): number {
  const [folder] = args;
  if (folder === undefined) {
    process.stderr.write("usage: home-component.ts pin FOLDER\n");
    return 2;
  }
  const { version, packages } = lockfilePin(readFileSync(join(ROOT, LOCKFILE), "utf8"));
  const digests = {} as Record<Program, string>;
  for (const { id, system } of PROGRAMS) {
    const digest = codeDigest(readFileSync(join(folder, programName(id))), system);
    if (digest === undefined) {
      throw new Error(
        system === "darwin" ? `${programName(id)} isn't a signed program: sign it first, ad hoc is enough` : `${programName(id)} isn't an x64 PE program`,
      );
    }
    digests[id] = digest;
  }
  process.stdout.write(`${pinLines(version, digests, packages)}\n`);
  return 0;
}

function digestCommand(args: readonly string[]): number {
  const program = args[0] === undefined ? undefined : readFileSync(args[0]);
  const digest = program === undefined ? undefined : codeDigest(program, systemOfBytes(program));
  if (digest === undefined) {
    process.stderr.write(
      "home-component: neither one signed thin 64-bit Mach-O with nothing after its signature, nor an x64 PE32+ with nothing after its certificate table\n",
    );
    return 1;
  }
  process.stdout.write(`${digest}\n`);
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const [mode, ...rest] = argv;
  switch (mode) {
    case "version":
      process.stdout.write(`${checkedPin().version}\n`);
      return 0;
    case "fetch":
      return await fetchCommand(rest);
    case "pack":
      return packCommand(rest);
    case "digest":
      return digestCommand(rest);
    case "pin":
      return pinCommand(rest);
    default:
      process.stderr.write(
        "usage: home-component.ts version | fetch --out FOLDER [--bump] [--system darwin|windows] | pack --from FOLDER --out FOLDER --system darwin|windows" +
          " | digest FILE | pin FOLDER\n",
      );
      return 2;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`home-component: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
