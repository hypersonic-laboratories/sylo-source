// The check container: how it is started, and that a submission is only ever read. The canary is a file the submitted code would write if anything ran it: it must
// stay absent while the tripwire fires.
import { type ChildProcess, execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeZip } from "@sylo/bundle/zip";
import { describe, expect, test } from "vitest";
import { CONTAINER_ENV, ContainerError, containerArgs, hostEnv, runInContainer, type Spawn } from "./container.ts";
import { appWithServer } from "./fixtures.ts";
import { type CheckContext, checkPath } from "./submission.ts";

const IMAGE = `registry.example.com/hub-check@sha256:${"a".repeat(64)}`;
const context: CheckContext = { submitter: { github: 7 }, reserved: ["mail"], unlisted: false, gates: {} };

const scratch = (): string => mkdtempSync(join(tmpdir(), "hub-submit-"));

function writeFolder(root: string, files: Record<string, string | Uint8Array>): void {
  for (const [path, data] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), data);
  }
}

describe("how podman is started", () => {
  const args = containerArgs({ image: IMAGE, directory: "/var/lib/hub-bot/work/1" });
  const at = (flag: string): string | undefined => args[args.indexOf(flag) + 1];

  test("no network, a read-only root, no capabilities, no new privileges, limits, a nobody user, no host environment", () => {
    expect(at("--network")).toBe("none");
    expect(args).toContain("--read-only");
    expect(at("--cap-drop")).toBe("all");
    expect(at("--security-opt")).toBe("no-new-privileges");
    expect(at("--memory")).toBe("1g");
    expect(at("--cpus")).toBe("1");
    expect(at("--timeout")).toBe("120");
    expect(at("--user")).toBe("65534:65534");
    expect(args).toContain("--unsetenv-all");
    expect(args).not.toContain("--privileged");
    expect(args).not.toContain("--env-host");
    expect(args.filter((each) => each === "--env")).toHaveLength(Object.keys(CONTAINER_ENV).length);
  });

  test("the files are mounted read-only and nothing else is mounted", () => {
    const mounts = args.filter((_each, index) => args[index - 1] === "--mount" || args[index - 1] === "-v");
    expect(mounts).toEqual(["type=bind,src=/var/lib/hub-bot/work/1,dst=/in,ro=true"]);
  });

  test("an image that is not pinned by digest, or a folder with a comma, is refused", () => {
    expect(() => containerArgs({ image: "registry.example.com/hub-check:latest", directory: "/x" })).toThrow(ContainerError);
    expect(() => containerArgs({ image: IMAGE, directory: "/x,src=/etc" })).toThrow(ContainerError);
    expect(() => containerArgs({ image: IMAGE, directory: "/x/../etc" })).toThrow(ContainerError);
  });

  test("the podman process keeps the allowlist only: a key in the bot's environment never reaches it", () => {
    const env = hostEnv({ PATH: "/usr/bin", HOME: "/home/bot", OPENROUTER_API_KEY: "sk-secret", AWS_SECRET_ACCESS_KEY: "x", XDG_RUNTIME_DIR: "/run/user/1" });
    expect(Object.keys(env).sort()).toEqual(["HOME", "PATH", "XDG_RUNTIME_DIR"]);
  });
});

describe("the runner", () => {
  function fakeSpawn(answer: { stdout?: string; code?: number }): {
    spawn: Spawn;
    calls: { command: string; args: readonly string[]; env: Record<string, string> }[];
  } {
    const calls: { command: string; args: readonly string[]; env: Record<string, string> }[] = [];
    const spawn: Spawn = (command, args, options) => {
      calls.push({ command, args, env: options.env });
      const child = new EventEmitter() as ChildProcess;
      const stdout = new EventEmitter();
      (child as { stdout: unknown }).stdout = stdout;
      (child as { kill: unknown }).kill = () => true;
      setImmediate(() => {
        stdout.emit("data", Buffer.from(answer.stdout ?? ""));
        child.emit("close", answer.code ?? 0);
      });
      return child;
    };
    return { spawn, calls };
  }

  test("a good answer is parsed, and the command is podman with the container's arguments", async () => {
    const { spawn, calls } = fakeSpawn({ stdout: `${JSON.stringify({ v: 1, pass: true, checks: [] })}\n` });
    const result = await runInContainer({ image: IMAGE, directory: "/w/1" }, spawn);
    expect(result.pass).toBe(true);
    expect(calls[0]?.command).toBe("podman");
    expect(calls[0]?.args).toEqual(containerArgs({ image: IMAGE, directory: "/w/1" }));
  });

  test.each([
    ["a non-zero exit", { stdout: "{}", code: 1 }],
    ["output that is not checks.json", { stdout: '{"pass":true}' }],
    ["output that is not JSON", { stdout: "ok" }],
  ])("%s fails closed", async (_name, answer) => {
    await expect(runInContainer({ image: IMAGE, directory: "/w/1" }, fakeSpawn(answer).spawn)).rejects.toThrow(ContainerError);
  });
});

