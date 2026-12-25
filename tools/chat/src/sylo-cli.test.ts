// One `sylo` command line from a terminal, against a stand-in Sylo on a real local socket: what it prints and where, and how it exits.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { FACT_HISTORY_MINOR, NOTES_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_AT, FakeSylo } from "./fake-sylo.ts";
import { UsageError } from "./options.ts";
import { runProgram } from "./sylo-cli.ts";

const TOKEN = "test-token-of-the-sylo-command-line";
let fake: FakeSylo;
let home: string;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "sylo-cli-"));
  fake = await FakeSylo.start([TOKEN]);
  fake.minor = NOTES_MINOR;
  fake.notes.push(
    { note: 2, version: 1, at: FAKE_AT, by: "you", text: "Bins go out on Tuesday" },
    { note: 1, version: 1, at: FAKE_AT, by: "sylo", text: "Ana's birthday is 12 May", topic: "People" },
  );
});

afterEach(async () => {
  await fake.stop();
  rmSync(home, { recursive: true, force: true });
});

function sink(): { readonly stream: PassThrough; readonly text: () => string } {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  return { stream, text: () => Buffer.concat(chunks).toString("utf8") };
}

async function sylo(...words: readonly string[]): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  const [output, errors] = [sink(), sink()];
  const code = await runProgram(["--url", fake.url, "--timeout", "5", ...words], {
    home,
    environ: { SYLO_DEV_TOKEN: TOKEN },
    output: output.stream,
    errors: errors.stream,
    program: "/opt/My Tools/sylo",
  });
  return { code, out: output.text(), err: errors.text() };
}

