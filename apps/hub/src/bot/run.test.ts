// What the container checker does with a submission: bytes onto a scratch folder as plain read-only files, and `podman` as the only process. And that nothing in the bot's source
// can run, import or check out a pull request's code.
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { containerArgs, type Spawn } from "../submit/container.ts";
import { containerChecker } from "./checker.ts";

const IMAGE = `registry.example.com/hub-check@sha256:${"a".repeat(64)}`;

describe("the container checker", () => {
  test("writes the files as plain read-only files, starts only podman with the pinned arguments, and removes the scratch folder", async () => {
    const started: { command: string; args: readonly string[]; modes: string[]; contents: Record<string, string> }[] = [];
    const work = join(tmpdir(), `hub-bot-test-${process.pid}`);
    const spawn: Spawn = (command, args) => {
      const directory = args[args.indexOf("--mount") + 1]?.match(/src=([^,]+),/u)?.[1] as string;
      const modes: string[] = [];
      const contents: Record<string, string> = {};
      const walk = (dir: string, prefix: string): void => {
        for (const name of readdirSync(dir)) {
          const info = lstatSync(join(dir, name));
          if (info.isDirectory()) {
            walk(join(dir, name), `${prefix}${name}/`);
          } else {
            modes.push((info.mode & 0o777).toString(8));
            contents[`${prefix}${name}`] = readFileSync(join(dir, name), "utf8");
          }
        }
      };
      walk(directory, "");
      started.push({ command, args, modes, contents });
      const child = new EventEmitter() as ChildProcess;
      (child as { stdout: EventEmitter }).stdout = new EventEmitter();
      setImmediate(() => {
        child.stdout?.emit("data", Buffer.from(JSON.stringify({ v: 1, pass: true, checks: [] })));
        child.emit("close", 0);
      });
      return child;
    };
    const result = await containerChecker({ image: IMAGE, work, spawn })(
      { "sylo.json": new TextEncoder().encode("{}"), "view/run.sh": new TextEncoder().encode("#!/bin/sh\ntouch /tmp/canary") },
      { submitter: { github: 1 }, reserved: [], unlisted: false, gates: {} },
    );
    expect(result.pass).toBe(true);
    expect(started).toHaveLength(1);
    const run = started[0] as (typeof started)[number];
    const directory = run.args[run.args.indexOf("--mount") + 1]?.match(/src=([^,]+),/u)?.[1] as string;
    expect(run.command).toBe("podman");
    expect(run.args).toEqual(containerArgs({ image: IMAGE, directory }));
    expect(run.args).toContain("none");
    // No file is executable by anyone, a script included: it is bytes the check reads.
    expect(run.modes.every((mode) => (Number.parseInt(mode, 8) & 0o111) === 0)).toBe(true);
    expect(Object.keys(run.contents).sort()).toEqual(["context.json", "submission/sylo.json", "submission/view/run.sh"]);
    expect(readdirSync(work)).toEqual([]);
  });

  test("a path outside the grammar never reaches the scratch folder", async () => {
    const check = containerChecker({
      image: IMAGE,
      work: join(tmpdir(), `hub-bot-test-${process.pid}`),
      spawn: () => {
        throw new Error("must not start");
      },
    });
    await expect(check({ "../escape": new Uint8Array() }, { submitter: { github: 1 }, reserved: [], unlisted: false, gates: {} })).rejects.toThrow(/grammar/u);
  });
});

describe("the bot's source", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const sources = readdirSync(dir).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "testing.ts");

  test("starts no process, evaluates nothing, imports nothing dynamically and has no git checkout", () => {
    for (const name of sources) {
      const code = readFileSync(join(dir, name), "utf8").replace(/\/\/.*$/gmu, "");
      expect(code, name).not.toMatch(
        /child_process|(?<![.\w])exec(?:Sync|File|FileSync)?\(|\bspawn(?:Sync)?\(|\beval\(|new Function|\bimport\(|require\(|git clone|git checkout|\bworktree\b/u,
      );
    }
  });

  test("names no workflow and holds no token in a literal", () => {
    for (const name of sources) {
      const code = readFileSync(join(dir, name), "utf8");
      expect(code, name).not.toMatch(/\.github\/workflows|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_/u);
    }
  });
});
