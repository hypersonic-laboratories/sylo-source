// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the tests match lines of the script, whose shell expansions look like template strings.
// biome-ignore-all lint/security/noSecrets: lines of the script and test binaries' names with their build hashes, which only look random to the check.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// The desktop tests' one second run (rust.sh's desktop_build_tests, and desktop_lib_tests in the lint) takes the failed tests' names from each test
// run's closing list. The interleaved and clean fixtures are cut from real runs' output, the job log's timestamps dropped; the others are made.
const script = readFileSync(fileURLToPath(new URL("../../ci/rust.sh", import.meta.url)), "utf8");
const fn = (name: string) => {
  const start = script.indexOf(`\n${name}() {`) + 1;
  return script.slice(start, script.indexOf("\n}\n", start) + 3);
};
const line = (pattern: RegExp) => script.match(pattern)?.[0] ?? "";
const fixture = (name: string) => fileURLToPath(new URL(`fixtures/desktop-retry/${name}`, import.meta.url)).replaceAll("\\", "/");
const LONG = "hands::driver::tests::an_attach_put_opens_on_the_connection_and_its_binary_parts_reach_the_store";
const UPDATES = "updates::tests::restart_waits_while_the_macs_hands_are_busy_and_installs_once_they_are_done";
const MAIN = "tests::loads_nothing_else";
const FAILED_ONE = "FAILED. 0 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s";
const FAILED_TWO = "FAILED. 1 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s";
const BUILD_AGAIN = "test --frozen --release --no-fail-fast -- --exact";
const LINT_AGAIN = "test --frozen --release --lib --no-fail-fast -- --exact";

// rust.sh needs bash 4.4 or later, as prepush finds it: macOS's own bash is 3.2.
const bash = ["/opt/homebrew/bin/bash", "/usr/local/bin/bash", "bash"].find(
  (candidate) => spawnSync(candidate, ["-c", "((BASH_VERSINFO[0] >= 5 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4)))"]).status === 0,
);

// A developer's machine without that bash skips the tests below; CI fails here instead, so the second run never goes untested there.
it.runIf(process.env.GITHUB_ACTIONS === "true")("finds bash 4.4 or later on CI", () => {
  expect(bash).toBeDefined();
});

