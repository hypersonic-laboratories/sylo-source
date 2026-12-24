// Your Sylo's computer as the broker runs it (the browser-box spec, rules 160 to 166), with real processes in a folder of the test's own:
// POSIX alone, as the box is, so a Windows checkout skips it.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeBase64url } from "@sylo/protocol/base64url";
import {
  COMPUTER_PART_BYTES,
  COMPUTER_RECEIVED_MINOR,
  MAX_COMPUTER_JOB_TAIL,
  MAX_COMPUTER_OUTPUT_BYTES,
  readBoxComputerEdit,
  readBoxComputerFiles,
  readBoxComputerJobStarted,
  readBoxComputerJobs,
  readBoxComputerRun,
  readBoxComputerTaken,
} from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CallEnded, type RunningCall } from "./calls.ts";
import { Computer, orphanedProcesses, receivedBytes, runPath } from "./computer.ts";
import { HIDDEN_KEY, KEPT_FORM_BYTES, KeptStore, MAX_KEPT_PLACES } from "./kept.ts";

const POSIX = process.platform !== "win32";

let root: string;
let folder: string;
let computer: Computer;
let next = 1;

function call(op: string, args: Record<string, unknown>, options: { budgetMs?: number; cancelled?: AbortSignal; minor?: number } = {}): RunningCall {
  return {
    callId: `c${next++}`,
    op,
    args,
    deadline: Date.now() + (options.budgetMs ?? 60_000),
    cancelled: options.cancelled ?? new AbortController().signal,
    connection: 1,
    minor: options.minor ?? 21,
  };
}

/** A run of `code` in one part, or the parts the code takes; its answer read. */
async function run(language: string, code: string, seconds = 10, options: { budgetMs?: number; cancelled?: AbortSignal } = {}) {
  const bytes = Buffer.from(code);
  const parts = Math.ceil(bytes.length / COMPUTER_PART_BYTES);
  let text = "";
  for (let part = 1; part <= parts; part++) {
    const data = bytes.subarray((part - 1) * COMPUTER_PART_BYTES, part * COMPUTER_PART_BYTES).toString("base64url");
    text = await computer.call(call("computer_run", { language, seconds, part, parts, size: bytes.length, data }, options));
  }
  const answer = readBoxComputerRun(text);
  if (answer === undefined) {
    throw new Error(`not a run's answer: ${text}`);
  }
  return answer;
}

async function output(parts: number): Promise<string> {
  const pieces: Uint8Array[] = [];
  for (let part = 1; part <= parts; part++) {
    pieces.push(decodeBase64url(await computer.call(call("computer_output", { part }))) ?? new Uint8Array());
  }
  return Buffer.concat(pieces).toString("utf8");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether a killed process is gone within two seconds: an orphan stays a zombie until the system's init reaps it. */
async function gone(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 40 && alive(pid); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return !alive(pid);
}

async function ended(promise: Promise<unknown>): Promise<CallEnded> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CallEnded) {
      return error;
    }
    throw error;
  }
  throw new Error("the call answered");
}

/** The six digits the tests give the broker for its jobs' ids. */
const BOOT = "a1b2c3";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sylo-computer-test-"));
  folder = join(root, "home", "Sylo");
  mkdirSync(folder, { recursive: true });
  computer = new Computer({
    bare: true,
    folder,
    home: join(root, "home"),
    scratch: root,
    interpreters: { javascript: process.execPath, shell: "bash" },
    boot: BOOT,
  });
});

afterEach(() => {
  computer.stop();
  rmSync(root, { recursive: true, force: true });
});

/** A third of the 90 s the stopped runs would otherwise sleep. */
const STOPPED_WELL_BEFORE_THE_SLEEP_MS = 30_000;

describe.skipIf(!POSIX)("a run (rule 161)", () => {
  it("runs in ~/Sylo as written, its two outputs in one pipe in the order they were written, and answers its exit and output", async () => {
    const ran = await run("shell", "echo one; echo two >&2; echo three; printf 'kept' > made.txt; exit 3");
    expect(ran).toMatchObject({ exit: 3, stopped: false });
    expect(await output(ran.parts)).toBe("one\ntwo\nthree\n");
    expect(readFileSync(join(folder, "made.txt"), "utf8")).toBe("kept");
  });

  it("sees no environment but PATH, HOME, LANG and BROWSER, whatever the broker's holds, standard input closed", async () => {
    const ran = await run(
      "javascript",
      "import { readFileSync } from 'node:fs'; process.stdout.write(JSON.stringify([Object.keys(process.env).filter((name) => name !== '__CF_USER_TEXT_ENCODING').sort(), process.env.HOME, readFileSync(0, 'utf8')]))",
    );
    expect(ran.exit).toBe(0);
    expect(JSON.parse(await output(ran.parts))).toEqual([["BROWSER", "HOME", "LANG", "PATH"], join(root, "home"), ""]);
  });

  it("finds what the box's user installed in ~/.local/bin by its name, after the system's own programs and never in their place", async () => {
    const bin = join(root, "home", ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "sylo-installed"), "#!/bin/sh\necho installed\n", { mode: 0o755 });
    writeFileSync(join(bin, "sh"), "#!/bin/sh\necho shadowed\n", { mode: 0o755 });
    const ran = await run("shell", 'echo "$PATH"; sylo-installed; command -v sh');
    expect(ran.exit).toBe(0);
    const [path, installed, sh] = (await output(ran.parts)).trimEnd().split("\n");
    expect(path).toBe(`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${bin}`);
    expect(installed).toBe("installed");
    expect(sh).not.toBe(join(bin, "sh"));
  });

  // The runs that must be stopped hold a sleep of 90 s against a 60 s timeout for the test: the stop that works takes about a second, the one that
  // does not ends the test by the timeout. What each also bounds is its own time against that sleep (30 s, a third of it, which no load makes a
  // working stop of a second come near), so a stop honoured only at a 30 s poll fails: not a ceiling on how fast the stop is.
  it("stops a run at its seconds, with every process of its group", { timeout: 60_000 }, async () => {
    const ran = await run("shell", "sleep 90 & echo $!; sleep 90", 1);
    expect(ran).toMatchObject({ exit: 137, stopped: true });
    expect(ran.ms).toBeLessThan(STOPPED_WELL_BEFORE_THE_SLEEP_MS);
    const child = Number((await output(ran.parts)).trim());
    expect(child).toBeGreaterThan(0);
    expect(await gone(child)).toBe(true);
  });

  it("stops what a run left in its group as it ends, so the answer doesn't wait for it", { timeout: 60_000 }, async () => {
    // Not what the answer's time is, but that the process it left is gone (below): left running it would hold the run's output for its 90 s.
    const ran = await run("shell", "sleep 90 & echo $!", 80);
    expect(ran).toMatchObject({ exit: 0, stopped: false });
    expect(await gone(Number((await output(ran.parts)).trim()))).toBe(true);
  });

  // A macOS host has no util-linux `setsid`, which the left process needs.
  it.skipIf(spawnSync("sh", ["-c", "command -v setsid"]).status !== 0)(
    "answers past a process that left the group still holding the output, and that process is the run's to leave behind",
    { timeout: 60_000 },
    async () => {
      // The left process says its own pid: setsid starts it anew when the job is a group's leader. Answering at all is the proof that the run does
      // not wait for it: it would wait its 90 s, past the test's timeout.
      const ran = await run("shell", "setsid sh -c 'echo $$; exec sleep 90' & sleep 0.5", 80);
      const left = Number((await output(ran.parts)).trim());
      try {
        expect(ran.exit).toBe(0);
        expect(alive(left)).toBe(true);
      } finally {
        if (alive(left)) {
          process.kill(left, "SIGKILL");
        }
      }
    },
  );

  it("keeps the first MiB of the output and drops the rest", async () => {
    const ran = await run("javascript", "process.stdout.write('x'.repeat(3 * 1048576))", 30);
    expect(ran).toMatchObject({ exit: 0, size: 1_048_576, parts: Math.ceil(1_048_576 / COMPUTER_PART_BYTES) });
    expect((await output(ran.parts)).length).toBe(1_048_576);
  });

  it("stops at the call's budget before its seconds, and fails budget", { timeout: 60_000 }, async () => {
    // Its seconds (80) are well past the test's timeout: it ends only by the budget (1 s of a run that would otherwise sleep 90).
    const failed = await ended(run("shell", "sleep 90", 80, { budgetMs: 1000 }));
    expect([failed.outcome, failed.code]).toEqual(["failed", "budget"]);
  });

  it("stops at a cancel, and answers cancelled", { timeout: 60_000 }, async () => {
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 300);
    const before = performance.now();
    expect((await ended(run("shell", "sleep 90", 80, { cancelled: cancel.signal }))).outcome).toBe("cancelled");
    expect(performance.now() - before).toBeLessThan(STOPPED_WELL_BEFORE_THE_SLEEP_MS);
  });

  it("takes its code in parts, the next part only of the same run, and runs code of more than one part", async () => {
    const code = `// ${"x".repeat(COMPUTER_PART_BYTES)}\nconsole.log("parts")`;
    const ran = await run("javascript", code);
    expect(await output(ran.parts)).toBe("parts\n");
    const bytes = Buffer.from(code);
    const first = bytes.subarray(0, COMPUTER_PART_BYTES).toString("base64url");
    await computer.call(call("computer_run", { language: "javascript", seconds: 5, part: 1, parts: 2, size: bytes.length, data: first }));
    const out = await ended(computer.call(call("computer_run", { language: "javascript", seconds: 6, part: 2, parts: 2, size: bytes.length, data: "eA" })));
    expect([out.outcome, out.code]).toEqual(["refused", "out_of_order"]);
  });

  it("keeps the last run's output alone, and refuses a part past it", async () => {
    const ran = await run("shell", "echo first");
    expect(await output(ran.parts)).toBe("first\n");
    const silent = await run("shell", "true");
    expect(silent).toMatchObject({ size: 0, parts: 0 });
    expect((await ended(computer.call(call("computer_output", { part: 1 })))).code).toBe("not_found");
  });

  it("removes the folder its code was written to, outside ~/Sylo", async () => {
    const ran = await run("shell", 'echo "$0"');
    const file = (await output(ran.parts)).trim();
    expect(file.startsWith(folder)).toBe(false);
    expect(existsSync(file)).toBe(false);
  });
});

