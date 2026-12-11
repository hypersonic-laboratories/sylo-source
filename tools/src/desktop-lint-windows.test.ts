// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the tests match lines of the script, whose shell expansions look like template strings.
// biome-ignore-all lint/security/noSecrets: lines of the script and its pinned checksums' shape, which only look random to the check.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The dev gate's `desktop lint` is what catches a unix-only import or API in the host crate before main; the release's windows job is too late.
const script = readFileSync(fileURLToPath(new URL("../ci/rust.sh", import.meta.url)), "utf8");
const lint = script.slice(script.indexOf("desktop_lint() {"), script.indexOf("# The desktop app's build, once the gates passed"));

describe("desktop lint", () => {
  it("lints the host crate and its tests for Windows with the release flags, after adding the target", () => {
    expect(lint).toMatch(/rustup target add x86_64-pc-windows-msvc/);
    expect(lint).toMatch(/cargo clippy --frozen --release --target x86_64-pc-windows-msvc -p sylo-host-core --all-targets -- -D warnings/);
    expect(lint.indexOf("rustup target add")).toBeLessThan(lint.indexOf("cargo clippy --frozen --release --target x86_64-pc-windows-msvc"));
  });

  // The whole app's Windows code compiled nowhere before the release's windows job after main; llvm-mingw gives the build scripts' C and resources a
  // compiler and headers without Microsoft's SDK.
  it("lints the whole app for Windows with the release flags and llvm-mingw's compiler, pinned by checksum, where one is pinned", () => {
    const step =
      'check "windows app" denied env PATH="${mingw}:${PATH}" CC_x86_64_pc_windows_gnu=x86_64-w64-mingw32-clang AR_x86_64_pc_windows_gnu=llvm-ar \\\n' +
      '      CARGO_ENCODED_RUSTFLAGS="${flags}" cargo clippy --frozen --release --target x86_64-pc-windows-gnu --all-targets -- -D warnings\n';
    expect(lint).toContain(step);
    const setup = lint.indexOf('mingw="$(install_mingw)" || die');
    const target = lint.indexOf("rustup target add x86_64-pc-windows-gnu >/dev/null || die");
    expect(setup).toBeGreaterThan(-1);
    expect(setup).toBeLessThan(target);
    expect(target).toBeLessThan(lint.indexOf(step));
    // A failed check is recorded, and the lint stops on it with the others; only a Windows checkout skips it.
    expect(lint.indexOf(step)).toBeLessThan(lint.indexOf("stop_if_failed"));
    expect(lint.lastIndexOf("  if ! windows_host; then\n", setup)).toBeGreaterThan(-1);

    const asset = script.slice(script.indexOf("mingw_asset() {"), script.indexOf("# Downloads llvm-mingw once"));
    expect(script).toMatch(/^readonly MINGW_VERSION=\d{8}$/m);
    for (const name of ["ucrt-ubuntu-22.04-x86_64.tar.xz", "ucrt-macos-universal.tar.xz"]) {
      expect(asset).toMatch(new RegExp(`"llvm-mingw-\\$\\{MINGW_VERSION\\}-${name.replaceAll(".", "\\.")}" [0-9a-f]{64} ;;`));
    }
    const install = script.slice(script.indexOf("install_mingw() {"), script.indexOf("# Copies a tool the toolchain image holds"));
    expect(install).toContain("https://github.com/mstorsjo/llvm-mingw/releases/download/${MINGW_VERSION}/${name}");
    // Checked on every run, before anything in it runs; a mismatch removes the archive and stops.
    const checked = install.indexOf('if [[ ${actual} != "${sha}" ]]; then\n    rm -f -- "${archive:?}"\n    die "checksum mismatch: ${name}"');
    expect(checked).toBeGreaterThan(-1);
    expect(checked).toBeLessThan(install.indexOf("tar -xJf"));
    expect(checked).toBeLessThan(install.indexOf("x86_64-w64-mingw32-clang"));
    // Once a machine: the job's temp folder on a runner, the person's cache folder elsewhere, never the checkout.
    expect(install).toContain('local cache="${RUNNER_TEMP:-${XDG_CACHE_HOME:-${HOME}/.cache}/sylo}/llvm-mingw-${MINGW_VERSION}"');
  });

  // The real functions in bash, with uname, the download and the archive stood in for: only Windows skips; any other host with no pinned build stops;
  // an interrupted unpack is done again; a wrong archive is removed and stops; the lock is let go.
  // rust.sh needs bash 4.4 or later, as prepush finds it: macOS's own bash is 3.2.
  const bash = ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", "bash"].find(
    (candidate) => spawnSync(candidate, ["-c", "((BASH_VERSINFO[0] >= 5 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4)))"]).status === 0,
  );
  it.skipIf(bash === undefined)("sets llvm-mingw up once, whole, and stops where it can't", () => {
    if (bash === undefined) {
      return;
    }
    const fn = (name: string, end: string) => script.slice(script.indexOf(`${name}() {`), script.indexOf(end));
    const functions = [
      fn("windows_host", "# Prints the llvm-mingw"),
      fn("mingw_asset", "# Downloads llvm-mingw once"),
      fn("install_mingw", "# Copies a tool"),
    ].join("\n");
    const root = mkdtempSync(join(tmpdir(), "mingw-"));
    const pack = join(root, "pack");
    mkdirSync(join(pack, "llvm-mingw-1-test", "bin"), { recursive: true });
    writeFileSync(join(pack, "llvm-mingw-1-test", "bin", "x86_64-w64-mingw32-clang"), "#!/bin/sh\necho clang\n", { mode: 0o755 });
    expect(spawnSync("tar", ["-cJf", join(root, "llvm-mingw-1-test.tar.xz"), "-C", pack, "llvm-mingw-1-test"]).status).toBe(0);
    const digest = createHash("sha256")
      .update(readFileSync(join(root, "llvm-mingw-1-test.tar.xz")))
      .digest("hex");
    const run = (system: string, body: string, sha = digest) => {
      const program = [
        "set -u",
        'die() { printf "%s\\n" "$*" >&2; exit 1; }',
        "CURL_BOUNDS=(); MINGW_VERSION=1",
        functions,
        `uname() { case "$1" in -s) echo ${system.split("-")[0]} ;; -m) echo ${system.split("-")[1]} ;; esac; }`,
        // the download: the archive made above, as curl's --output would leave it
        `curl() { local out; while (($#)); do [[ $1 == --output ]] && out=$2; shift; done; cp -- ${JSON.stringify(join(root, "llvm-mingw-1-test.tar.xz"))} "$out"; }`,
        `pinned() { printf '%s %s\\n' llvm-mingw-1-test.tar.xz ${sha}; }`,
        body,
      ].join("\n");
      return spawnSync(bash, ["-c", program], { encoding: "utf8", env: { ...process.env, RUNNER_TEMP: join(root, "cache") } });
    };
    const cache = join(root, "cache", "llvm-mingw-1");
    try {
      for (const [system, windows] of [
        ["MINGW64_NT-10.0-x86_64", true],
        ["MSYS_NT-x86_64", true],
        ["Linux-x86_64", false],
        ["Darwin-arm64", false],
      ] as const) {
        expect(run(system, "windows_host").status, system).toBe(windows ? 0 : 1);
      }
      // a host with no pinned build: no asset, and the setup stops rather than skipping the check
      const unpinned = run("Linux-aarch64", 'mingw_asset; echo "[$(mingw_asset)]"; x="$(install_mingw)" || echo stopped');
      expect(unpinned.stdout).toBe("[]\nstopped\n");
      expect(unpinned.stderr).toContain("no pinned llvm-mingw for Linux aarch64");

      const once = run("Linux-x86_64", 'mingw_asset() { pinned; }; x="$(install_mingw)" && echo "$x"');
      expect(once.stdout.trim()).toBe(join(cache, "llvm-mingw-1-test", "bin"));
      expect(existsSync(join(cache, "llvm-mingw-1-test", ".whole"))).toBe(true);
      expect(existsSync(join(cache, ".lock"))).toBe(false);
      expect(readdirSync(cache).sort()).toEqual(["llvm-mingw-1-test", "llvm-mingw-1-test.tar.xz"]);

      // an unpack cut short leaves a folder without its mark, its compiler perhaps already there: unpacked again, whole; what it left aside goes
      rmSync(join(cache, "llvm-mingw-1-test", ".whole"));
      writeFileSync(join(cache, "llvm-mingw-1-test", "half"), "");
      mkdirSync(join(cache, "unpack.left"));
      expect(run("Linux-x86_64", 'mingw_asset() { pinned; }; x="$(install_mingw)" && echo ok').stdout).toBe("ok\n");
      expect(existsSync(join(cache, "llvm-mingw-1-test", "half"))).toBe(false);
      expect(existsSync(join(cache, "llvm-mingw-1-test", ".whole"))).toBe(true);
      expect(existsSync(join(cache, "unpack.left"))).toBe(false);

      // an archive that isn't the pinned one: removed, and the setup stops, with the lock let go
      const wrong = run("Linux-x86_64", 'mingw_asset() { pinned; }; x="$(install_mingw)" || echo stopped', "0".repeat(64));
      expect(wrong.stdout).toBe("stopped\n");
      expect(wrong.stderr).toContain("checksum mismatch");
      expect(existsSync(join(cache, "llvm-mingw-1-test.tar.xz"))).toBe(false);
      expect(existsSync(join(cache, ".lock"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("runs the crates' tests in release, every crate to the end and the failures again with the same flag", () => {
    const tests = script.slice(script.indexOf("desktop_lib_tests() {"), script.indexOf("desktop_lint() {"));
    const runs = tests.match(/cargo test [^\n]*/g) ?? [];
    expect(runs).toHaveLength(2);
    expect(runs.filter((run) => /--release --lib --no-fail-fast/.test(run))).toHaveLength(2);
    expect(lint).toMatch(/desktop_lib_tests "\$\{flags\}"/);
  });

  // Windows' own Python has no exec: its execvp starts the program and exits 0 at once, so a failed test would read as a pass there.
  it("starts the tests with SIGINT's default handling and exits with their code, as a child where Python has no exec", () => {
    const tests = script.slice(script.indexOf("desktop_lib_tests() {"), script.indexOf("desktop_lint() {"));
    const opens = "local -a fresh=(python3 -I -c '";
    expect(tests).toContain(opens);
    const rest = tests.slice(tests.indexOf(opens) + opens.length);
    const program = rest.slice(0, rest.indexOf("')\n"));
    expect(program).toContain("signal.signal(signal.SIGINT, signal.SIG_DFL)");
    expect(program).toContain('sys.exit(subprocess.call(sys.argv[1:])) if os.name == "nt" else os.execvp(sys.argv[1], sys.argv[1:])');
    expect(tests.match(/"\$\{fresh\[@\]\}" cargo test /g)).toHaveLength(2);
    // Run both ways here: as it is, and with os.name read as Windows' (the child branch), each exiting with the program's code.
    for (const prelude of ["", 'import subprocess, os; os.name = "nt"\n']) {
      const run = spawnSync("python3", ["-I", "-c", prelude + program, "bash", "-c", "exit 3"], { encoding: "utf8" });
      expect(run.error).toBeUndefined();
      expect(run.status).toBe(3);
    }
  });

  // A wall-clock bound holds only on a quiet machine: the suite skips the tests named for one, and a step of their own runs those alone.
  it("keeps the timed tests out of the suite and runs exactly them, one at a time, failing when none ran, in the lint and in the build", () => {
    expect(script).toContain("readonly TIMED_TESTS=::timed_\n");
    const timed = script.slice(script.indexOf("desktop_timed_tests() {"), script.indexOf("# `desktop lint`:"));
    expect(timed).toContain('"$@" -- --test-threads=1 "${TIMED_TESTS}" 2>&1 | tee "${out}" || status=$?');
    expect(timed).toContain("if ((status != 0)); then return 1; fi\n  if ((ran == 0)); then\n");
    // By name alone: `--ignored` would also run the tests left out for needing a person or a real device.
    const build = script.slice(script.indexOf("build_desktop() {"), script.indexOf('module_paths "${app}"'));
    expect(script.slice(script.indexOf("readonly TIMED_TESTS"), script.indexOf('module_paths "${app}"'))).not.toContain("--ignored");
    const suite = script.slice(script.indexOf("desktop_lib_tests() {"), script.indexOf("desktop_lint() {"));
    expect(suite).toContain('cargo test --frozen --release --lib --no-fail-fast -- --skip "${TIMED_TESTS}" 2>&1 |\n');
    const step = 'check "timed tests, one at a time" desktop_timed_tests';
    expect(lint).toContain(`  ${step} env CARGO_ENCODED_RUSTFLAGS="\${flags}" cargo test --frozen --release --lib --no-fail-fast\n`);
    expect(lint.indexOf("desktop_lib_tests")).toBeLessThan(lint.indexOf(step));
    expect(build.match(/cargo test [^\n]*/g)).toEqual([
      'cargo test --frozen --release --no-fail-fast -- --skip "${TIMED_TESTS}"',
      "cargo test --frozen --release --no-fail-fast",
    ]);
    expect(build).toContain(
      `    ${step} \\\n      denied env CARGO_ENCODED_RUSTFLAGS="\${flags}" "\${channel_env[@]}" cargo test --frozen --release --no-fail-fast\n`,
    );
  });
});
