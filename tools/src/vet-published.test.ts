import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bashFor } from "./run-bash.ts";

// The check of the cargo-vet store against the audit sets as published asks crates.io's API for a crate's publisher, a request per crate, and ten
// jobs that started together after a Rust input changed were refused for rate (429, run 41910798013). So one job makes it, and a refusal is waited out.
const RUST_SH = fileURLToPath(new URL("../ci/rust.sh", import.meta.url));
const BASH = bashFor(process.platform, () => "");
const RATE = "ERROR   × failed to start download of https://crates.io/api/v1/crates/serde\n  ╰─▶ HTTP status client error (429 Too Many Requests)\n";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sylo-vet-published-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(path: string, text: string): string {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

function bash(script: string, env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  if (BASH === undefined) {
    throw new Error("no bash to run rust.sh with");
  }
  const result = spawnSync(BASH, ["-c", script, "bash", RUST_SH.replaceAll("\\", "/"), dir.replaceAll("\\", "/")], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs vet_published in a folder with a store, against a cargo-vet whose answers are `answers` (one per call; the last repeats), and a sleep that waits for nothing. */
function vetPublished(answers: readonly { status: number; said: string }[]): { status: number | null; stderr: string; calls: number; pauses: string[] } {
  write("tmp/.keep", "");
  write("work/supply-chain/config.toml", "store\n");
  answers.forEach((answer, index) => {
    write(`answers/${index}.status`, `${answer.status}\n`);
    write(`answers/${index}.said`, answer.said);
  });
  // The stand-in records each call and what the store held (a refused run leaves it changed), then answers as told.
  chmodSync(
    write(
      "tmp/cargo-vet",
      `#!/usr/bin/env bash
store="\${@: -1}"
n=$(ls "${dir}/calls" 2>/dev/null | wc -l | tr -d ' ')
mkdir -p "${dir}/calls"
cat "$store/config.toml" >"${dir}/calls/$n"
echo "half-written" >>"$store/config.toml"
i=$(( n < ${answers.length} ? n : ${answers.length} - 1 ))
cat "${dir}/answers/$i.said" >&2
exit "$(cat "${dir}/answers/$i.status")"
`,
    ),
    0o755,
  );
  const result = bash(`source "$1" && base="$2" && tmpdir="$2/tmp" && cd "$2/work" && sleep() { echo "$1" >>"$base/pauses"; } && vet_published`);
  const pauses = existsSync(join(dir, "pauses")) ? readFileSync(join(dir, "pauses"), "utf8").split("\n").filter(Boolean) : [];
  const calls = existsSync(join(dir, "calls")) ? readdirCount(join(dir, "calls")) : 0;
  return { status: result.status, stderr: result.stderr, calls, pauses };
}

function readdirCount(path: string): number {
  return Number(spawnSync("ls", [path], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).length);
}

describe("rust.sh vet_published", () => {
  it("passes on the first answer without waiting", ({ skip }) => {
    skip(process.platform === "win32", "the stand-in is a shell script");
    const run = vetPublished([{ status: 0, said: "Vetting Succeeded\n" }]);
    expect(run.status).toBe(0);
    expect(run.calls).toBe(1);
    expect(run.pauses).toEqual([]);
  });

  it("waits out a refusal for rate, longer each time, and vets a fresh copy of the store each try", ({ skip }) => {
    skip(process.platform === "win32", "the stand-in is a shell script");
    const run = vetPublished([
      { status: 255, said: RATE },
      { status: 255, said: RATE },
      { status: 0, said: "Vetting Succeeded\n" },
    ]);
    expect(run.status).toBe(0);
    expect(run.calls).toBe(3);
    expect(run.pauses).toEqual(["30", "60"]);
    for (const call of [0, 1, 2]) {
      expect(readFileSync(join(dir, "calls", String(call)), "utf8")).toBe("store\n");
    }
  });

  it("gives up after four tries, saying so, and fails", ({ skip }) => {
    skip(process.platform === "win32", "the stand-in is a shell script");
    const run = vetPublished([{ status: 255, said: RATE }]);
    expect(run.status).toBe(255);
    expect(run.calls).toBe(4);
    expect(run.pauses).toEqual(["30", "60", "90"]);
    expect(run.stderr).toContain("giving up");
  });

  it("fails at once on any other refusal, such as a crate no audit backs", ({ skip }) => {
    skip(process.platform === "win32", "the stand-in is a shell script");
    const run = vetPublished([{ status: 255, said: "error: There are some issues with your policy.audit-as-crates-io entries\n" }]);
    expect(run.status).toBe(255);
    expect(run.calls).toBe(1);
    expect(run.pauses).toEqual([]);
    expect(run.stderr).toContain("audit-as-crates-io");
  });
});

// Every job that builds the module runs `rust.sh gates`; the check that asks crates.io runs only where run_gates is given `published`.
describe("rust.sh run_gates", () => {
  /** run_gates with every tool stood in, given `mode`; says which checks it made. */
  function gates(mode: string): { status: number | null; ran: string[]; stderr: string } {
    const script = `
      source "$1" && root="$2" && ws=crypto && cd "$2" && tmpdir="$2/tmp" && cache="$2/cache"
      mkdir -p "$tmpdir"
      node() { if [[ $2 == cargo ]]; then echo "deps:check: every crate in $ws/Cargo.lock is on the list"; else echo "deps:check: cargo resolves only the crates $ws/Cargo.lock holds as read here"; fi; }
      cargo() { :; }
      install_deny() { :; }
      install_vet() { :; }
      reviewed_proc_macros() { :; }
      py() { :; }
      deny() { echo deny >>"$root/ran"; }
      vet() { echo vet >>"$root/ran"; }
      vet_published() { echo vet_published >>"$root/ran"; }
      vet_policy() { echo vet_policy >>"$root/ran"; }
      write_stamp() { echo stamp >>"$root/ran"; }
      run_gates ${mode}`;
    const result = bash(script);
    const ran = existsSync(join(dir, "ran")) ? readFileSync(join(dir, "ran"), "utf8").split("\n").filter(Boolean) : [];
    return { status: result.status, ran, stderr: result.stderr };
  }

  it("makes every check but the one that asks crates.io when it is not asked to", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell functions of a POSIX bash");
    const run = gates("");
    expect(run.stderr).not.toContain("error:");
    expect(run.status).toBe(0);
    expect(run.ran).toEqual(["deny", "vet", "vet_policy", "stamp"]);
  });

  it("makes that check too when asked to", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell functions of a POSIX bash");
    const run = gates("published");
    expect(run.status).toBe(0);
    expect(run.ran).toEqual(["deny", "vet", "vet_published", "vet_policy", "stamp"]);
  });

  // The modes the jobs run: only the full run, guard and the desktop app's full run are asked to; gates, which the many jobs run, is not.
  it("asks for the check in the full run, guard and the desktop app's full run, and not in gates", () => {
    const text = readFileSync(RUST_SH, "utf8");
    const calls = [...text.matchAll(/^(\s*)run_gates( published)?$/gm)].map((match) => match[2] !== undefined);
    // gates (crypto), gates (desktop) unasked; guard, the full run, the desktop app's full run asked.
    expect(calls.filter((asked) => !asked)).toHaveLength(2);
    expect(calls.filter((asked) => asked)).toHaveLength(3);
    expect(text).toMatch(/^\s+gates\)\n\s+run_gates\n/m);
    expect(text).toMatch(/^\s+guard\)\n\s+run_gates published\n/m);
    expect(text).toMatch(/^\s+""\)\n\s+run_gates published\n/m);
  });
});
