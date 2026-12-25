// `sylo computer exec|read|write|edit --computer <name>`: the coder's hands on a computer the person connected, through the host's `code_exec`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Computer, Hands, HostAnswer, HostCall, HostView } from "../context.ts";
import { syloCommandLine } from "./catalog.ts";
import { COMPUTER } from "./computer.ts";
import { session } from "./session.fixture.ts";

const OPS = ["code_exec", "code_folders", "files_list"];

function host(extra: Partial<HostView> = {}): HostView {
  const offline = extra.state === "offline";
  return { id: "mac-1", ...(offline ? {} : { name: "Studio" }), state: "ready", since: 0, ops: OPS, chosen: false, ...extra };
}

function hands(
  hosts: readonly HostView[],
  answer: (call: HostCall) => HostAnswer = () => ({ outcome: "done", text: "ok", grant: "policy" }),
): Hands & { readonly calls: HostCall[]; readonly used: string[] } {
  const calls: HostCall[] = [];
  const used: string[] = [];
  return {
    calls,
    used,
    macs: async () => hosts,
    use: async (ref) => {
      used.push(ref);
      const found = hosts.find((each) => each.id === ref);
      if (found === undefined) {
        throw new Error("no such host");
      }
      return found;
    },
    call: async (request) => {
      calls.push(request);
      return answer(request);
    },
    waitForMac: async () => "online",
  };
}

/** The box must never be reached by a command that names a connected computer. */
const BOX: Computer = new Proxy({} as Computer, {
  get: (_target, name) => () => {
    throw new Error(`the box was reached: ${String(name)}`);
  },
});

/** A line where the person has computers linked, so `sylo mac` is in it: a `--computer` call is carried out as `mac code-exec`. */
const WITH_HANDS = syloCommandLine({ testActions: true, hands: true });
const WITHOUT_HANDS = syloCommandLine({ testActions: true });

const ask = (hosts: readonly HostView[], line: string, answer?: (call: HostCall) => HostAnswer, commandLine = WITH_HANDS) => {
  const h = hands(hosts, answer);
  return session({ hands: h, computer: BOX, commandLine })
    .run(`sylo computer ${line}`)
    .then((text) => ({ text, h }));
};