describe.skipIf(!POSIX)("the files of ~/Sylo (rules 163 to 165)", () => {
  async function files() {
    const listing = readBoxComputerFiles(await computer.call(call("computer_files", {})));
    if (listing === undefined) {
      throw new Error("not a listing");
    }
    return listing;
  }

  it("lists the regular files at any depth by path, never through a link", async () => {
    mkdirSync(join(folder, "out", "deep"), { recursive: true });
    writeFileSync(join(folder, "b.txt"), "bb");
    writeFileSync(join(folder, "out", "deep", "a.csv"), "a");
    writeFileSync(join(folder, "Z.md"), "");
    symlinkSync(join(root, "home"), join(folder, "home-link"));
    symlinkSync(join(folder, "b.txt"), join(folder, "b-link.txt"));
    expect(await files()).toEqual({
      files: [
        { path: "Z.md", size: 0 },
        { path: "b.txt", size: 2 },
        { path: "out/deep/a.csv", size: 1 },
      ],
      more: 0,
    });
  });

  it("names the first 100 and counts the rest, and answers an empty folder with none", async () => {
    expect(await files()).toEqual({ files: [], more: 0 });
    for (let index = 0; index < 130; index++) {
      writeFileSync(join(folder, `f${String(index).padStart(3, "0")}.txt`), "x");
    }
    const listing = await files();
    expect(listing.files.length).toBe(100);
    expect(listing.files[0]?.path).toBe("f000.txt");
    expect(listing.more).toBe(30);
  });

  it("names fewer when long paths would fill the answer", async () => {
    const long = "n".repeat(230);
    for (let index = 0; index < 100; index++) {
      writeFileSync(join(folder, `${String(index).padStart(3, "0")}${long}`), "x");
    }
    const text = await computer.call(call("computer_files", {}));
    const listing = readBoxComputerFiles(text);
    expect([...text].length).toBeLessThanOrEqual(19_000);
    expect(listing?.files.length).toBeLessThan(100);
    expect((listing?.files.length ?? 0) + (listing?.more ?? 0)).toBe(100);
  });

  it("puts a file in parts, replacing one of that name, and a link of that name itself, never what it points to", async () => {
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "untouched");
    symlinkSync(outside, join(folder, "notes.md"));
    const text = "y".repeat(COMPUTER_PART_BYTES + 10);
    const bytes = Buffer.from(text);
    expect(
      await computer.call(
        call("computer_put", { name: "notes.md", part: 1, parts: 2, size: bytes.length, data: bytes.subarray(0, COMPUTER_PART_BYTES).toString("base64url") }),
      ),
    ).toBe('{"part":1,"parts":2}');
    expect(
      await computer.call(
        call("computer_put", { name: "notes.md", part: 2, parts: 2, size: bytes.length, data: bytes.subarray(COMPUTER_PART_BYTES).toString("base64url") }),
      ),
    ).toBe(`{"put":${bytes.length}}`);
    expect(readFileSync(join(folder, "notes.md"), "utf8")).toBe(text);
    expect(readFileSync(outside, "utf8")).toBe("untouched");
  });

  it("puts a file at a path of folders, making them, and never leaves ~/Sylo through a link on the way or writes a staged name", async () => {
    const put = (name: string): Promise<string> => computer.call(call("computer_put", { name, part: 1, parts: 1, size: 2, data: "aGk" }));
    expect(await put("app/src/index.html")).toBe('{"put":2}');
    expect(readFileSync(join(folder, "app", "src", "index.html"), "utf8")).toBe("hi");
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(folder, "door"));
    const through = await ended(put("door/escaped.txt"));
    expect([through.outcome, through.code]).toEqual(["failed", "failed"]);
    expect(existsSync(join(root, "elsewhere", "escaped.txt"))).toBe(false);
    expect((await ended(put("app/.sylo-put-1"))).outcome).not.toBe("done");
    expect((await ended(put("app/../x"))).outcome).not.toBe("done");
  });

  it("edits the one place a text is in a file, every other byte and the file's mode as they were, and changes nothing where it is not once", async () => {
    const edit = (before: string, after: string, path = "app/run.sh"): Promise<string> => computer.call(call("computer_put", { name: path, before, after }));
    const script = join(folder, "app", "run.sh");
    mkdirSync(join(folder, "app"));
    // A byte that is no UTF-8, a byte order mark and CRLF: an edit is of bytes, so none of them changes.
    const around = (middle: string): Buffer => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf, 0xe9]), Buffer.from(`\r\n${middle}\r\nx x\r\n`)]);
    writeFileSync(script, around("port=1"));
    chmodSync(script, 0o755);
    expect(await edit("port=1", "port=$&2 é")).toBe('{"found":1}');
    expect(readFileSync(script).equals(around("port=$&2 é"))).toBe(true);
    expect(statSync(script).mode & 0o777).toBe(0o755);
    expect(await edit("nowhere", "y")).toBe('{"found":0}');
    expect(await edit("x", "y")).toBe('{"found":2}');
    expect(readFileSync(script).equals(around("port=$&2 é"))).toBe(true);
    writeFileSync(join(root, "outside.txt"), "x");
    symlinkSync(join(root, "outside.txt"), join(folder, "link.txt"));
    symlinkSync(root, join(folder, "door"));
    for (const away of ["link.txt", "door/outside.txt", "app", "none.txt"]) {
      expect((await ended(edit("x", "y", away))).code, away).toBe("not_found");
    }
    expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("x");
    expect(readdirSync(folder).sort()).toEqual(["app", "door", "link.txt"]);
  });

  it("makes an edit again to what a program wrote while it was made, so neither change is lost, and says so of a file written every time", async () => {
    const path = join(folder, "a.env");
    let writes = 1;
    // The staged name is drawn once a lap, after the file is read: a write there is one the edit did not see.
    const racing = new Computer({
      bare: true,
      folder,
      home: join(root, "home"),
      scratch: root,
      now: () => {
        if (writes > 0) {
          writes -= 1;
          writeFileSync(path, `${readFileSync(path, "utf8")}log\n`);
        }
        return 1;
      },
    });
    const edit = (): Promise<string> => racing.call(call("computer_put", { name: "a.env", before: "port=1", after: "port=2" }));
    writeFileSync(path, "port=1\n");
    expect(await edit()).toBe('{"found":1}');
    expect(readFileSync(path, "utf8")).toBe("port=2\nlog\n");
    writes = Number.POSITIVE_INFINITY;
    writeFileSync(path, "port=1\n");
    const kept = await ended(edit());
    expect([kept.outcome, kept.code]).toEqual(["refused", "changed"]);
    expect(readFileSync(path, "utf8")).toMatch(/^port=1\n(?:log\n)+$/u);
    expect(readdirSync(folder)).toEqual(["a.env"]);
    racing.stop();
  });

  it("puts an empty file, and fails on a folder of that name, writing nothing", async () => {
    expect(await computer.call(call("computer_put", { name: "empty.md", part: 1, parts: 1, size: 0 }))).toBe('{"put":0}');
    expect(readFileSync(join(folder, "empty.md"), "utf8")).toBe("");
    mkdirSync(join(folder, "taken.md"));
    const failed = await ended(computer.call(call("computer_put", { name: "taken.md", part: 1, parts: 1, size: 1, data: "eA" })));
    expect([failed.outcome, failed.code]).toEqual(["failed", "failed"]);
    expect((await files()).files.map((file) => file.path)).toEqual(["empty.md"]);
  });

  it("takes a regular file whole and hands it out in parts, as it was when read", async () => {
    mkdirSync(join(folder, "out"));
    const bytes = Buffer.alloc(COMPUTER_PART_BYTES + 3, 7);
    writeFileSync(join(folder, "out", "data.bin"), bytes);
    expect(readBoxComputerTaken(await computer.call(call("computer_file", { path: "out/data.bin" })))).toEqual({ size: bytes.length, parts: 2 });
    writeFileSync(join(folder, "out", "data.bin"), "changed");
    const first = decodeBase64url(await computer.call(call("computer_take", { part: 1 })));
    const second = decodeBase64url(await computer.call(call("computer_take", { part: 2 })));
    expect(Buffer.concat([first ?? new Uint8Array(), second ?? new Uint8Array()]).equals(bytes)).toBe(true);
    expect((await ended(computer.call(call("computer_take", { part: 3 })))).code).toBe("not_found");
  });

  it("takes nothing through a link, the file's or a folder's on the way, and nothing that isn't a regular file", async () => {
    writeFileSync(join(root, "secret.txt"), "outside");
    symlinkSync(join(root, "secret.txt"), join(folder, "link.txt"));
    symlinkSync(root, join(folder, "up"));
    mkdirSync(join(folder, "a-folder"));
    for (const path of ["link.txt", "up/secret.txt", "a-folder", "missing.txt"]) {
      const refused = await ended(computer.call(call("computer_file", { path })));
      expect([path, refused.code]).toEqual([path, "not_found"]);
    }
    expect((await ended(computer.call(call("computer_take", { part: 1 })))).code).toBe("not_found");
  });

  it("refuses a file past 10 MiB, reading none of it", async () => {
    writeFileSync(join(folder, "big.bin"), Buffer.alloc(10 * 1048576 + 1));
    const failed = await ended(computer.call(call("computer_file", { path: "big.bin" })));
    expect(failed.code).toBe("too_large");
  });
});

