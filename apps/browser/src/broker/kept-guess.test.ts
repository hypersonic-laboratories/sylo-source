// What hiding a key at an end tells of the key (the browser-box spec, rule 192): the end of a file, of a run's output and of a job's, and the two cuts the
// box makes itself. Whoever writes a guess there and reads it back must not learn a letter from whether it is hidden.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBase64url } from "@sylo/protocol/base64url";
import {
  COMPUTER_PART_BYTES,
  MAX_COMPUTER_JOB_TAIL,
  MAX_COMPUTER_OUTPUT_BYTES,
  readBoxComputerJobStarted,
  readBoxComputerJobs,
  readBoxComputerRun,
  readBoxComputerTaken,
} from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunningCall } from "./calls.ts";
import { Computer } from "./computer.ts";
import { HIDDEN_KEY, KEPT_FORM_BYTES, KeptStore } from "./kept.ts";

const POSIX = process.platform !== "win32";
/** A key whose first eight characters anyone knows, as many services' are; what follows is what must not be told. */
const VALUE = "acme_sk_quick-brown-fox-jumps";
const KNOWN = VALUE.slice(0, 8);
/** A long key a program prints whole: its mark is much shorter, which is what brings a cut into what is shown. */
const LONG = Array.from({ length: 4000 }, (_, at) => String.fromCharCode(97 + ((at * 7 + (at >> 3) * 5 + (at >> 6)) % 26))).join("");

const MIDDLE = LONG.slice(100, 500);

let root: string;
let folder: string;
let computer: Computer;
let next = 1;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "sylo-kept-guess-"));
  folder = join(root, "home", "Sylo");
  mkdirSync(folder, { recursive: true });
  const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
  await kept.keep("acme", VALUE, "https://example.com");
  await kept.keep("long", LONG, "https://example.com");
  await kept.keep("middle", MIDDLE, "https://example.com");
  computer = new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, interpreters: { shell: "bash" }, kept });
});

afterEach(() => {
  computer.stop();
  rmSync(root, { recursive: true, force: true });
});

function send(op: string, args: Record<string, unknown>): Promise<string> {
  const call: RunningCall = {
    callId: `c${next++}`,
    op,
    args,
    deadline: Date.now() + 60_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor: 33,
  };
  return computer.call(call);
}

async function gathered(op: string, parts: number): Promise<string> {
  const pieces: Uint8Array[] = [];
  for (let part = 1; part <= parts; part++) {
    pieces.push(decodeBase64url(await send(op, { part })) ?? new Uint8Array());
  }
  return Buffer.concat(pieces).toString("utf8");
}

const shell = (code: string): Record<string, unknown> => {
  const bytes = Buffer.from(code);
  expect(bytes.length).toBeLessThanOrEqual(COMPUTER_PART_BYTES);
  return { language: "shell", seconds: 30, part: 1, parts: 1, size: bytes.length, data: bytes.toString("base64url") };
};

/** What a read of a file that holds `text` shows. */
async function fileShows(text: string | Uint8Array): Promise<string> {
  writeFileSync(join(folder, "guess.txt"), text);
  return gathered("computer_take", readBoxComputerTaken(await send("computer_file", { path: "guess.txt" }))?.parts ?? 0);
}

/** What a run that prints `text` shows. */
async function runShows(text: string): Promise<string> {
  writeFileSync(join(root, "print.txt"), text);
  return gathered("computer_output", readBoxComputerRun(await send("computer_run", shell(`cat '${join(root, "print.txt")}'`)))?.parts ?? 0);
}

/** The tail of a job that prints `text`, listed while it goes on or, with `isOver`, once it ended. */
async function jobShows(text: string, isOver: boolean): Promise<string> {
  writeFileSync(join(root, "print.txt"), text);
  const mark = join(root, `printed-${next++}`);
  const code = `cat '${join(root, "print.txt")}'; touch '${mark}'${isOver ? "" : "; sleep 60"}`;
  const id = readBoxComputerJobStarted(await send("computer_run", { ...shell(code), background: "yes" }));
  let tail = "";
  let last: string | undefined;
  // Settled: the same tail twice, with all of it read.
  while (tail === "" || tail !== last) {
    last = tail;
    await new Promise((resolve) => setTimeout(resolve, 60));
    const job = readBoxComputerJobs(await send("computer_jobs", {}))?.find((each) => each.id === id);
    tail = isOver && job?.state === "running" ? "" : (job?.tail ?? "");
  }
  await send("computer_jobs", { stop: id });
  return tail;
}

/** The right next letters of the key after what is known, from one to seven, and the same with the last, or all of them, wrong. */
const GUESSES = Array.from({ length: 7 }, (_, at) => {
  const right = VALUE.slice(8, 9 + at);
  return { right, wrong: [`${right.slice(0, -1)}~`, "~".repeat(right.length)] };
});