describe("sylo computer --computer: a connected computer's hands", () => {
  test("every coder command that can name a computer has the one --computer flag", () => {
    for (const action of ["exec", "read", "write", "edit"]) {
      const flags = COMPUTER.commands.find((command) => command.definition.action === action)?.definition.flags?.map((flag) => flag.name);
      expect(flags, action).toContain("computer");
    }
    // `run` is the older one-shot run of the box alone, and `jobs` watches the box's jobs: neither takes it.
    for (const action of ["run", "jobs"]) {
      const flags = COMPUTER.commands.find((command) => command.definition.action === action)?.definition.flags?.map((flag) => flag.name);
      expect(flags, action).not.toContain("computer");
    }
  });

  test("exec runs there as code_exec in the folder given, at most 120 seconds, and not on the box", async () => {
    const { text, h } = await ask([host()], 'exec --computer Studio --in "~/Developer/app" --yield 60 --code "npm test"');
    expect(new Set(h.used)).toEqual(new Set(["mac-1"]));
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ op: "code_exec", args: { language: "shell", code: "npm test", folder: "~/Developer/app", seconds: 60, changes: true } });
    expect(text).toContain("ok");
  });

  test("an offline computer is told offline, nothing is sent, and no other is chosen in its place", async () => {
    const { text, h } = await ask([host({ id: "mac-1", state: "offline" }), host({ id: "mac-2", name: "Laptop" })], 'exec --computer Studio --code "ls"');
    expect(text).toContain("error unavailable");
    expect(text).toContain("Online: Laptop");
    expect(text).toContain("1 linked computer is offline");
    expect(text).toContain("Leave out --computer");
    expect(h.calls).toEqual([]);
    expect(h.used).toEqual([]);
  });

  test("with every computer offline it says so, and a computer that lists no code_exec is not used", async () => {
    const away = await ask([host({ state: "offline", ops: [] })], 'exec --computer Studio --code "ls"');
    expect(away.text).toContain("No connected computer is online");
    const old = await ask([host({ ops: ["files_list"] })], 'exec --computer Studio --code "ls"');
    expect(old.text).toContain("does not take programs from your Sylo yet");
    expect(old.h.calls).toEqual([]);
  });

  test("a name two online computers share is refused, and an id picks one", async () => {
    const both = [host({ id: "a" }), host({ id: "b" })];
    expect((await ask(both, 'exec --computer Studio --code "ls"')).text).toContain("More than one online computer has that name");
    const byId = await ask(both, 'exec --computer b --code "ls"');
    expect(new Set(byId.h.used)).toEqual(new Set(["b"]));
  });

  test("read, write and edit are programs on the computer that carry the path and the text, and the host's refusal is the model's", async () => {
    const read = await ask([host()], "read --computer Studio --path notes/a.txt --from 3");
    expect(read.h.calls[0]).toMatchObject({ op: "code_exec", args: { language: "python" } });
    expect(String(read.h.calls[0]?.args.code)).toContain('"notes/a.txt"');
    expect(read.h.calls[0]?.args.changes).toBeUndefined();
    const wrote = await ask([host()], 'write --computer Studio --path out/x.py --text "print(1)"');
    expect(wrote.h.calls[0]).toMatchObject({ op: "code_exec", args: { changes: true } });
    expect(String(wrote.h.calls[0]?.args.code)).toContain(btoa("print(1)"));
    const edited = await ask([host()], 'edit --computer Studio --path out/x.py --old "1" --new "2"');
    expect(edited.h.calls[0]).toMatchObject({ op: "code_exec", args: { changes: true } });
    const refused = await ask([host()], 'write --computer Studio --path out/x.py --text "x"', () => ({ outcome: "refused", code: "not_allowed" }));
    expect(refused.text).toContain("error");
  });

  test("a write too long for one program is refused with the way on, before anything is sent", async () => {
    const { text, h } = await ask([host()], `write --computer Studio --path big.txt --text "${"x".repeat(4100)}"`);
    expect(text).toContain("limit_reached");
    expect(h.calls).toEqual([]);
  });

  // Breaks if the word on the marks is part of the program: a write near its limit was then refused for holding one.
  test("a mark in the text takes no room of the program's, and a write that was refused says nothing of it", async () => {
    // 3 bytes a character: as long as a text of them can be and still fit the program
    const write = (words: string) =>
      ask([host()], `write --computer Studio --path a.txt --text "${words}"`, () => ({ outcome: "refused", code: "not_allowed" }));
    const mark = "[a secret, hidden]";
    let most = 2_000;
    while ((await write("€".repeat(most + 1))).h.calls.length === 1) {
      most += 1;
    }
    const { text, h } = await write(`${mark}${"€".repeat(most - mark.length / 3)}`);
    expect(h.calls).toHaveLength(1);
    expect(text).not.toContain("plain text");
  });

  test("what comes back is hidden: a sign-in token and an authorization header's value", async () => {
    const token = `gh${"p"}_${"A1b2".repeat(9)}`;
    const { text } = await ask([host()], 'exec --computer Studio --code "env"', () => ({
      outcome: "done",
      text: `GH=${token}\nAuthorization: Bearer abc.def.ghi`,
      grant: "policy",
    }));
    expect(text).not.toContain(token);
    expect(text).not.toContain("abc.def.ghi");
  });

  test("where the line has no sylo mac it is never run: the computer is reached as mac code-exec or not at all", async () => {
    const { text, h } = await ask([host()], 'exec --computer Studio --code "ls"', undefined, WITHOUT_HANDS);
    expect(text).toContain("cannot run a program on their computer");
    expect(h.calls).toEqual([]);
  });

  test("with --computer left out, the box is the target and the host is never called", async () => {
    const h = hands([host()]);
    const box: Computer = {
      ...BOX,
      start: async () => ({ id: "j1-a1b2c3", fresh: false }),
      jobs: async () => [{ id: "j1-a1b2c3", state: "ended", ms: 5, exitCode: 0, tail: "hi\n" }],
    };
    const text = await session({ hands: h, computer: box }).run('sylo computer exec --code "echo hi"');
    expect(text).toContain("exited with code 0");
    expect(h.calls).toEqual([]);
  });

  test("the programs it sends do what the command says when python runs them: write by rename, edit once, read a window", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sylo-connected-"));
    try {
      const sent = async (line: string): Promise<string> => {
        const { h } = await ask([host()], line);
        return execFileSync("python3", ["-I", "-c", String(h.calls[0]?.args.code)], { cwd: dir, encoding: "utf8" });
      };
      expect(await sent('write --computer Studio --path sub/a.txt --text "one\ntwo ünï\nthree\n"')).toContain("Wrote");
      expect(readFileSync(join(dir, "sub/a.txt"), "utf8")).toBe("one\ntwo ünï\nthree\n");
      expect(await sent('edit --computer Studio --path sub/a.txt --old "two" --new "2"')).toContain("Edited");
      expect(readFileSync(join(dir, "sub/a.txt"), "utf8")).toBe("one\n2 ünï\nthree\n");
      writeFileSync(join(dir, "twice.txt"), "x x");
      const { h } = await ask([host()], 'edit --computer Studio --path twice.txt --old "x" --new "y"');
      expect(() => execFileSync("python3", ["-I", "-c", String(h.calls[0]?.args.code)], { cwd: dir, stdio: "pipe" })).toThrow(/2 times/);
      expect(readFileSync(join(dir, "twice.txt"), "utf8")).toBe("x x");
      const plain = await sent('write --computer Studio --path sub/b.txt --text "x"');
      expect(plain.trim()).toBe("Wrote 1 bytes to sub/b.txt.");
      // What it prints is what the answer's word on hidden marks follows.
      const marks = 'write --computer Studio --path sub/b.txt --text "Cookie: [a secret, hidden]\nT=[a token, hidden]"';
      const printed = await sent(marks);
      const { text: marked } = await ask([host()], marks, () => ({ outcome: "done", text: printed, grant: "policy" }));
      expect(marked).toContain("bytes to sub/b.txt. [a secret, hidden] and [a token, hidden] went into it as plain text");
      expect(marked).toContain("sylo computer edit");
      const read = await sent("read --computer Studio --path sub/a.txt --from 2 --lines 1");
      expect(read).toContain("lines 2 to 2 of 3");
      expect(read).toContain("  2 ünï");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
