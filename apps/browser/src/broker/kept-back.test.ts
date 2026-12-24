// A whole file written over one with a hidden key in it (the browser-box spec, rule 164): the key stays where its mark stands as it stood, and goes nowhere
// else, neither into another file nor to another place of its own.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { COMPUTER_KEPT_PUT_MINOR, COMPUTER_PART_BYTES, readBoxComputerPutKept, readBoxComputerTaken } from "@sylo/protocol/box/ops";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunningCall } from "./calls.ts";
import { Computer } from "./computer.ts";
import { HIDDEN_KEY, KeptStore } from "./kept.ts";
import { keysBack } from "./kept-back.ts";

const POSIX = process.platform !== "win32";
// biome-ignore lint/security/noSecrets: a made-up key
const PAY = "pay-key-0123456789abcdef";
// biome-ignore lint/security/noSecrets: a made-up key
const MAIL = "mail-key-fedcba9876543210";

let root: string;
let folder: string;
let computer: Computer;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "sylo-kept-back-"));
  folder = join(root, "home", "Sylo");
  mkdirSync(folder, { recursive: true });
  const kept = new KeptStore(join(root, "home", ".config", "sylo", "secrets"));
  await kept.keep("pay", PAY, "https://example.com");
  await kept.keep("mail", MAIL, "https://example.org");
  computer = new Computer({ bare: true, folder, home: join(root, "home"), scratch: root, kept });
});

afterEach(() => {
  computer.stop();
  rmSync(root, { recursive: true, force: true });
});

function send(op: string, args: Record<string, unknown>, minor = COMPUTER_KEPT_PUT_MINOR): Promise<string> {
  const call: RunningCall = {
    callId: "c",
    op,
    args,
    deadline: Date.now() + 60_000,
    cancelled: new AbortController().signal,
    connection: 1,
    minor,
  };
  return computer.call(call);
}

/** `text` written whole over `path`, as `sylo computer write` sends it: the box's answer. */
async function write(path: string, text: string, minor?: number): Promise<string> {
  const bytes = Buffer.from(text);
  const parts = Math.max(1, Math.ceil(bytes.length / COMPUTER_PART_BYTES));
  let answer = "";
  for (let part = 1; part <= parts; part++) {
    const data = bytes.subarray((part - 1) * COMPUTER_PART_BYTES, part * COMPUTER_PART_BYTES).toString("base64url");
    answer = await send("computer_put", { name: path, part, parts, size: bytes.length, data }, minor);
  }
  return answer;
}

async function read(path: string): Promise<string> {
  const parts = readBoxComputerTaken(await send("computer_file", { path }))?.parts ?? 0;
  const pieces: Uint8Array[] = [];
  for (let part = 1; part <= parts; part++) {
    pieces.push(decodeBase64url(await send("computer_take", { part })) ?? new Uint8Array());
  }
  return Buffer.concat(pieces).toString("utf8");
}

const place = (path: string, text: string | Buffer): void => writeFileSync(join(folder, path), text);
const holds = (path: string): string => readFileSync(join(folder, path), "utf8");

/** A file of `before` read, changed by `change` as a reader of it would, and written back whole: what the file then holds, and how many keys were kept. */
async function rewritten(before: string, change: (shown: string) => string): Promise<{ readonly file: string; readonly kept: number }> {
  place("a.txt", before);
  const answer = await write("a.txt", change(await read("a.txt")));
  return { file: holds("a.txt"), kept: readBoxComputerPutKept(answer) };
}

