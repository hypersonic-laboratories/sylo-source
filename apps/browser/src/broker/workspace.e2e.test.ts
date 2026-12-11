// The box's workspace, in a real box: Claude Code and Codex at the versions the image pins, answering as the box's user and reading their
// system-wide settings, which that user can't change; the tools a coding run works with; ~/Sylo, made at the start, the user's own; the
// terminal the window manager's menu opens there; and the image's size against the box's 16 GB disk. It starts one box in local Docker from
// the built image, so it runs only when asked: SYLO_BOX_TEST=1 (and `pnpm --filter @sylo/browser box build` first).
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, IMAGE, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-workspace-e2e";
const STEP_MS = 60_000;
const HOME = "/home/neko";
/** The box's disk on Cloudflare (standard-3), which the image shares with the home folder. */
const DISK_BYTES = 16e9;

const NO_PAGES = `import { createServer } from "node:https";
import { readFileSync } from "node:fs";
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => res.writeHead(404).end()).listen(8443);
`;

/** A version the Dockerfile pins, as its ARG line sets it. */
function pinned(name: string): string {
  const dockerfile = readFileSync(new URL("../../image/Dockerfile", import.meta.url), "utf8");
  const version = dockerfile.match(new RegExp(`^ARG ${name}=(\\S+)$`, "m"))?.[1];
  if (version === undefined) {
    throw new Error(`the Dockerfile pins no ${name}`);
  }
  return version;
}