describe.skipIf(bash === undefined)("the desktop tests' second run", () => {
  const prelude = [
    "set -Eeuo pipefail",
    "shopt -s inherit_errexit",
    line(/^readonly TIMED_TESTS=.*$/m),
    line(/^log\(\) \{.*\}$/m),
    fn("die"),
    line(/^denied\(\) \{.*\}$/m),
    fn("tests_failed"),
    fn("desktop_lib_tests"),
    fn("desktop_build_tests"),
  ].join("\n");
  const work = mkdtempSync(join(tmpdir(), "desktop-retry-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  // `cargo` stood in for on PATH: its first run prints the output given and exits with FIRST; its second (`--exact`) says how it was called and exits
  // with SECOND. The lint starts it through `python3 -I -c <program>`, stood in for by a script that runs the command after those three.
  const bin = join(work, "bin");
  mkdirSync(bin);
  const cargo = [
    "#!/usr/bin/env bash",
    'if [[ " $* " == *" --exact "* ]]; then',
    '  printf "second run: %s (flags %s)\\n" "$*" "${CARGO_ENCODED_RUSTFLAGS:-none}"',
    '  exit "${SECOND}"',
    "fi",
    'cat -- "${FIXTURE}"',
    'exit "${FIRST}"',
  ];
  writeFileSync(join(bin, "cargo"), `${cargo.join("\n")}\n`, { mode: 0o755 });
  writeFileSync(join(bin, "python3"), '#!/usr/bin/env bash\nshift 3\nexec "$@"\n', { mode: 0o755 });

  function parse(file: string) {
    const run = spawnSync(bash ?? "bash", ["-c", `${prelude}\ntests_failed "$1"`, "tests-failed", file], { encoding: "utf8" });
    return { status: run.status, names: run.stdout.split("\n").filter(Boolean), said: run.stderr };
  }

  // Each step as rust.sh calls it: the build's with its command, the lint's with its flags.
  const calls = {
    build: 'desktop_build_tests denied env CARGO_ENCODED_RUSTFLAGS=the-flags cargo test --frozen --release --no-fail-fast -- --skip "${TIMED_TESTS}"',
    lint: "desktop_lib_tests the-flags",
  };
  function step(file: string, first: number, second: number, call: keyof typeof calls = "build") {
    const body = ['PATH="$(cygpath -u "${BIN}" 2>/dev/null || printf %s "${BIN}"):${PATH}"', "rc=0", `${calls[call]} || rc=$?`, "echo status=$rc"].join("\n");
    const env = { ...process.env, BIN: bin, FIXTURE: file, FIRST: String(first), SECOND: String(second) };
    const run = spawnSync(bash ?? "bash", ["-c", `${prelude}\n${body}`], { encoding: "utf8", env });
    return {
      status: Number(run.stdout.match(/^status=(\d+)$/m)?.[1]),
      second: run.stdout.split("\n").filter((text) => text.startsWith("second run: ")),
      said: run.stderr,
    };
  }

  // Other tests' stderr lands in the middle of the line a test ends with; the old line match found no name in any of these, and ran nothing again.
  for (const name of ["interleaved-after.txt", "interleaved-before.txt", "interleaved-between.txt", "clean-failure.txt"]) {
    it(`reads the failed test from the closing list: ${name}`, () => {
      expect(parse(fixture(name))).toMatchObject({ status: 0, names: [LONG] });
      const passes = step(fixture(name), 101, 0);
      expect(passes.second).toEqual([`second run: ${BUILD_AGAIN} ${LONG} (flags the-flags)`]);
      expect(passes.said).toContain(`run again, alone: ${LONG}\n`);
      expect(passes.status).toBe(0);
      // failing again alone fails the step, with the second run's own code
      expect(step(fixture(name), 101, 101)).toMatchObject({ status: 101, second: [expect.any(String)] });
    });
  }

  it("gives the lint's second run the same names, with its own command and flags", () => {
    const passes = step(fixture("interleaved-before.txt"), 101, 0, "lint");
    expect(passes).toMatchObject({ status: 0, second: [`second run: ${LINT_AGAIN} ${LONG} (flags the-flags)`] });
    expect(passes.said).toContain(`run again, alone: ${LONG}\n`);
    expect(step(fixture("interleaved-before.txt"), 101, 101, "lint")).toMatchObject({ status: 101, second: [expect.any(String)] });
    expect(step(fixture("passed.txt"), 0, 0, "lint")).toMatchObject({ status: 0, second: [] });
    const crashed = step(fixture("crashed-beside-failure.txt"), 101, 0, "lint");
    expect(crashed).toMatchObject({ status: 1, second: [] });
    expect(crashed.said).toContain("stopped before its result line: none is run again");
  });

  it("reads every name of a list, past stray lines around and inside it, and runs them again together", () => {
    expect(parse(fixture("two-failed.txt"))).toMatchObject({ status: 0, names: [LONG, UPDATES] });
    const run = step(fixture("two-failed.txt"), 101, 0);
    expect(run.second).toEqual([`second run: ${BUILD_AGAIN} ${LONG} ${UPDATES} (flags the-flags)`]);
    expect(run.status).toBe(0);
  });

  it("names a test that failed in two binaries once", () => {
    expect(parse(fixture("same-name-twice.txt"))).toMatchObject({ status: 0, names: [MAIN] });
  });

  // libtest writes the line's end before `test result: ` in a write of its own, and a test's unfinished stderr line can come between them.
  it("reads a result line that stray text precedes", () => {
    expect(parse(fixture("prefixed-result.txt"))).toMatchObject({ status: 0, names: [LONG, MAIN] });
    expect(step(fixture("prefixed-result.txt"), 101, 0).second).toEqual([`second run: ${BUILD_AGAIN} ${LONG} ${MAIN} (flags the-flags)`]);
  });

  it("reads Windows line ends as well", () => {
    const crlf = join(work, "crlf.txt");
    writeFileSync(crlf, readFileSync(fixture("interleaved-after.txt"), "utf8").replaceAll("\n", "\r\n"));
    expect(parse(crlf.replaceAll("\\", "/"))).toMatchObject({ status: 0, names: [LONG] });
  });

  it("runs nothing again after a pass", () => {
    expect(step(fixture("passed.txt"), 0, 0)).toMatchObject({ status: 0, second: [] });
    // and a passed run's output holds no name to give
    expect(parse(fixture("passed.txt"))).toMatchObject({ status: 1, names: [] });
  });

  // Each failure the step can't account for fails it, saying which, above the output's last lines; nothing is run again, as running the names it
  // could read and passing on them would leave the rest out.
  const lib = "`Running unittests src/lib.rs (target/release/deps/sylo_desktop-57f021b09e8540b3)`";
  const app = "`Running unittests src/main.rs (target/release/deps/sylo_desktop-0bb18c46a1c35b40)`";
  const appOnWindows = "`Running unittests src\\main.rs (target\\release\\deps\\sylo_desktop-1cfdcebad32b980e.exe)`";
  const unaccounted = [
    ["crashed.txt", `${lib} stopped before its result line`],
    ["crashed-beside-failure.txt", `${app} stopped before its result line`],
    ["never-started.txt", `${appOnWindows} began no tests`],
    ["count-mismatch.txt", `the closing list before \`test result: ${FAILED_TWO}\` gives 1 name(s)`],
    // a doctest's name holds spaces, which a second run by name can't take
    ["doctest-failed.txt", `the closing list before \`test result: ${FAILED_ONE}\` gives 0 name(s)`],
  ] as const;
  for (const [name, why] of unaccounted) {
    it(`fails when a failure is unaccounted for: ${name}`, () => {
      const run = step(fixture(name), 101, 0);
      expect(run).toMatchObject({ status: 1, second: [] });
      expect(run.said).toContain(`the tests failed, but ${why}: none is run again. The output's last lines:\n`);
      const tail = readFileSync(fixture(name), "utf8").trimEnd().split("\n").slice(-3).join("\n");
      expect(run.said).toContain(tail);
    });
  }

  it("is where both second runs take their names", () => {
    for (const name of ["desktop_lib_tests", "desktop_build_tests"]) {
      expect(fn(name)).toContain('names="$(tests_failed "${out}")" || names=""\n  rm -f -- "${out}"\n  [[ -n ${names} ]] || return 1\n');
      expect(fn(name)).not.toContain("FAILED$");
    }
  });
});