describe("submitted code is never executed", () => {
  const Writes = (canary: string): string =>
    `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(canary)}, "ran"); export function run() { eval("1"); }`;

  test("a folder whose server file, postinstall and eval would each write the canary: the canary stays absent and the tripwire fires", async () => {
    const root = scratch();
    const canary = join(root, "canary");
    const submission = join(root, "submission");
    const files = appWithServer(Writes(canary));
    writeFolder(submission, Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, bytes])));
    writeFolder(submission, {
      "package.json": JSON.stringify({ scripts: { postinstall: `node -e "require('fs').writeFileSync('${canary}','ran')"` } }),
      "postinstall.js": Writes(canary),
    });
    const result = await checkPath(submission, context);
    expect(existsSync(canary)).toBe(false);
    expect(result.checks.find((each) => each.name === "reach")?.findings.map((each) => each.rule)).toContain("obfuscation");
    expect(result.sensitivity?.reasons.map((each) => each.code)).toContain("code");
  });

  test("the same through the real entrypoint in its own process: the canary stays absent and the answer is checks.json", () => {
    const root = scratch();
    const canary = join(root, "canary");
    writeFolder(join(root, "submission"), appWithServer(Writes(canary)));
    writeFileSync(join(root, "context.json"), JSON.stringify(context));
    const entry = fileURLToPath(new URL("./container-entry.ts", import.meta.url));
    const out = execFileSync(process.execPath, ["--conditions=@sylo/source", entry, root], { env: { PATH: hostEnv().PATH }, encoding: "utf8" });
    expect(existsSync(canary)).toBe(false);
    const parsed = JSON.parse(out) as { v: number; pass: boolean; checks: { name: string }[] };
    expect(parsed.v).toBe(1);
    expect(parsed.checks.map((each) => each.name)).toContain("reach");
  });

  test("a zip is read through the zip reader, and a hostile zip is an answer, not a crash", async () => {
    const root = scratch();
    const archive = join(root, "app.sylo");
    writeFileSync(archive, await writeZip(appWithServer("export function run() {}")));
    expect((await checkPath(archive, context)).pass).toBe(true);
    const broken = join(root, "broken.sylo");
    writeFileSync(broken, new Uint8Array([80, 75, 3, 4, 0, 0, 0, 0]));
    const result = await checkPath(broken, context);
    expect(result.pass).toBe(false);
    expect(result.checks[0]?.findings[0]?.rule).toBe("unreadable");
  });

  test("a secret outside the layout is read from a zip and a folder and fails the check", async () => {
    const root = scratch();
    // biome-ignore lint/security/noSecrets: a fake token shape the scan must find
    const stray = new TextEncoder().encode("TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    const archive = join(root, "app.sylo");
    writeFileSync(archive, await writeZip({ ...appWithServer("export function run() {}"), ".env": stray }));
    expect((await checkPath(archive, context)).checks.find((each) => each.name === "secrets")?.findings.map((each) => each.path)).toEqual([".env"]);
    const folder = join(root, "folder");
    writeFolder(folder, { ...appWithServer("export function run() {}"), ".env": stray });
    expect((await checkPath(folder, context)).checks.find((each) => each.name === "secrets")?.findings.map((each) => each.path)).toEqual([".env"]);
  });

  test("a link in a folder is a finding, never followed", async () => {
    const root = scratch();
    const submission = join(root, "submission");
    writeFolder(submission, appWithServer("export function run() {}"));
    symlinkSync("/etc/hostname", join(submission, "view", "leak.html"));
    const result = await checkPath(submission, context);
    expect(result.pass).toBe(false);
    expect(result.checks[0]?.findings[0]?.rule).toBe("unreadable");
  });
});
