// Your Sylo's computer in a real box (the browser-box spec, rules 160 to 166): a run in ~/Sylo as the box's user that writes a file, read back
// through the computer's own calls; a run past its seconds killed with its children; and a browser call made during a long run that the run
// doesn't hold up. It starts one box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1 (and
// `pnpm --filter @sylo/browser box build` first).
import { createHash } from "node:crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { COMPUTER_PART_BYTES, readBoxComputerFiles, readBoxComputerRun, readBoxComputerStream, readBoxComputerTaken } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, type Result, Sylo, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-computer-e2e";
const STEP_MS = 90_000;
const FOLDER = "/home/neko/Sylo";

const NO_PAGES = `import { createServer } from "node:https";
import { readFileSync } from "node:fs";
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => res.writeHead(404).end()).listen(8443);
`;

/** A run's call, its code in one part: the part-by-part code of more than 15000 bytes is the broker's own tests'. */
function runArgs(language: string, code: string, seconds: number): Record<string, string | number> {
  const bytes = Buffer.from(code);
  if (bytes.length > COMPUTER_PART_BYTES) {
    throw new Error("code of one part only here");
  }
  return { language, seconds, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url") };
}

describe.skipIf(!ENABLED)("your Sylo's computer in a box", () => {
  let test: TestBox;
  let sylo: Sylo;

  /** A call's text when it ends done; else a failure that says how it ended and what the broker logged last. */
  async function done(op: string, args: Record<string, string | number>, budgetMs = 60_000): Promise<string> {
    const result = await sylo.call(op, args, budgetMs);
    if (result.outcome === "done" && result.text !== undefined) {
      return result.text;
    }
    const log = await docker(["exec", NAME, "tail", "-n", "30", "/var/log/neko/broker.log"]).catch((error: unknown) => String(error));
    throw new Error(`${op} ended ${result.outcome} ${result.code ?? ""}\nThe broker's log:\n${log}`);
  }

  async function run(language: string, code: string, seconds: number) {
    const answer = readBoxComputerRun(await done("computer_run", runArgs(language, code, seconds), (seconds + 15) * 1000));
    if (answer === undefined) {
      throw new Error("not a run's answer");
    }
    const parts: Uint8Array[] = [];
    for (let part = 1; part <= answer.parts; part++) {
      parts.push(decodeBase64url(await done("computer_output", { part })) ?? new Uint8Array());
    }
    return { ...answer, printed: Buffer.concat(parts).toString("utf8") };
  }

  /** `docker exec` as the box's user, and how it ended. */
  const shell = (command: string): Promise<string> => docker(["exec", "-u", "neko", NAME, "sh", "-c", `${command} 2>&1; echo "exit=$?"`]);

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 15, port: 20_540, udpPort: 20_541, brokerPort: 20_542, pages: NO_PAGES });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "lists the computer's ops at the box's minor",
    async () => {
      const hello = await sylo.hello;
      expect(hello.minor).toBe(BOX_MINOR);
      for (const op of ["computer_run", "computer_output", "computer_files", "computer_put", "computer_file", "computer_take"]) {
        expect(hello.ops).toContain(op);
      }
    },
    STEP_MS,
  );

  it(
    "runs code in ~/Sylo as the box's user, with only PATH, HOME, LANG, BROWSER and the PWD the jail sets, and the file it wrote is listed and taken back",
    async () => {
      const code = [
        "import os, pwd, pandas",
        "open('made.txt', 'w').write(str(pandas.Series(range(101)).sum()))",
        "print(pwd.getpwuid(os.getuid()).pw_name, os.getcwd(), sorted(os.environ))",
        "assert os.environ['PWD'] == os.getcwd()",
      ].join("\n");
      const ran = await run("python", code, 60);
      expect(ran).toMatchObject({ exit: 0, stopped: false });
      // The last line: Debian's pandas may warn first of an optional module it would rather have newer.
      expect(ran.printed.trimEnd().split("\n").at(-1)).toBe(`neko ${FOLDER} ['BROWSER', 'HOME', 'LANG', 'PATH', 'PWD']`);
      expect(await shell(`stat -c '%U' ${FOLDER}/made.txt && cat ${FOLDER}/made.txt`)).toBe("neko\n5050exit=0\n");
      const listing = readBoxComputerFiles(await done("computer_files", {}));
      expect(listing?.files).toContainEqual({ path: "made.txt", size: 4 });
      expect(readBoxComputerTaken(await done("computer_file", { path: "made.txt" }))).toEqual({ size: 4, parts: 1 });
      expect(Buffer.from(decodeBase64url(await done("computer_take", { part: 1 })) ?? new Uint8Array()).toString("utf8")).toBe("5050");
      // A document put in comes back as written, and the answer counts the hidden values it kept: none here.
      expect(await done("computer_put", { name: "notes.md", part: 1, parts: 1, size: 5, data: Buffer.from("hello").toString("base64url") })).toBe(
        '{"put":5,"kept":0}',
      );
      expect(await shell(`cat ${FOLDER}/notes.md`)).toBe("helloexit=0\n");
    },
    STEP_MS,
  );

  it(
    "draws a chart with matplotlib with no display, and the PNG it saved is taken back",
    async () => {
      const code = ["import matplotlib.pyplot as plt", "plt.plot([1, 2, 3], [2, 4, 1])", "plt.savefig('chart.png')"].join("\n");
      expect(await run("python", code, 60)).toMatchObject({ exit: 0, stopped: false });
      // A chart is a few parts of 15000 bytes: the first starts with PNG's signature.
      expect(readBoxComputerTaken(await done("computer_file", { path: "chart.png" }))?.size).toBeGreaterThan(0);
      const first = Buffer.from(decodeBase64url(await done("computer_take", { part: 1 })) ?? new Uint8Array());
      expect(first.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    },
    STEP_MS,
  );

  it(
    "puts a file past 1 MiB in as a stream, owned by the box's user, the same bytes, and leaves no staged file (rules 204 and 205)",
    async () => {
      const bytes = Buffer.alloc(2 * 1_048_576 + 7, 0x5a);
      const parts = Math.ceil(bytes.length / COMPUTER_PART_BYTES);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const piece = (part: number): string => bytes.subarray((part - 1) * COMPUTER_PART_BYTES, part * COMPUTER_PART_BYTES).toString("base64url");
      const opened = readBoxComputerStream(await done("computer_put", { name: "big.bin", part: 1, parts, size: bytes.length, data: piece(1), sha256 }));
      expect(opened?.stream).toMatch(/^[0-9a-f]{32}$/u);
      let last = "";
      for (let part = 2; part <= parts; part++) {
        last = await done("computer_put", { name: "big.bin", part, parts, size: bytes.length, data: piece(part), stream: opened?.stream ?? "" });
      }
      expect(last).toBe(`{"put":${bytes.length}}`);
      expect(await shell(`stat -c '%U %s' ${FOLDER}/big.bin && sha256sum ${FOLDER}/big.bin | cut -c1-64 && ls -A ${FOLDER} | grep -c '^.sylo-put-'`)).toBe(
        `neko ${bytes.length}\n${sha256}\n0\nexit=1\n`,
      );
    },
    STEP_MS,
  );

  it(
    "stops a run past its seconds with every process it started, and leaves none of them running",
    async () => {
      // Stopped at its 2 seconds, not left to the 300 of its sleeps: the run answering at all, inside the step's own 90 s, is the proof.
      const ran = await run("shell", "sleep 301 & echo $!; sleep 302", 2);
      expect(ran).toMatchObject({ exit: 137, stopped: true });
      expect(Number(ran.printed.trim())).toBeGreaterThan(0);
      expect(await shell("pgrep -f 'sleep 30[12]'")).toBe("exit=1\n");
    },
    STEP_MS,
  );

  it(
    "answers a browser call made during a long run at once, and the run after",
    async () => {
      const results: string[] = [];
      const running = sylo.call("computer_run", runArgs("shell", "sleep 8; echo slept", 30), 45_000).then((result: Result) => {
        results.push(`run ${result.outcome}`);
        return result;
      });
      // The run has started by now: the next call of the computer's line would wait for it, and the task's line doesn't.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const observed = await sylo.call("observe", {}, 10_000);
      results.push(`observe ${observed.outcome}`);
      const tabs = await sylo.call("tabs_list", {}, 10_000);
      results.push(`tabs ${tabs.outcome}`);
      const ran = await running;
      expect(results).toEqual(["observe done", "tabs done", "run done"]);
      const answer = readBoxComputerRun(ran.text ?? "");
      expect(answer).toMatchObject({ exit: 0, stopped: false });
      expect(answer?.ms).toBeGreaterThanOrEqual(8000);
    },
    STEP_MS,
  );
});