const KEPT_VALUE = "kept-key-0123456789abcdef-test";

describe.skipIf(!POSIX)("keys kept in the box are hidden from a run's output (rule 192)", () => {
  const secret = fileURLToPath(new URL("../../image/sylo-secret.mjs", import.meta.url));

  async function keeping(): Promise<void> {
    const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    await kept.keep("stripe", KEPT_VALUE, "https://dashboard.stripe.com");
    computer.stop();
    computer = new Computer({
      bare: true,
      folder,
      home: join(root, "home"),
      scratch: root,
      interpreters: { javascript: process.execPath, shell: "bash" },
      kept,
    });
  }

  it("shows a key printed by the code, and its encodings, as a hidden key, in the output a later call takes", async () => {
    await keeping();
    const ran = await run(
      "shell",
      `echo "plain ${KEPT_VALUE}"; printf '%s' "${KEPT_VALUE}" | base64; printf '%s' "${KEPT_VALUE}" | od -An -tx1 | tr -d ' \\n'; echo; echo fine`,
    );
    expect(ran.exit).toBe(0);
    const text = await output(ran.parts);
    expect(text).not.toContain(KEPT_VALUE);
    expect(text).not.toContain(Buffer.from(KEPT_VALUE).toString("base64"));
    expect(text).not.toContain(Buffer.from(KEPT_VALUE).toString("hex"));
    expect(text).toContain(`plain ${HIDDEN_KEY}`);
    expect(text).toContain("fine");
  });

  it("gives code the key by its name through sylo-secret, which the output never shows", async () => {
    await keeping();
    const ran = await run(
      "shell",
      `got="$("${process.execPath}" "${secret}" stripe)"; [ "$got" = "${KEPT_VALUE}" ] && echo matched; echo "$got"; "${process.execPath}" "${secret}" --list`,
    );
    expect(ran.exit).toBe(0);
    const text = await output(ran.parts);
    expect(text).toContain("matched");
    expect(text).not.toContain(KEPT_VALUE);
    expect(text).toContain(HIDDEN_KEY);
    expect(text).toContain(`stripe  dashboard.stripe.com  ${KEPT_VALUE.length} characters`);
  });

  it("hides a key the output's cut would have split, and one in a Basic header after other bytes", async () => {
    await keeping();
    const ran = await run("javascript", `process.stdout.write("a".repeat(${MAX_COMPUTER_OUTPUT_BYTES} - 10) + "${KEPT_VALUE}" + "b".repeat(50));`, 20);
    expect(ran.size).toBeLessThanOrEqual(MAX_COMPUTER_OUTPUT_BYTES);
    const cut = await output(ran.parts);
    expect(cut).not.toContain(KEPT_VALUE.slice(0, 8));
    const basic = await run("shell", `printf 'Authorization: Basic %s\\n' "$(printf 'user:%s' "${KEPT_VALUE}" | base64)"`);
    const text = await output(basic.parts);
    expect(text).toContain(HIDDEN_KEY);
    expect(text).not.toContain(Buffer.from(`user:${KEPT_VALUE}`).toString("base64").slice(8, 40));
  });

  /** The file `path` in ~/Sylo as `computer_file` and `computer_take` give it. */
  async function tookBytes(path: string): Promise<Buffer> {
    const answer = readBoxComputerTaken(await computer.call(call("computer_file", { path })));
    const parts: Uint8Array[] = [];
    for (let part = 1; part <= (answer?.parts ?? 0); part++) {
      parts.push(decodeBase64url(await computer.call(call("computer_take", { part }))) ?? new Uint8Array());
    }
    const bytes = Buffer.concat(parts);
    expect(bytes.length).toBe(answer?.size);
    return bytes;
  }

  async function took(path: string): Promise<string> {
    return (await tookBytes(path)).toString("utf8");
  }

  it("takes a file with the key hidden whatever its bytes are, every other byte as it was", async () => {
    await keeping();
    mkdirSync(join(folder, "out"), { recursive: true });
    writeFileSync(join(folder, "out", "env.txt"), `TOKEN=${KEPT_VALUE}\n`);
    expect(await took("out/env.txt")).toBe(`TOKEN=${HIDDEN_KEY}\n`);
    // A binary header and a Latin-1 byte: neither lets the key past, and no byte but the key's changes.
    const header = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
    writeFileSync(join(folder, "out", "data.bin"), Buffer.concat([header, Buffer.from(KEPT_VALUE)]));
    expect((await tookBytes("out/data.bin")).equals(Buffer.concat([header, Buffer.from(HIDDEN_KEY)]))).toBe(true);
    writeFileSync(join(folder, "out", "latin.txt"), Buffer.from(`café TOKEN=${KEPT_VALUE} é\n`, "latin1"));
    expect((await tookBytes("out/latin.txt")).equals(Buffer.from(`café TOKEN=${HIDDEN_KEY} é\n`, "latin1"))).toBe(true);
    const clean = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0xe9, 0x80]);
    writeFileSync(join(folder, "out", "clean.bin"), clean);
    expect((await tookBytes("out/clean.bin")).equals(clean)).toBe(true);
  });

  /** Edits `path` and answers how many times the text was there. */
  async function editing(path: string, before: string, after: string): Promise<number | undefined> {
    return readBoxComputerEdit(await computer.call(call("computer_put", { name: path, before, after })));
  }

  it("edits the lines beside a key, up to its very edges, and leaves the key's bytes as they were", async () => {
    await keeping();
    const path = join(folder, ".env");
    writeFileSync(path, `TOKEN=${KEPT_VALUE}\nPORT=1\n`);
    expect(await editing(".env", "PORT=1", "PORT=2")).toBe(1);
    expect(await editing(".env", "TOKEN=", "API_TOKEN=")).toBe(1);
    expect(await editing(".env", "\nPORT", " # the key\nPORT")).toBe(1);
    expect(readFileSync(path, "utf8")).toBe(`API_TOKEN=${KEPT_VALUE} # the key\nPORT=2\n`);
    expect(await took(".env")).toBe(`API_TOKEN=${HIDDEN_KEY} # the key\nPORT=2\n`);
  });

  it("finds no text that touches a hidden key, in any form it is written in, so an edit neither splits one nor tells a right guess from a wrong one", async () => {
    await keeping();
    const path = join(folder, ".env");
    const bytes = Buffer.from(KEPT_VALUE);
    const forms = [
      KEPT_VALUE,
      bytes.toString("base64"),
      bytes.toString("hex"),
      // Every letter percent-encoded or escaped is no form that is looked for; these are the two a program's own encoders write.
      encodeURIComponent(KEPT_VALUE),
      JSON.stringify(KEPT_VALUE).slice(1, -1),
    ];
    for (const form of forms) {
      const file = `T=${form}\nport: 1\n`;
      writeFileSync(path, file);
      // A public beginning with a space after it, the key's inside and its end, the key whole, and its whole line.
      const head = form.slice(0, 5);
      for (const old of [`T=${head}`, head, form.slice(4, 9), `${form.slice(-4)}\nport`, form, `T=${form}\n`]) {
        expect(await editing(".env", old, `${old} `), old).toBe(0);
      }
      // One letter at a time: the right next letter is answered as every wrong one is.
      for (const letter of Array.from({ length: 94 }, (_, at) => String.fromCharCode(0x21 + at))) {
        expect(await editing(".env", `T=${letter}`, "x"), letter).toBe(0);
      }
      expect(readFileSync(path, "utf8")).toBe(file);
      expect(await editing(".env", "port: 1", "port: 2")).toBe(1);
      expect(readFileSync(path, "utf8")).toBe(`T=${form}\nport: 2\n`);
    }
  });

  it("finds nothing across the forms of a key that has characters to encode, and counts only what is shown", async () => {
    const value = 'p%ss "word"/+é-0123456789';
    await new KeptStore(join(root, "home", ".config", "sylo", "secrets")).keep("odd", value, "https://example.test");
    await keeping();
    const path = join(folder, "a.txt");
    for (const form of [encodeURIComponent(value), JSON.stringify(value).slice(1, -1), Buffer.from(value).toString("base64url")]) {
      expect(form).not.toBe(value);
      writeFileSync(path, `T=${form};`);
      expect(await editing("a.txt", `T=${form.slice(0, 6)}`, "x")).toBe(0);
      expect(await editing("a.txt", form.slice(3, 12), "x")).toBe(0);
      expect(await took("a.txt")).toBe(`T=${HIDDEN_KEY};`);
    }
    // The key holds "k" and "e" too: a text shown once is there once, however often the key has it.
    writeFileSync(path, `${KEPT_VALUE} ke`);
    expect(await editing("a.txt", "ke", "x")).toBe(1);
    expect(readFileSync(path, "utf8")).toBe(`${KEPT_VALUE} x`);
  });

  it("finds nothing when the edited file would no longer hide a key whole: a UTF-16 key moved by one byte", async () => {
    await keeping();
    const path = join(folder, "wide.txt");
    const file = Buffer.from(`q ${KEPT_VALUE} z`, "utf16le");
    writeFileSync(path, file);
    expect(await editing("wide.txt", "q", "qq")).toBe(0);
    expect(readFileSync(path).equals(file)).toBe(true);
    // After the key it moves nothing, and by two bytes the key keeps its place among them.
    expect(await editing("wide.txt", "z", "zz")).toBe(1);
    expect(await editing("wide.txt", "q", "q\0r")).toBe(1);
    expect((await tookBytes("wide.txt")).includes(Buffer.from(KEPT_VALUE, "utf16le").subarray(0, 16))).toBe(false);
  });

  it("takes a binary file that holds a key within the 10 MiB a file may be, and refuses one a mark would grow past it", async () => {
    await keeping();
    mkdirSync(join(folder, "out"), { recursive: true });
    // Every byte of it is none of UTF-8: decoded as text it would grow threefold, past the most a file may be.
    const big = Buffer.alloc(4_000_000, 0xff);
    Buffer.from(KEPT_VALUE).copy(big, 10);
    writeFileSync(join(folder, "out", "big.bin"), big);
    const taken = await tookBytes("out/big.bin");
    expect(taken.length).toBe(big.length - KEPT_VALUE.length + HIDDEN_KEY.length);
    expect(taken.subarray(0, 10).equals(big.subarray(0, 10))).toBe(true);
    expect(taken.subarray(10, 10 + HIDDEN_KEY.length).toString()).toBe(HIDDEN_KEY);
    expect(taken.subarray(10 + HIDDEN_KEY.length).equals(big.subarray(10 + KEPT_VALUE.length))).toBe(true);
    // A mark is longer than the eight bytes it can hide, so a file of them can pass the most a file may be once cleaned, with fewer places than are worked through.
    const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    await kept.keep("short", "12345678", "https://example.test");
    computer.stop();
    computer = new Computer({
      bare: true,
      folder,
      home: join(root, "home"),
      scratch: root,
      interpreters: { javascript: process.execPath, shell: "bash" },
      kept,
    });
    const places = MAX_KEPT_PLACES - 1;
    writeFileSync(join(folder, "out", "grows.txt"), Buffer.concat([Buffer.from("12345678".repeat(places)), Buffer.alloc(10 * 1048576 - 8 * places, 0x2e)]));
    expect((await ended(computer.call(call("computer_file", { path: "out/grows.txt" })))).code).toBe("too_large");
    // A file of the same size with fewer places than that grows no more than the most.
    writeFileSync(join(folder, "out", "fits.txt"), Buffer.concat([Buffer.from("12345678".repeat(1000)), Buffer.alloc(10 * 1048576 - 20_000, 0x2e)]));
    expect((await tookBytes("out/fits.txt")).length).toBe(10 * 1048576 - 20_000 + 1000 * HIDDEN_KEY.length);
  });

  it("refuses a file with more places to hide than are worked through, however small each, and shows a run's output of them as one mark", async () => {
    await keeping();
    mkdirSync(join(folder, "out"), { recursive: true });
    const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    await kept.keep("dense", "a".repeat(8), "https://example.test");
    computer.stop();
    computer = new Computer({
      bare: true,
      folder,
      home: join(root, "home"),
      scratch: root,
      interpreters: { javascript: process.execPath, shell: "bash" },
      kept,
    });
    writeFileSync(join(folder, "out", "dense.txt"), Buffer.alloc(10 * 1048576, 0x61));
    // Refused in a moment, where holding every place took gigabytes: that it is refused at all is the proof (the work itself is counted in kept.test.ts).
    expect((await ended(computer.call(call("computer_file", { path: "out/dense.txt" })))).code).toBe("too_large");
    // A run printing them: the whole of its output is one mark, and its end shows no part of a key.
    const ran = await run("javascript", `process.stdout.write("a".repeat(${MAX_COMPUTER_OUTPUT_BYTES}) + "tail");`, 30);
    expect(await output(ran.parts)).toBe(HIDDEN_KEY);
  });

  it("cleans a run and a file for a kept value with a lone surrogate, and does not fail", async () => {
    await keeping();
    mkdirSync(join(folder, "out"), { recursive: true });
    const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    await kept.keep("surrogate", "kept-lone-\ud800-key", "https://example.test");
    computer.stop();
    computer = new Computer({
      bare: true,
      folder,
      home: join(root, "home"),
      scratch: root,
      interpreters: { javascript: process.execPath, shell: "bash" },
      kept,
    });
    const ran = await run("shell", "echo visible-output", 30);
    expect(await output(ran.parts)).toBe("visible-output\n");
    writeFileSync(join(folder, "out", "plain.txt"), "plain file");
    expect(await took("out/plain.txt")).toBe("plain file");
    // The value as a program writes it (UTF-8, the surrogate as U+FFFD) is hidden in both.
    writeFileSync(join(folder, "out", "written.txt"), "x kept-lone-\ufffd-key y");
    expect(await took("out/written.txt")).toBe(`x ${HIDDEN_KEY} y`);
    const printed = await run("shell", "printf 'x kept-lone-\\357\\277\\275-key y'", 30);
    expect(await output(printed.parts)).toBe(`x ${HIDDEN_KEY} y`);
  });

  it("hides a key a file holds as UTF-16 in either byte order or in the other forms a program writes it, every other byte as it was", async () => {
    await keeping();
    mkdirSync(join(folder, "out"), { recursive: true });
    const bom = { le: Buffer.from([0xff, 0xfe]), be: Buffer.from([0xfe, 0xff]) };
    const text = (value: string, order: "le" | "be"): Buffer => (order === "le" ? Buffer.from(value, "utf16le") : Buffer.from(value, "utf16le").swap16());
    for (const order of ["le", "be"] as const) {
      writeFileSync(join(folder, "out", `wide-${order}.txt`), Buffer.concat([bom[order], text(`x ${KEPT_VALUE} y and the rest of it`, order)]));
      const wide = await tookBytes(`out/wide-${order}.txt`);
      expect(wide.equals(Buffer.concat([bom[order], text("x ", order), text(HIDDEN_KEY, order), text(" y and the rest of it", order)]))).toBe(true);
      expect(wide.length % 2).toBe(0);
    }
    writeFileSync(join(folder, "out", "upper.txt"), `x ${KEPT_VALUE.toUpperCase()}\n`);
    expect(await took("out/upper.txt")).toBe(`x ${HIDDEN_KEY}\n`);
    // The base64 of the key, written as UTF-16, is hidden as well.
    writeFileSync(join(folder, "out", "b64.txt"), Buffer.concat([bom.le, text(`x ${Buffer.from(KEPT_VALUE).toString("base64")} y`, "le")]));
    expect((await tookBytes("out/b64.txt")).equals(Buffer.concat([bom.le, text("x ", "le"), text(HIDDEN_KEY, "le"), text(" y", "le")]))).toBe(true);
  });

  it("hides a key a file ends in the middle of, even with a character of it cut in two", async () => {
    const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    const wide = "kept-ключ-0123456789-test";
    await kept.keep("wide", wide, "https://example.test");
    computer.stop();
    computer = new Computer({
      bare: true,
      folder,
      home: join(root, "home"),
      scratch: root,
      interpreters: { javascript: process.execPath, shell: "bash" },
      kept,
    });
    mkdirSync(join(folder, "out"), { recursive: true });
    const whole = Buffer.from(wide);
    // Eight characters of the key and the first byte of the ninth.
    writeFileSync(join(folder, "out", "cut.txt"), Buffer.concat([Buffer.from("TOKEN="), whole.subarray(0, 5 + 2 * 3 + 1)]));
    expect(await took("out/cut.txt")).toBe(`TOKEN=${HIDDEN_KEY}`);
    // The whole key, then two bytes of a character that is not part of it: they are no key's, and stay.
    const euro = Buffer.from("€").subarray(0, 2);
    writeFileSync(join(folder, "out", "whole.txt"), Buffer.concat([Buffer.from("TOKEN="), whole, euro]));
    expect((await tookBytes("out/whole.txt")).equals(Buffer.concat([Buffer.from(`TOKEN=${HIDDEN_KEY}`), euro]))).toBe(true);
  });

  it("hides what a job has written of a key into a file it is still writing, and the whole key once it has", async () => {
    await keeping();
    mkdirSync(join(folder, "out"), { recursive: true });
    const live = join(folder, "out", "live.txt");
    const go = join(folder, "out", "go");
    const id = await job(
      "shell",
      `printf 'start %s' '${KEPT_VALUE.slice(0, 14)}' > '${live}'; while [ ! -e '${go}' ]; do sleep 0.05; done; printf '%s tail\\n' '${KEPT_VALUE.slice(14)}' >> '${live}'; sleep 30`,
    );
    for (let tries = 0; tries < 100 && !existsSync(live); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(readFileSync(live, "utf8")).toBe(`start ${KEPT_VALUE.slice(0, 14)}`);
    expect(await took("out/live.txt")).toBe(`start ${HIDDEN_KEY}`);
    writeFileSync(go, "");
    for (let tries = 0; tries < 100 && !readFileSync(live, "utf8").includes("tail"); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await took("out/live.txt")).toBe(`start ${HIDDEN_KEY} tail\n`);
    await jobs(id);
  });

  it("leaves the output as it was where no key is kept, and says so for a name with none", async () => {
    const ran = await run("shell", `echo ${KEPT_VALUE}; "${process.execPath}" "${secret}" nothing; echo "exit $?"; "${process.execPath}" "${secret}" --list`);
    const text = await output(ran.parts);
    expect(text).toContain(KEPT_VALUE);
    expect(text).toContain("no key is kept as nothing");
    expect(text).toContain("exit 1");
    expect(text).toContain("No keys are kept.");
  });
});