describe.skipIf(!POSIX)("a file written whole over one that was read with a hidden key (rule 164)", () => {
  it("keeps each key in the lines that still have it, whatever changes around them, with the file's mode", async () => {
    place(".env", `# app\nPAY=${PAY}\nPORT=1\nMAIL="${MAIL}"\n`);
    chmodSync(join(folder, ".env"), 0o600);
    const shown = await read(".env");
    expect(shown).toBe(`# app\nPAY=${HIDDEN_KEY}\nPORT=1\nMAIL="${HIDDEN_KEY}"\n`);
    const text = `MAIL="${HIDDEN_KEY}" # for sending\nHOST=x\nPAY=${HIDDEN_KEY}\nPORT=2\n`;
    // The size is of the text as it was sent: nothing in the answer is of the key.
    expect(await write(".env", text)).toBe(JSON.stringify({ put: Buffer.byteLength(text), kept: 2 }));
    expect(holds(".env")).toBe(`MAIL="${MAIL}" # for sending\nHOST=x\nPAY=${PAY}\nPORT=2\n`);
    expect(statSync(join(folder, ".env")).mode & 0o777).toBe(0o600);
    expect(await read(".env")).toBe(text);
    expect(readdirSync(folder)).toEqual([".env"]);
  });

  it("keeps the bytes the file has, in the form it has the key in, and a key in JSON whose line gets a comma", async () => {
    const encoded = Buffer.from(PAY).toString("base64");
    const { file, kept } = await rewritten(`{\n  "auth": "${encoded}"\n}\n`, (shown) => shown.replace(`"\n}`, `",\n  "port": 1\n}`));
    expect({ file, kept }).toEqual({ file: `{\n  "auth": "${encoded}",\n  "port": 1\n}\n`, kept: 1 });
  });

  it("keeps a key that is all of its line, or has no name before it, only on a line that is the same", async () => {
    expect(await rewritten(`${PAY}\n`, (shown) => shown)).toEqual({ file: `${PAY}\n`, kept: 1 });
    expect(await rewritten(`- ${PAY}\n`, () => `- ${HIDDEN_KEY} is how a key reads\n`)).toEqual({ file: `- ${HIDDEN_KEY} is how a key reads\n`, kept: 0 });
  });

  it("puts a key nowhere it was not: another name in the file, one place more than it had, another file, a link, a new file", async () => {
    const moved = `GREETING=${HIDDEN_KEY}\nPAY=\n`;
    expect(await rewritten(`GREETING=hi\nPAY=${PAY}\n`, () => moved)).toEqual({ file: moved, kept: 0 });
    // Twice on such a line, and nothing says which is the one it had.
    const twice = `PAY=${HIDDEN_KEY}\n\nPAY=${HIDDEN_KEY}\n`;
    expect(await rewritten(`A=1\nPAY=${PAY}\nB=2\n`, () => twice)).toEqual({ file: twice, kept: 0 });
    // The one whose lines around it are the ones it had is.
    const { file } = await rewritten(`A=1\nPAY=${PAY}\nB=2\n`, (shown) => `${shown}C=3\nPAY=${HIDDEN_KEY}\n`);
    expect(file).toBe(`A=1\nPAY=${PAY}\nB=2\nC=3\nPAY=${HIDDEN_KEY}\n`);

    place(".env", `PAY=${PAY}\n`);
    for (const path of ["public.js", "app/.env"]) {
      expect(readBoxComputerPutKept(await write(path, `PAY=${HIDDEN_KEY}\n`)), path).toBe(0);
      expect(holds(path), path).toBe(`PAY=${HIDDEN_KEY}\n`);
    }
    symlinkSync(join(folder, ".env"), join(folder, "link"));
    expect(readBoxComputerPutKept(await write("link", `PAY=${HIDDEN_KEY}\n`))).toBe(0);
    expect(holds("link")).toBe(`PAY=${HIDDEN_KEY}\n`);
    expect(holds(".env")).toBe(`PAY=${PAY}\n`);
  });

  it("tells keys whose lines read alike apart by the lines around them, and never puts one in the other's place", async () => {
    const service = (name: string, key: string, port = 1): string => `  ${name}:\n    environment:\n      - API_KEY=${key}\n    port: ${port}\n`;
    const both = `services:\n${service("pay", PAY)}${service("mail", MAIL)}`;
    // One changed, the first gone, the order turned.
    expect((await rewritten(both, (shown) => shown.replace("port: 1", "port: 2"))).file).toBe(`services:\n${service("pay", PAY, 2)}${service("mail", MAIL)}`);
    expect((await rewritten(both, () => `services:\n${service("mail", HIDDEN_KEY)}`)).file).toBe(`services:\n${service("mail", MAIL)}`);
    expect((await rewritten(both, () => `services:\n${service("mail", HIDDEN_KEY)}${service("pay", HIDDEN_KEY)}`)).file).toBe(
      `services:\n${service("mail", MAIL)}${service("pay", PAY)}`,
    );
    // A third that is as like one as the other gets neither.
    const third = await rewritten(both, (shown) => `${shown}  new:\n    environment:\n      - API_KEY=${HIDDEN_KEY}\n    other: 1\n`);
    expect(third).toEqual({ file: `${both}  new:\n    environment:\n      - API_KEY=${HIDDEN_KEY}\n    other: 1\n`, kept: 2 });
  });

  it("puts no key on a line of the same name that had something else, in another part of the file", async () => {
    const before = `server:\n  key: ${PAY}\n  port: 1\npublic:\n  key: hello\n`;
    const moved = `server:\n  key: none\n  port: 1\npublic:\n  key: ${HIDDEN_KEY}\n`;
    expect(await rewritten(before, () => moved)).toEqual({ file: moved, kept: 0 });
    expect(await rewritten(before, (shown) => shown.replace("hello", "bye"))).toEqual({ file: before.replace("hello", "bye"), kept: 1 });
  });

  it("puts neither of two keys back where the lines above say one and the lines below the other", async () => {
    const before = `list:\n  - key: ${PAY}\n    for: pay\n  - key: ${MAIL}\n    for: mail\n`;
    const turned = `list:\n  - key: ${HIDDEN_KEY}\n    for: mail\n  - key: ${HIDDEN_KEY}\n    for: pay\n`;
    const { file } = await rewritten(before, () => turned);
    expect(file.split("\n")[1]).toBe(`  - key: ${HIDDEN_KEY}`);
    expect(file).not.toContain(`${PAY}\n    for: mail`);
    expect(file).not.toContain(`${MAIL}\n    for: pay`);
    // Left in their order they both stay, whatever else changes.
    expect((await rewritten(before, (shown) => `# keys\n${shown}more: 1\n`)).file).toBe(`# keys\n${before}more: 1\n`);
  });

  it("leaves a mark that was only text in the file as text, beside a key that stays", async () => {
    const before = `PAY=${PAY}\nOLD=${HIDDEN_KEY}\n`;
    expect(await rewritten(before, (shown) => `${shown}X=1\n`)).toEqual({ file: `${before}X=1\n`, kept: 1 });
  });

  it("puts back no beginning of a key that a read of the new file would show, and keeps one that is still the file's end", async () => {
    const begun = `A=1\nPAY=${PAY.slice(0, 14)}`;
    expect(await rewritten(begun, (shown) => `${shown}\nB=2 and more after it\n`)).toEqual({
      file: `A=1\nPAY=${HIDDEN_KEY}\nB=2 and more after it\n`,
      kept: 0,
    });
    expect(await rewritten(begun, (shown) => shown.replace("A=1", "A=2"))).toEqual({ file: `A=2\nPAY=${PAY.slice(0, 14)}`, kept: 1 });
    // A right letter of a guess at the end goes back or not as a wrong one does.
    for (const guess of [PAY.slice(0, 9), `${PAY.slice(0, 8)}~`]) {
      expect((await rewritten(`PAY=${guess}`, (shown) => `${shown}\nmore than a few letters\n`)).kept, guess).toBe(0);
      expect((await rewritten(`PAY=${guess}`, (shown) => `B=1\n${shown}`)).kept, guess).toBe(1);
    }
  });

  it("writes a text with no mark, and any text for a Sylo of an earlier minor, as a put always did", async () => {
    place(".env", `PAY=${PAY}\n`);
    expect(await write(".env", "PAY=\n")).toBe('{"put":5,"kept":0}');
    expect(holds(".env")).toBe("PAY=\n");
    place(".env", `PAY=${PAY}\n`);
    const text = `PAY=${HIDDEN_KEY}\n`;
    expect(await write(".env", text, COMPUTER_KEPT_PUT_MINOR - 1)).toBe(JSON.stringify({ put: text.length }));
    expect(holds(".env")).toBe(text);
  });

  it("puts no key back once its work is used up, as a line not looked at may be the one a mark was meant for", () => {
    const names = Array.from({ length: 4200 }, (_, at) => `NAME_${at}=`);
    const last = "LAST=";
    const lines = [...names.map((name) => `${name}k`), `${last}k`, "# public", `${last}public`];
    const starts = lines.map((_, at) => lines.slice(0, at).reduce((sum, line) => sum + line.length + 1, 0));
    const places = [...names, last].map((name, at) => {
      const start = (starts[at] as number) + name.length;
      return { start, end: start + 1, charset: "utf8" as const };
    });
    const marks = (each: readonly string[]): Buffer => Buffer.from(each.map((name) => `${name}${HIDDEN_KEY}\n`).join(""));
    const file = Buffer.from(`${lines.join("\n")}\n`);
    // On its own the last mark is as like the public line as the key's, and none goes back; with the work spent on the others it is no different.
    const ending = Buffer.concat([Buffer.from("# public\n"), marks([last])]);
    expect(keysBack(file, places, ending)).toHaveLength(0);
    const text = Buffer.concat([marks(names), ending]);
    const back = keysBack(file, places, text);
    expect(back.length).toBeGreaterThan(3000);
    expect(back.some(({ at }) => at > text.indexOf(last))).toBe(false);
  });

  it("answers a file of nothing but marks, each as like the others, without holding the box", () => {
    const line = "PAY=k\n";
    const file = Buffer.from(line.repeat(100_000));
    const places = Array.from({ length: 100_000 }, (_, at) => ({ start: at * line.length + 4, end: at * line.length + 5, charset: "utf8" as const }));
    const text = Buffer.from(`PAY=${HIDDEN_KEY}\n`.repeat(40_000));
    expect(keysBack(file, places, text)).toHaveLength(40_000);
    // Two keys by turns: each mark is as like many of both, so none goes back.
    for (let at = 0; at < file.length; at += 2 * line.length) {
      file[at + 4] = 0x6a;
    }
    expect(keysBack(file, places, text)).toHaveLength(0);
  });
});