describe.skipIf(!ENABLED)("the box's workspace", () => {
  let test: TestBox;
  /** `docker exec` as the box's user, in its home and on its display, as the terminal's shell runs. */
  const user = ["exec", "-u", "neko", "-e", `HOME=${HOME}`, "-e", "DISPLAY=:99.0", "-w", HOME, NAME];
  /** A shell command's output and how it ended, whatever its exit: a signed-out program answers with an error code. */
  const shell = (command: string): Promise<string> => docker([...user, "sh", "-c", `${command} 2>&1; echo "exit=$?"`]);

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 7, port: 20_520, udpPort: 20_521, brokerPort: 20_522, pages: NO_PAGES });
  }, 180_000);

  afterAll(async () => {
    await test.stop();
  }, 60_000);

  it(
    "has Claude Code and Codex at the versions the image pins, answering as the box's user",
    async () => {
      expect(await shell("claude --version")).toMatch(new RegExp(`^${pinned("CLAUDE_CODE_VERSION").replaceAll(".", "\\.")} \\(Claude Code\\)\\nexit=0\\n$`));
      expect(await shell("codex --version")).toMatch(new RegExp(`^codex-cli ${pinned("CODEX_VERSION").replaceAll(".", "\\.")}\\nexit=0\\n$`));
      // dash's `command -v` answers for its first name alone.
      expect(await shell("command -v claude && command -v codex")).toBe("/usr/local/bin/claude\n/usr/local/bin/codex\nexit=0\n");
    },
    STEP_MS,
  );

  it(
    "starts both signed out, each having read its system-wide settings, which the box's user can't change",
    async () => {
      // A settings file either program refuses stops it before it answers: these answers say both took theirs.
      const claude = await shell("claude auth status");
      expect(JSON.parse(claude.slice(claude.indexOf("{"), claude.lastIndexOf("}") + 1)), claude).toMatchObject({ loggedIn: false });
      const codex = await shell("codex login status");
      expect(codex).toMatch(/^Not logged in$/m);
      expect(codex).not.toMatch(/error|invalid|unknown/i);
      const settings = [
        "/etc/claude-code",
        "/etc/claude-code/managed-settings.json",
        "/etc/codex",
        "/etc/codex/managed_config.toml",
        "/etc/codex/requirements.toml",
      ];
      expect(await shell(`stat -c '%U %n' ${settings.join(" ")}`)).toBe(`${settings.map((path) => `root ${path}`).join("\n")}\nexit=0\n`);
      expect(await shell(`for path in ${settings.join(" ")}; do test -w "$path" && echo "writable: $path"; done; true`)).toBe("exit=0\n");
    },
    STEP_MS,
  );

  it(
    "has git, a C toolchain, Python 3 with venv and ripgrep for a coding run",
    async () => {
      const tools = await shell(
        "git --version && make --version | head -n 1 && cc --version | head -n 1 && python3 -m venv /tmp/venv && /tmp/venv/bin/pip --version && rg --version | head -n 1",
      );
      expect(tools).toMatch(/^git version \d/m);
      expect(tools).toMatch(/^GNU Make \d/m);
      expect(tools).toMatch(/^cc \(Debian/m);
      expect(tools).toMatch(/^pip \d.* \(python 3\.\d+\)$/m);
      expect(tools).toMatch(/^ripgrep \d/m);
      expect(tools).toMatch(/exit=0\n$/);
    },
    STEP_MS,
  );

  it(
    "makes ~/Sylo at the start, the box's user's own",
    async () => {
      expect(await shell(`stat -c '%U:%G %a %F' ${HOME}/Sylo`)).toBe("neko:neko 755 directory\nexit=0\n");
      expect(await shell(`touch ${HOME}/Sylo/probe && rm ${HOME}/Sylo/probe`)).toBe("exit=0\n");
    },
    STEP_MS,
  );

  it(
    "opens the terminal from the window manager's menu by Ctrl+Alt+T, in ~/Sylo, with no browser for a sign-in to open",
    async () => {
      expect(await shell("pgrep -u neko -x xterm")).toBe("exit=1\n");
      // The keys a person's view sends through neko, as X takes them: the chord, then the menu's one entry chosen. A key sent before the window manager
      // has the menu up, or its binding in, goes nowhere, and nothing says so: a person would press the chord again, so the test does.
      let terminal = "";
      for (let attempt = 0; attempt < 3 && !/^\d+$/m.test(terminal); attempt++) {
        await docker([...user, "xdotool", "key", "ctrl+alt+t"]);
        await settle(1000);
        await docker([...user, "xdotool", "key", "Down"]);
        await settle(200);
        await docker([...user, "xdotool", "key", "Return"]);
        for (let tries = 0; tries < 20 && !/^\d+$/m.test(terminal); tries++) {
          await settle(250);
          terminal = await shell("pgrep -u neko -n -x xterm");
        }
        if (!/^\d+$/m.test(terminal)) {
          // Closes a menu that did come up, so the next chord opens it afresh.
          await docker([...user, "xdotool", "key", "Escape"]);
        }
      }
      const pid = terminal.match(/^(\d+)$/m)?.[1];
      expect(pid, terminal).toBeDefined();
      expect(await shell(`readlink /proc/${pid}/cwd`)).toBe(`${HOME}/Sylo\nexit=0\n`);
      expect(await shell(`tr '\\0' '\\n' < /proc/${pid}/environ | grep -E '^(BROWSER|HOME)=' | sort`)).toBe(`BROWSER=true\nHOME=${HOME}\nexit=0\n`);
      expect(await shell("xdotool search --class XTerm | head -n 1")).toMatch(/^\d+\nexit=0\n$/);
    },
    STEP_MS,
  );

  it(
    "leaves most of the 16 GB disk to the home folder, and says how big the image is and what each layer adds",
    async () => {
      const size = Number((await docker(["image", "inspect", "--format", "{{.Size}}", IMAGE])).trim());
      const layers = (await docker(["history", "--format", "{{.Size}}\t{{.CreatedBy}}", IMAGE])).split("\n").map((line) => line.slice(0, 160));
      process.stdout.write(`The image ${IMAGE}: ${(size / 1e9).toFixed(2)} GB of the box's ${DISK_BYTES / 1e9} GB disk\n${layers.join("\n")}\n`);
      expect(size).toBeGreaterThan(1e9);
      expect(size).toBeLessThan(DISK_BYTES * 0.375);
    },
    STEP_MS,
  );
});