describe("sylo from a terminal", () => {
  it("prints the notes the person's Sylo keeps, as the command prints them, and exits 0", async () => {
    const { code, out, err } = await sylo("note", "list");
    expect(out).toBe("Read as: list, 10 a page, page 1.\n#2 Bins go out on Tuesday\n#1 Ana's birthday is 12 May\n");
    expect({ code, err }).toEqual({ code: 0, err: "" });
  });

  it("reads and changes nothing but the notes' list", async () => {
    await sylo("note", "list");
    expect(new Set(fake.received.map(({ frame }) => frame.type))).toEqual(new Set(["hello", "ping", "notes_list"]));
  });

  it("takes the command's own flags: a page, a limit and a topic in words with spaces", async () => {
    expect((await sylo("note", "list", "--limit", "1", "--page", "2")).out).toMatch(/^Read as: .*\n#1 Ana's birthday is 12 May\n$/u);
    expect((await sylo("note", "list", "--limit", "1")).out).toContain("--limit 1 --page 2");
    expect((await sylo("note", "list", "--topic", "people")).out).toMatch(/^Read as: .*\n#1 Ana's birthday is 12 May\n$/u);
    expect((await sylo("note", "list", "--topic", "my car's papers")).out).toContain(`No notes under the topic "my car's papers".`);
  });

  it("says the next page as a line that runs as it is, with the program and the options given before the command", async () => {
    const again = `'/opt/My Tools/sylo' --url ${fake.url} --timeout 5 note list`;
    const last = async (...words: readonly string[]) => (await sylo("note", "list", ...words)).out.trimEnd().split("\n").at(-1);
    const more = "More notes follow, so this page is not all of them. Next page: ";
    expect(await last("--limit", "1")).toBe(`${more}${again} --limit 1 --page 2`);
    fake.notes.unshift(
      { note: 4, version: 1, at: FAKE_AT, by: "you", text: "Call", topic: "Bo's $HOME" },
      { note: 3, version: 1, at: FAKE_AT, by: "you", text: "Ask $Bo", topic: "Bo's $HOME" },
    );
    expect(await last("--limit", "1", "--topic", "bo's $home")).toBe(`${more}${again} --topic 'bo'\\''s $home' --limit 1 --page 2`);
  });

  it("leaves a note that reads like the next page's line as it was written", async () => {
    const text = "More notes follow, so this page is not all of them. Next page: sylo note list --page 2";
    fake.notes.splice(0, 2, { note: 1, version: 1, at: FAKE_AT, by: "you", text: `Copied:\n${text}` });
    expect((await sylo("note", "list")).out).toBe(`Read as: list, 10 a page, page 1.\n#1 Copied:\n  ${text}\n`);
  });

  it("shows a page of long notes with its last line whole", async () => {
    fake.notes.splice(0, 2);
    for (let note = 12; note > 0; note -= 1) {
      fake.notes.push({ note, version: 1, at: FAKE_AT, by: "you", text: `${"w".repeat(730)}${note}` });
    }
    const output = sink();
    const io = { home, environ: { SYLO_DEV_TOKEN: TOKEN }, output: output.stream, errors: sink().stream, program: `/${"folder/".repeat(200)}sylo` };
    expect(await runProgram(["--url", fake.url, "note", "list"], io)).toBe(0);
    const out = output.text();
    expect(out).not.toContain("[cut:");
    expect(out).toMatch(/ note list (?:--limit 1 )?--page \d+\n$/u);
  });

  it("leaves out a note a newer one replaced, before it counts the page", async () => {
    fake.minor = FACT_HISTORY_MINOR;
    fake.notes.unshift({ note: 3, version: 2, at: FAKE_AT, by: "sylo", text: "Bins go out on Monday", faded: true, replacedBy: 2 });
    expect((await sylo("note", "list", "--limit", "1")).out).toContain("#2 Bins go out on Tuesday");
  });

  it("prints nothing that moves the cursor or restyles the terminal", async () => {
    fake.notes.splice(0, 2, { note: 1, version: 1, at: FAKE_AT, by: "sylo", text: "\u001b[2JThe gate\u0007" });
    expect((await sylo("note", "list")).out).toMatch(/\n#1 \[2JThe gate\n$/u);
  });

  it("shows the catalogue's own help without connecting", async () => {
    const list = await sylo("help", "note");
    expect(list).toMatchObject({ code: 0, err: "" });
    expect(list.out).toContain("sylo note list");
    expect((await sylo("note", "list", "--help")).out).toContain("--topic");
    expect(fake.received).toEqual([]);
  });

  it("says a command it does not carry out was not run, and exits 1 without connecting", async () => {
    for (const words of [
      ["note", "add", "--text", "The gate is green"],
      ["mail", "send", "--to", "ana@example.com", "--subject", "Hi", "--body", "Hello"],
    ]) {
      const { code, out, err } = await sylo(...words);
      expect({ code, out }, words.join(" ")).toEqual({ code: 1, out: "" });
      expect(err).toMatch(new RegExp(`^error not_here: .*sylo ${words[0]} ${words[1]}`, "u"));
    }
    expect(fake.received).toEqual([]);
  });

  it("exits 2 for a line that is no command, with what the command line says of it", async () => {
    const { code, out, err } = await sylo("note", "lst", "--nope");
    expect({ code, out }).toEqual({ code: 2, out: "" });
    expect(err).toMatch(/^error /u);
    expect((await sylo("note", "add", "--colour", "red")).code).toBe(2);
  });

  it("exits 3 when the Sylo speaks a newer protocol, and rejects a line with no command or an option it doesn't take", async () => {
    await expect(sylo()).rejects.toThrow(UsageError);
    await expect(sylo("--send", "hi", "note", "list")).rejects.toThrow(/--send/u);
    fake.welcomeWire = '{"v":2,"type":"welcome","minor":0,"latestSeq":0}';
    expect(await sylo("note", "list")).toMatchObject({ code: 3, out: "" });
  });

  it("exits 2 when the edge refuses the token", async () => {
    const errors = sink();
    const io = { home, environ: { SYLO_DEV_TOKEN: "another-token-than-the-one-it-takes" }, output: sink().stream, errors: errors.stream, program: "sylo" };
    expect(await runProgram(["--url", fake.url, "note", "list"], io)).toBe(2);
    expect(errors.text()).toContain("401");
    expect(errors.text()).not.toMatch(/lab device|another-token/u);
  });

  it("runs as a program of its own, and so does the line it prints for the next page", async () => {
    const program = join(home, "my sylo");
    symlinkSync(join(import.meta.dirname, "sylo-main.ts"), program);
    const run = async (command: string, args: readonly string[]) => {
      const child = spawn(command, args, { env: { PATH: process.env.PATH, HOME: home, SYLO_DEV_TOKEN: TOKEN }, stdio: ["ignore", "pipe", "pipe"] });
      const [output, errors] = [sink(), sink()];
      child.stdout.pipe(output.stream);
      child.stderr.pipe(errors.stream);
      const code = await new Promise((done, failed) => child.on("close", done).on("error", failed));
      expect({ code, err: errors.text() }).toEqual({ code: 0, err: "" });
      return output.text();
    };
    const first = await run(program, ["--url", fake.url, "note", "list", "--limit", "1"]);
    expect(first).toContain("\n#2 Bins go out on Tuesday\n");
    const [, next = ""] = first.match(/Next page: (.+)\n$/u) ?? [];
    expect(await run("/bin/sh", ["-c", next])).toBe("Read as: list, 1 a page, page 2.\n#1 Ana's birthday is 12 May\n");
  });
});