const DEV = (eth: number) => `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9000000   1000    0    0    0     0          0         0  9000000    1000    0    0    0     0       0          0
  eth0: ${eth}     50    0    0    0     0          0         0    80000     400    0    0    0     0       0          0
`;

describe("what the box received while a run went (rule 161)", () => {
  it("counts every interface but the loopback, and says nothing when there is none", () => {
    expect(receivedBytes(DEV(1234))).toBe(1234);
    expect(receivedBytes(`${DEV(1000)}  eth1: 500 5 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`)).toBe(1500);
    expect(
      receivedBytes("    lo: 9000000   1000    0    0    0     0          0         0  9000000    1000    0    0    0     0       0          0\n"),
    ).toBeUndefined();
    expect(receivedBytes("")).toBeUndefined();
  });

  it("says nothing when the count of any one interface does not read, as a count left out would be too low", () => {
    expect(receivedBytes(`${DEV(1000)}  eth1: unreadable 5 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`)).toBeUndefined();
    expect(receivedBytes(`${DEV(1000)}  eth1: -5 5 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`)).toBeUndefined();
    expect(receivedBytes(`${DEV(1000)}  eth1:\n`)).toBeUndefined();
  });

  it("lists the processes whose parent is init, by pid and start, counting the fields from the name's last parenthesis and leaving zombies out", () => {
    const stat = (pid: number, name: string, state: string, parent: number, start: number): string =>
      `${pid} (${name}) ${state} ${parent} 1 1 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 ${start} 1000 100 18446744073709551615`;
    const listed = orphanedProcesses([
      stat(10, "daemon", "S", 1, 777),
      stat(11, "a) S 1 (b", "S", 1, 888),
      stat(12, "child", "S", 10, 999),
      stat(13, "gone", "Z", 1, 555),
      "not a stat",
    ]);
    expect([...listed].sort()).toEqual(["10:777", "11:888"]);
  });

  /** A computer whose counter reads what `reads` gives, one for each look: before a run and after it. */
  function counting(reads: (number | undefined)[]): Computer {
    return new Computer({
      bare: true,
      folder,
      home: join(root, "home"),
      scratch: root,
      interpreters: { shell: "bash" },
      received: async () => reads.shift(),
      orphans: async () => new Set(),
    });
  }

  async function ranOn(box: Computer, minor: number) {
    const code = Buffer.from("echo hi");
    const text = await box.call(
      call("computer_run", { language: "shell", seconds: 10, part: 1, parts: 1, size: code.length, data: code.toString("base64url") }, { minor }),
    );
    box.stop();
    return { text, answer: readBoxComputerRun(text) };
  }

  it.skipIf(!POSIX)("names the bytes that arrived between its start and its end, only to an edge that speaks the minor", async () => {
    const { answer } = await ranOn(counting([10_000, 10_000]), COMPUTER_RECEIVED_MINOR);
    expect(answer).toMatchObject({ exit: 0, received: 0 });
    const fetched = await ranOn(counting([10_000, 14_096]), COMPUTER_RECEIVED_MINOR);
    expect(fetched.answer?.received).toBe(4096);
    const old = await ranOn(counting([10_000, 14_096]), COMPUTER_RECEIVED_MINOR - 1);
    expect(old.answer).toBeDefined();
    expect(old.answer?.received).toBeUndefined();
    expect(Object.keys(JSON.parse(old.text) as object)).toEqual(["exit", "ms", "stopped", "size", "parts"]);
  });

  it.skipIf(!POSIX)("says null for a run that left a process behind or could not list them, however little the counter shows", async () => {
    const orphans = (...lists: (string[] | undefined)[]) => {
      const each = [...lists];
      return async () => {
        const listed = each.shift();
        return listed === undefined ? undefined : new Set(listed);
      };
    };
    const quiet = (listing: () => Promise<ReadonlySet<string> | undefined>): Computer =>
      new Computer({
        bare: true,
        folder,
        home: join(root, "home"),
        scratch: root,
        interpreters: { shell: "bash" },
        received: async () => 10_000,
        orphans: listing,
      });
    const received = async (box: Computer) => (JSON.parse((await ranOn(box, COMPUTER_RECEIVED_MINOR)).text) as { received: unknown }).received;
    // Nothing new under init: the count stands. A process already there before the run is not the run's.
    expect(await received(quiet(orphans(["1:5"], ["1:5"])))).toBe(0);
    // One that came while the run went is, fetching or serving after the count has ended.
    expect(await received(quiet(orphans(["1:5"], ["1:5", "9:70"])))).toBeNull();
    // The same pid with another start is another process.
    expect(await received(quiet(orphans(["9:5"], ["9:70"])))).toBeNull();
    // A box that cannot list them cannot say.
    expect(await received(quiet(orphans(undefined, [])))).toBeNull();
    expect(await received(quiet(orphans([], undefined)))).toBeNull();
  });

  // The kind of program the reviewer named: it leaves the run's group and its session with its output sent to a file, so nothing holds the run's pipe.
  it.skipIf(process.platform !== "linux")("sees a daemon the run started and sent its output away from, on the box's own process list", async () => {
    const box = new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, interpreters: { shell: "bash" }, received: async () => 10_000 });
    const code = Buffer.from("setsid sh -c 'echo $$ > daemon.pid; exec sleep 30' > /dev/null 2>&1 < /dev/null & sleep 0.5");
    const text = await box.call(
      call(
        "computer_run",
        { language: "shell", seconds: 10, part: 1, parts: 1, size: code.length, data: code.toString("base64url") },
        { minor: COMPUTER_RECEIVED_MINOR },
      ),
    );
    const left = Number(readFileSync(join(folder, "daemon.pid"), "utf8").trim());
    try {
      expect((JSON.parse(text) as { received: unknown }).received).toBeNull();
    } finally {
      box.stop();
      if (alive(left)) {
        process.kill(left, "SIGKILL");
      }
    }
  });

  it.skipIf(!POSIX)("says null when the counter could not be read at either end or went backwards, which the edge reads as content brought in", async () => {
    for (const reads of [
      [undefined, 5],
      [5, undefined],
      [5000, 100],
    ]) {
      const { text, answer } = await ranOn(counting(reads), COMPUTER_RECEIVED_MINOR);
      expect((JSON.parse(text) as { received: unknown }).received).toBeNull();
      expect(answer).toBeDefined();
      expect(answer?.received).toBeUndefined();
    }
  });
});