describe.skipIf(!POSIX)("a guess at a kept key, written at an end and read back, is answered the same right or wrong (rule 192)", () => {
  it("at the end of a file", async () => {
    for (const { right, wrong } of GUESSES) {
      const shown = await fileShows(`T=${KNOWN}${right}`);
      expect(shown, right).toBe(`T=${HIDDEN_KEY}`);
      for (const guess of wrong) {
        expect(await fileShows(`T=${KNOWN}${guess}`), guess).toBe(shown);
      }
    }
  });

  it("at the end of a file, beside another kept value that holds the letter tried", async () => {
    const other = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
    for (const letter of [VALUE.charAt(8), "z"]) {
      const chosen = `${KNOWN.slice(1)}${letter}`;
      await other.keep("chosen", chosen, "https://example.com");
      expect(await fileShows(`T=${KNOWN.charAt(0)}${chosen}`), letter).toBe(`T=${HIDDEN_KEY}`);
    }
  });

  it("at the end of a file, in every form the key is looked for in", async () => {
    const wide = (text: string): Buffer => Buffer.from(text, "utf16le");
    const forms: Record<string, (text: string) => string | Buffer> = {
      hex: (text) => Buffer.from(text).toString("hex"),
      base64: (text) => Buffer.from(text).toString("base64").replace(/=+$/u, ""),
      "base64 after a user's name": (text) => Buffer.from(`u:${text}`).toString("base64").replace(/=+$/u, ""),
      upper: (text) => text.toUpperCase(),
      "UTF-16": wide,
      "UTF-16 of hex": (text) => wide(Buffer.from(text).toString("hex")),
      "UTF-16, big-endian, one byte off": (text) => Buffer.concat([Buffer.from("x"), wide(text).swap16()]),
      "UTF-16, one byte off": (text) => Buffer.concat([Buffer.from("x"), wide(text)]),
    };
    for (const [name, form] of Object.entries(forms)) {
      // From four known characters on: a form that takes more bytes for a character must not tell of fewer characters.
      for (const [known, more] of [
        [KNOWN, 1],
        [KNOWN, 4],
        [KNOWN.slice(0, 4), 1],
        [KNOWN.slice(0, 6), 1],
      ] as const) {
        const right = VALUE.slice(0, known.length + more);
        // The wrong letter is shown where the guess is shown, so what is compared is whether the end is hidden.
        const isHidden = async (text: string): Promise<string> => {
          const shown = (await fileShows(form(text))).replaceAll("\0", "");
          return shown.includes(HIDDEN_KEY) ? shown : "shown";
        };
        expect(await isHidden(`${right.slice(0, -1)}~`), `${name}, ${known.length} and ${more}`).toBe(await isHidden(right));
      }
    }
  });

  it("at the end of a run's output and of a job's, still going or ended", async () => {
    for (const { right, wrong } of [GUESSES[0], GUESSES[4]] as (typeof GUESSES)[number][]) {
      expect(await runShows(`T=${KNOWN}${right}`)).toBe(`T=${HIDDEN_KEY}`);
      expect(await runShows(`T=${KNOWN}${wrong[0]}`)).toBe(`T=${HIDDEN_KEY}`);
      for (const isOver of [false, true]) {
        expect(await jobShows(`T=${KNOWN}${right}`, isOver)).toBe(`T=${HIDDEN_KEY}`);
        expect(await jobShows(`T=${KNOWN}${wrong[0]}`, isOver)).toBe(`T=${HIDDEN_KEY}`);
      }
    }
  });

  it("at the cut the box makes at the end of a long run", async () => {
    // The long key's marks bring the box's own cut into what is shown; the guess stands just before it, and the output goes on after it.
    const held = MAX_COMPUTER_OUTPUT_BYTES + KEPT_FORM_BYTES;
    const keys = `${LONG}\n`.repeat(40);
    const shows = async (guess: string): Promise<string> => {
      const text = await runShows(`${keys}${".".repeat(held - keys.length - guess.length)}${guess}${"!".repeat(5000)}`);
      return text.replace(guess, "?".repeat(guess.length));
    };
    expect(await shows(`${KNOWN}~`)).toBe(await shows(VALUE.slice(0, 9)));
  }, 60_000);

  it("at the cut the box makes at the start of a job's latest output", async () => {
    // The latest 3200 bytes hold fewer than the 800 characters a listing shows, so what stands just before them would show.
    const latest = `${MIDDLE}${"\u{1F511}".repeat(700)}`;
    expect(Buffer.byteLength(latest)).toBe(4 * MAX_COMPUTER_JOB_TAIL);
    const shows = async (guess: string): Promise<string> => jobShows(`${".".repeat(KEPT_FORM_BYTES + 100)}${guess}${latest}`, true);
    expect(await shows(VALUE.slice(0, 9))).toBe(`${HIDDEN_KEY}${"\u{1F511}".repeat(700)}`);
    expect(await shows(`${KNOWN}~`)).toBe(await shows(VALUE.slice(0, 9)));
  });
});