/** A job of `code` in one part; the id it was given. */
async function job(language: string, code: string): Promise<string> {
  const bytes = Buffer.from(code);
  const text = await computer.call(
    call("computer_run", { language, seconds: 1, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url"), background: "yes" }),
  );
  const id = readBoxComputerJobStarted(text);
  if (id === undefined) {
    throw new Error(`not a job's answer: ${text}`);
  }
  return id;
}

async function jobs(stop?: string) {
  const listed = readBoxComputerJobs(await computer.call(call("computer_jobs", stop === undefined ? {} : { stop })));
  if (listed === undefined) {
    throw new Error("not a listing of jobs");
  }
  return listed;
}

/** Lists the jobs until `done` holds of them, for at most five seconds. */
async function until(done: (listed: Awaited<ReturnType<typeof jobs>>) => boolean) {
  let listed = await jobs();
  for (let tries = 0; tries < 100 && !done(listed); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    listed = await jobs();
  }
  return listed;
}

describe.skipIf(!POSIX)("jobs on the computer (rule 195)", () => {
  it("starts at once with an id, goes on after the call, and ends with its exit code and its latest output", async () => {
    const id = await job("shell", "echo started; sleep 0.4; echo finished; exit 7");
    expect(id).toBe(`j1-${BOOT}`);
    expect(await jobs()).toMatchObject([{ id: `j1-${BOOT}`, state: "running" }]);
    const listed = await until((all) => all[0]?.state !== "running");
    expect(listed).toEqual([{ id: `j1-${BOOT}`, state: "ended", ms: expect.any(Number), exit: 7, tail: "started\nfinished\n" }]);
  });

  it("runs as a run does: in ~/Sylo, with the same variables, standard input closed", async () => {
    await job("shell", "pwd; env | sort | tr '\\n' ' '; echo; cat; echo done");
    const [over] = await until((all) => all[0]?.state !== "running");
    expect(over?.tail).toContain(folder);
    expect(over?.tail).toContain(`HOME=${join(root, "home")}`);
    expect(over?.tail).toContain("LANG=C.UTF-8");
    expect(over?.tail).not.toContain("SYLO");
    expect(over?.tail.endsWith("done\n")).toBe(true);
  });

  it("starts as a run does, with the same four variables, BROWSER among them", async () => {
    await job("shell", "env | sort | tr '\\n' ' '");
    const [over] = await until((all) => all[0]?.state !== "running");
    expect(over?.tail).toContain("BROWSER=/usr/local/bin/box-open ");
    expect(over?.tail).toContain(`PATH=${runPath(join(root, "home"))} `);
  });

  it("gives an id no other broker run gives, so a broker started again never reuses one", async () => {
    const first = await job("shell", "true");
    const other = new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, interpreters: { shell: "bash" } });
    const second = readBoxComputerJobStarted(
      await other.call(
        call("computer_run", { language: "shell", seconds: 1, part: 1, parts: 1, size: 4, data: Buffer.from("true").toString("base64url"), background: "yes" }),
      ),
    );
    other.stop();
    expect(first).toMatch(/^j1-[0-9a-f]{6}$/u);
    expect(second).toMatch(/^j1-[0-9a-f]{6}$/u);
    expect(second).not.toBe(first);
    expect(second?.slice(3)).not.toBe(BOOT);
  });

  it("shows only the latest 800 code points of what it printed, and no control character", async () => {
    await job("shell", "i=0; while [ $i -lt 400 ]; do printf 'line %04d\\n' $i; i=$((i+1)); done; printf '\\001end'");
    const [over] = await until((all) => all[0]?.state !== "running");
    expect([...(over?.tail ?? "")].length).toBeLessThanOrEqual(MAX_COMPUTER_JOB_TAIL);
    expect(over?.tail).toContain("line 0399");
    expect(over?.tail).not.toContain("line 0000");
    expect(over?.tail).toContain("\uFFFDend");
  });

  it("is stopped by its id: its whole group is killed, and it lists as stopped", async () => {
    await job("shell", "sleep 60 & echo $! > child.pid; wait");
    await until((all) => existsSync(join(folder, "child.pid")) && all.length > 0);
    const pid = Number(readFileSync(join(folder, "child.pid"), "utf8"));
    expect(alive(pid)).toBe(true);
    expect(await jobs(`j1-${BOOT}`)).toMatchObject([{ id: `j1-${BOOT}`, state: "stopped" }]);
    expect(await gone(pid)).toBe(true);
    expect(await jobs()).toMatchObject([{ id: `j1-${BOOT}`, state: "stopped" }]);
  });

  it("refuses a stop of a job it does not have", async () => {
    await expect(jobs(`j9-${BOOT}`)).rejects.toMatchObject({ code: "not_found" });
  });

  it("goes four at a time, and the fifth is busy until one ends", async () => {
    for (let n = 0; n < 4; n++) {
      await job("shell", "sleep 60");
    }
    await expect(job("shell", "echo no")).rejects.toMatchObject({ code: "busy" });
    await jobs(`j2-${BOOT}`);
    expect(await job("shell", "echo yes")).toBe(`j5-${BOOT}`);
  });

  it("keeps a record of eight, the newest, and forgets the oldest that ended", async () => {
    for (let n = 0; n < 10; n++) {
      await job("shell", "true");
      await until((all) => all.every((each) => each.state !== "running"));
    }
    expect((await jobs()).map((each) => each.id)).toEqual([
      `j3-${BOOT}`,
      `j4-${BOOT}`,
      `j5-${BOOT}`,
      `j6-${BOOT}`,
      `j7-${BOOT}`,
      `j8-${BOOT}`,
      `j9-${BOOT}`,
      `j10-${BOOT}`,
    ]);
  });

  it("ends with the box: stopping it kills a job's group", async () => {
    await job("shell", "sleep 60 & echo $! > child.pid; wait");
    await until(() => existsSync(join(folder, "child.pid")));
    const pid = Number(readFileSync(join(folder, "child.pid"), "utf8"));
    computer.stop();
    const exited = await gone(pid);
    expect(exited).toBe(true);
    expect(await jobs()).toMatchObject([{ state: "stopped" }]);
  });

  it("leaves a run's own output and the run alone", async () => {
    await job("shell", "sleep 0.2; echo from-the-job");
    const ran = await run("shell", "echo from-the-run");
    expect(await output(ran.parts)).toBe("from-the-run\n");
    expect(await until((all) => all[0]?.state !== "running")).toMatchObject([{ tail: "from-the-job\n" }]);
  });
});

/** A key of `length` characters no two stretches of which are alike, so any piece of it found in an output is a piece of the key. */
function longKey(length: number): string {
  const random = generator(7);
  return Array.from({ length }, () => String.fromCharCode(97 + Math.floor(random() * 26))).join("");
}

/** Whether `text` holds a stretch of `key` of `size` characters, anywhere in it. */
function showsPieceOf(text: string, key: string, size = 12): boolean {
  for (let at = 0; at + size <= key.length; at += 1) {
    if (text.includes(key.slice(at, at + size))) {
      return true;
    }
  }
  return false;
}

describe.skipIf(!POSIX)("keys kept in the box are hidden from a job's output too (rule 192)", () => {
  async function keeping(value: string): Promise<void> {
    const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    await kept.keep("api", value, "https://example.test");
    computer.stop();
    computer = new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, interpreters: { shell: "bash" }, kept, boot: BOOT });
  }

  it("hides a key longer than the latest bytes a listing is cut from, not a part of it", async () => {
    const key = longKey(3400);
    await keeping(key);
    await job("shell", `printf '%s' ${key}; echo; echo after`);
    const [over] = await until((all) => all[0]?.state !== "running");
    expect(over?.tail).toBe(`${HIDDEN_KEY}\nafter\n`);
  });

  it("shows no end of a key its output's start cut through", async () => {
    const key = longKey(3000);
    await keeping(key);
    await job("shell", `for i in $(seq 20); do printf '%s' ${key}; done`);
    const [over] = await until((all) => all[0]?.state !== "running");
    expect(showsPieceOf(over?.tail ?? "", key)).toBe(false);
  });

  it("shows no beginning of a key a job has not finished printing", async () => {
    const key = longKey(900);
    await keeping(key);
    await job("shell", `printf '%s' ${key.slice(0, 600)}; sleep 30`);
    let tail = "";
    for (let tries = 0; tries < 100 && tail === ""; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      tail = (await jobs())[0]?.tail ?? "";
    }
    expect(tail).toBe(HIDDEN_KEY);
    expect(showsPieceOf(tail, key)).toBe(false);
  });

  it("keeps the latest output whole when a short key is hidden on every line", async () => {
    const key = longKey(40);
    await keeping(key);
    await job("shell", `for i in $(seq 1000); do echo ${key}; done; echo DONE`);
    const [over] = await until((all) => all[0]?.state !== "running");
    const tail = over?.tail ?? "";
    expect([...tail]).toHaveLength(800);
    expect(tail.endsWith(`${HIDDEN_KEY}\nDONE\n`)).toBe(true);
    expect(showsPieceOf(tail, key)).toBe(false);
  });

  it("shows what came after a long key whole, and the key across the start of the latest bytes as its mark", async () => {
    const key = longKey(3000);
    await keeping(key);
    await job(
      "shell",
      `for i in $(seq ${Math.ceil(KEPT_FORM_BYTES / 40)}); do echo "line $i of the log of a long build, padded out a little more"; done; printf '%s\n' ${key}; for i in $(seq 9); do echo "after the key, line $i of the log of a build"; done; echo DONE`,
    );
    const [over] = await until((all) => all[0]?.state !== "running");
    const tail = over?.tail ?? "";
    const after = Array.from({ length: 9 }, (_, index) => `after the key, line ${index + 1} of the log of a build\n`).join("");
    expect(tail).toBe(`${HIDDEN_KEY}\n${after}DONE\n`);
    expect(showsPieceOf(tail, key)).toBe(false);
  });

  it("lists a job as ended only with the output it ended with, even when it ends while its keys are being hidden", async () => {
    const store = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    await store.keep("api", longKey(40), "https://example.test");
    const original = store.values.bind(store);
    const hold = { armed: false as boolean };
    let release: () => void = () => undefined;
    let held: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      held = resolve;
    });
    // The first listing after `hold.armed` waits inside the hiding of keys, after it has read the job's output.
    store.values = async () => {
      if (hold.armed) {
        hold.armed = false;
        held();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return await original();
    };
    computer.stop();
    computer = new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, interpreters: { shell: "bash" }, kept: store, boot: BOOT });
    const gate = join(root, "gate");
    const id = await job("shell", `echo first; while [ ! -f ${gate} ]; do sleep 0.02; done; echo second`);
    const mine = (all: Awaited<ReturnType<typeof jobs>>) => all.find((each) => each.id === id);
    await until((all) => mine(all)?.tail === "first\n");
    hold.armed = true;
    const holding = jobs();
    await entered;
    writeFileSync(gate, "");
    const over = await until((all) => mine(all)?.state !== "running");
    expect(mine(over)).toMatchObject({ state: "ended", tail: "first\nsecond\n" });
    release();
    const late = mine(await holding);
    expect(late).toMatchObject({ tail: "first\n" });
    expect(late?.state).toBe("running");
  });

  it("hides a kept key a job printed in its latest output", async () => {
    await keeping(KEPT_VALUE);
    await job("shell", `echo ${KEPT_VALUE}`);
    const [over] = await until((all) => all[0]?.state !== "running");
    expect(over?.tail).toBe(`${HIDDEN_KEY}\n`);
  });
});

describe.skipIf(!POSIX)("one capture for a run and a job: no key shows through a cut or a half character (rule 192)", () => {
  async function keeping(...values: readonly string[]): Promise<void> {
    const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    for (const [index, value] of values.entries()) {
      await kept.keep(`api${index}`, value, "https://example.test");
    }
    computer.stop();
    computer = new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, interpreters: { shell: "bash" }, kept, boot: BOOT });
  }

  /** What a run of `cat` of these bytes answers. */
  async function ranOutput(bytes: Uint8Array): Promise<string> {
    const file = join(root, `out-${next++}.bin`);
    writeFileSync(file, bytes);
    const ran = await run("shell", `cat ${file}`, 30);
    return await output(ran.parts);
  }

  /** The tail a job of `cat` of these bytes lists when it ended, or, with `running`, while it goes on. */
  async function jobTail(bytes: Uint8Array, running = false): Promise<string> {
    const file = join(root, `out-${next++}.bin`);
    writeFileSync(file, bytes);
    const id = await job("shell", running ? `cat ${file}; sleep 30` : `cat ${file}`);
    const mine = async (): Promise<string> => (await jobs()).find((each) => each.id === id)?.tail ?? "";
    if (!running) {
      await until((all) => all.find((each) => each.id === id)?.state !== "running");
      return await mine();
    }
    let tail = "";
    for (let tries = 0; tries < 100 && tail === ""; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      tail = await mine();
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
    tail = await mine();
    await jobs(id);
    return tail;
  }

  it("hides the start of a key across the end of a run's cut output, a short key on every line", async () => {
    // A line of a length that leaves the capture's end well into a key (more than 8 characters of it), where the capture holds the output and the room to hide a key in.
    const held = MAX_COMPUTER_OUTPUT_BYTES + KEPT_FORM_BYTES;
    const length = [30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40].find((each) => held % (each + 1) >= 12 && held % (each + 1) < each) ?? 40;
    expect(held % (length + 1)).toBeGreaterThanOrEqual(12);
    const key = longKey(length);
    await keeping(key);
    const shown = await ranOutput(Buffer.from(`${key}\n`.repeat(Math.ceil((held * 1.2) / (length + 1)))));
    expect(showsPieceOf(shown, key, 8)).toBe(false);
    expect(shown.trimEnd().endsWith(HIDDEN_KEY)).toBe(true);
  });

  it("hides the start of a key across the end of a run's cut output, a long key printed again and again", async () => {
    const key = longKey(4000);
    await keeping(key);
    const shown = await ranOutput(Buffer.from(`${key}\n`.repeat(300)));
    expect(showsPieceOf(shown, key, 8)).toBe(false);
    expect(shown.trimEnd().endsWith(HIDDEN_KEY)).toBe(true);
  });

  it("hides the start of a key at the end of a run that was stopped at its seconds", async () => {
    const key = longKey(300);
    await keeping(key);
    const ran = await run("shell", `for i in $(seq 100); do echo "log line $i"; done; printf 'token=%s' ${key.slice(0, 200)}; sleep 5`, 1);
    expect(ran.stopped).toBe(true);
    const shown = await output(ran.parts);
    expect(showsPieceOf(shown, key, 8)).toBe(false);
    expect(shown.endsWith(`token=${HIDDEN_KEY}`)).toBe(true);
  });

  it("hides the start of a key at the end of a run that was killed with -9", async () => {
    const key = longKey(300);
    await keeping(key);
    const ran = await run("shell", `printf 'token=%s' ${key.slice(0, 150)}; kill -9 $$`);
    expect(ran.exit).toBe(137);
    const shown = await output(ran.parts);
    expect(showsPieceOf(shown, key, 8)).toBe(false);
    expect(shown.endsWith(`token=${HIDDEN_KEY}`)).toBe(true);
  });

  it("hides a key held inside a longer kept key that a running job has printed all but the end of", async () => {
    const inner = longKey(40);
    const outer = `host=db.internal;user=app;password=${inner};options=${longKey(110)}`;
    await keeping(inner, outer);
    const tail = await jobTail(Buffer.from(`x\n${outer.slice(0, -10)}`), true);
    expect(tail).toBe(`x\n${HIDDEN_KEY}`);
  });

  it("hides a key of characters that are not ASCII that a running job has printed to the middle of a character", async () => {
    const key = kanji(1200);
    await keeping(key);
    const tail = await jobTail(Buffer.from(key).subarray(0, 301), true);
    expect(tail).toBe(HIDDEN_KEY);
  });

  it("shows what follows a key of characters that are not ASCII whose bytes span the end of the room, cut in the middle of a character", async () => {
    // The room ends 3200 bytes before the end of what the job printed; the key is laid so that is inside one of its characters.
    const key = kanji(1200);
    expect((Buffer.byteLength(key) + 1 - 3200) % 3).not.toBe(0);
    await keeping(key);
    const tail = await jobTail(Buffer.concat([Buffer.from("x\n".repeat(KEPT_FORM_BYTES)), Buffer.from(key), Buffer.from("Z")]));
    expect(tail).toBe(`${HIDDEN_KEY}Z`);
  });

  it("shows the mark of a key a job wrote as UTF-16 that the end of the room cut through, in UTF-16, and what follows it whole", async () => {
    // The room ends 3200 bytes before the end of what the job printed, inside the key's 4000 bytes.
    const key = kanji(2000);
    await keeping(key);
    for (const order of ["le", "be"] as const) {
      const wide = (text: string): Buffer => (order === "le" ? Buffer.from(text, "utf16le") : Buffer.from(text, "utf16le").swap16());
      const tail = await jobTail(Buffer.concat([wide("x\n".repeat(KEPT_FORM_BYTES)), wide(key), wide("Z")]));
      // A listing shows a byte that is no text (the zero of a UTF-16 letter) as the replacement character.
      expect(tail.replaceAll("\uFFFD", "\u0000"), order).toBe(Buffer.concat([wide(HIDDEN_KEY), wide("Z")]).toString("latin1"));
    }
  });

  it("hides keys, of either alphabet, from a run's output and a job's, wherever the output is cut", async () => {
    const random = generator(20_261_104);
    const keys = [`K${kanji(300)}`, longKey(900), `${kanji(40)}${longKey(30)}`];
    await keeping(...keys);
    const filler = (size: number): string => {
      let text = "";
      while (text.length < size) {
        text += `${Math.floor(random() * 1e9)} ${random() < 0.2 ? "\n" : ""}`;
      }
      return text;
    };
    // Whole keys among the filler, and, where the output is cut or goes on, a key begun at the very end: a half key printed alone is not a key.
    const build = (size: number, begun: boolean): Buffer => {
      const pieces: Buffer[] = [];
      let held = 0;
      while (held < size) {
        const piece = Buffer.concat([Buffer.from(filler(Math.floor(random() * 6000))), Buffer.from(keys[Math.floor(random() * keys.length)] ?? "")]);
        pieces.push(piece);
        held += piece.length;
      }
      if (begun) {
        const whole = Buffer.from(keys[Math.floor(random() * keys.length)] ?? "");
        pieces.push(Buffer.from(filler(200)), whole.subarray(0, 1 + Math.floor(random() * (whole.length - 1))));
      }
      return Buffer.concat(pieces);
    };
    const leaks = (shown: string): boolean => keys.some((key) => showsPieceOf(shown, key, 8));
    for (let each = 0; each < 24; each++) {
      const size = 5_000 + Math.floor(random() * 120_000);
      expect(leaks(await jobTail(Buffer.concat([build(size, false), Buffer.from("\nEND\n")])))).toBe(false);
      expect(leaks(await jobTail(build(size, true), true))).toBe(false);
    }
    for (let each = 0; each < 6; each++) {
      const size = MAX_COMPUTER_OUTPUT_BYTES + Math.floor(random() * 60_000);
      expect(leaks(await ranOutput(build(size, false)))).toBe(false);
    }
  }, 240_000);
});

/** `length` characters that are not ASCII, none like another. */
function kanji(length: number): string {
  return Array.from({ length }, (_, index) => String.fromCodePoint(0x4e00 + index * 7)).join("");
}

/** A seeded random number in [0, 1) at each call (mulberry32), so a failing case comes again. */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}
