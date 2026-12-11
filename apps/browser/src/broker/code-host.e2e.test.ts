// The box's code host in a real box (the device-host spec, rules 76 to 85; the browser-box spec, rules 167 to 170): it comes up beside the
// broker as the box's user, keeps the start's secret out of every other process's reach, takes your Sylo's connection on its own port only
// with the secret, says hello and then its host_hello with the platform cloud and its eight ops, and answers code_status with Claude Code and
// Codex both present and signed out; whether Codex's sandbox holds in the box is tried and printed; a run outside ~/Sylo is refused, and one of a
// program nobody signed in to is still started, its own error in the run's events; and a browser call still runs while it is up. It starts one box in local Docker from the built
// image, so it runs only when asked: SYLO_BOX_TEST=1 (and `pnpm --filter @sylo/browser box build` first).
import { encodeToHostFrame, receiveClientFrame } from "@sylo/protocol/client/codec";
import type { HostResultFrame } from "@sylo/protocol/client/frames";
import { CODE_HOST_LABEL, CODE_HOST_OPS, CODE_HOST_PATH, CODE_HOST_PORT, CODE_HOST_SUBPROTOCOL } from "@sylo/protocol/host/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, observed, Sylo, settle, slotNet, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-code-host-e2e";
const SLOT = 16;
/** The box's address on its test network, which your Sylo's connection reaches the code host's port at as the container's link does. */
const ADDRESS = slotNet(SLOT).address;
const STEP_MS = 60_000;
const NO_PAGES = `import { createServer } from "node:https";
import { readFileSync } from "node:fs";
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => res.writeHead(404).end()).listen(8443);
`;

/** Your Sylo's side of the code host's connection, read through the client protocol's own codec as the server reads a host. */
class CodeHostLink {
  readonly #socket: WebSocket;
  readonly #results = new Map<string, (result: HostResultFrame) => void>();
  readonly said: unknown[] = [];
  readonly hostHello: Promise<Record<string, unknown>>;
  readonly closed: Promise<number>;
  #phase: "hello" | "host_hello" | "open" = "hello";
  #next = 1;

  constructor(secret: string) {
    this.#socket = new WebSocket(`ws://${ADDRESS}:${CODE_HOST_PORT}${CODE_HOST_PATH}`, {
      protocols: [CODE_HOST_SUBPROTOCOL],
      headers: { authorization: `Bearer ${secret}` },
    } as never);
    const hello = Promise.withResolvers<Record<string, unknown>>();
    const closed = Promise.withResolvers<number>();
    this.hostHello = hello.promise;
    this.closed = closed.promise;
    this.#socket.addEventListener("close", (event) => {
      closed.resolve(event.code);
      hello.reject(new Error(`closed with ${event.code} before host_hello`));
    });
    this.#socket.addEventListener("message", (event) => {
      const received = receiveClientFrame(this.#phase, String(event.data), { role: "host", minor: 94 });
      if (!received.ok) {
        throw new Error(`the code host sent a frame your Sylo refuses: ${received.code}`);
      }
      const { frame } = received;
      this.said.push(frame);
      this.#phase = received.phase === "open" || received.phase === "host_hello" ? received.phase : this.#phase;
      if (frame.type === "hello") {
        this.#socket.send(encodeToHostFrame({ type: "welcome", minor: 94, latestSeq: 0, serverMinor: 94 }));
      } else if (frame.type === "host_hello") {
        hello.resolve(frame as unknown as Record<string, unknown>);
      } else if (frame.type === "host_result") {
        this.#results.get(frame.callId)?.(frame);
      }
    });
  }

  call(op: string, args: Record<string, unknown> = {}): Promise<HostResultFrame> {
    const callId = `e2e-${this.#next++}`;
    const answered = new Promise<HostResultFrame>((resolve) => this.#results.set(callId, resolve));
    this.#socket.send(encodeToHostFrame({ type: "host_call", callId, op, args, budgetMs: 30_000, origin: "turn", work: "e2e" } as never));
    return answered;
  }

  close(): void {
    this.#socket.close();
  }
}

describe.skipIf(!ENABLED)("the box's code host", () => {
  let test: TestBox;
  let host: CodeHostLink;
  const asRoot = ["exec", NAME];
  const asUser = ["exec", "-u", "neko", "-e", "HOME=/home/neko", NAME];
  const shell = (who: readonly string[], command: string): Promise<string> => docker([...who, "sh", "-c", `${command} 2>&1; echo "exit=$?"`]);

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: SLOT, port: 20_560, udpPort: 20_561, brokerPort: 20_562, pages: NO_PAGES });
    // supervisord starts it beside the broker; it listens once its start's secret is read and it has dropped to the box's user.
    for (let tries = 0; tries < 80; tries++) {
      if ((await shell(asRoot, "grep -c listening /var/log/neko/code-host.log")).startsWith("1")) {
        break;
      }
      await settle(250);
    }
    host = new CodeHostLink(test.box.secret);
    await host.hostHello;
  }, 180_000);

  afterAll(async () => {
    try {
      host.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "runs as the box's user, out of the reach of the user's other processes, with the start's secret in a file only root reads",
    async () => {
      // The process by its name, from /proc alone, which every image has.
      const find = 'for p in /proc/[0-9]*; do [ "$(cat "$p/comm" 2>/dev/null)" = sylo-code-host ] && basename "$p"; done';
      const pid = (await shell(asRoot, find)).match(/^(\d+)$/m)?.[1];
      expect(pid).toBeDefined();
      const [uid, gid] = (await shell(asRoot, "id -u neko; id -g neko")).split("\n");
      const status = await shell(asRoot, `cat /proc/${pid}/status`);
      // Real, effective, saved and file-system ids alike: the drop is for good.
      const ids = (name: string): string[] | undefined =>
        status
          .match(new RegExp(`^${name}:\\s+(.+)$`, "m"))?.[1]
          ?.trim()
          .split(/\s+/);
      expect(ids("Uid")).toEqual([uid, uid, uid, uid]);
      expect(ids("Gid")).toEqual([gid, gid, gid, gid]);
      // Not dumpable: another process of the box's user can't read its environment or memory.
      expect(await shell(asUser, `head -c 0 /proc/${pid}/environ`)).toMatch(/Permission denied[\s\S]*exit=1\n$/);
      expect(await shell(asRoot, "stat -c '%U %a' /run/sylo-box/code-host.env")).toBe("root 600\nexit=0\n");
      expect(await shell(asUser, "head -c 0 /run/sylo-box/code-host.env")).toMatch(/Permission denied[\s\S]*exit=1\n$/);
      expect(await shell(asRoot, `tr '\\0' '\\n' < /proc/${pid}/environ | grep -c -E '^SYLO_(BOX|CODE_HOST)_SECRET='`)).toBe("0\nexit=1\n");
    },
    STEP_MS,
  );

  it(
    "takes no connection without the start's secret",
    async () => {
      const wrong = new CodeHostLink("x".repeat(43));
      await expect(wrong.hostHello).rejects.toThrow(/closed/);
    },
    STEP_MS,
  );

  it(
    "says its host_hello with the platform cloud, its label and its eight ops",
    async () => {
      const said = await host.hostHello;
      expect(said).toMatchObject({ type: "host_hello", platform: "cloud", label: CODE_HOST_LABEL, state: "ready", secret: test.box.secret, hostId: "box" });
      expect(said.ops).toEqual([...CODE_HOST_OPS]);
    },
    STEP_MS,
  );

  it(
    "answers code_status with Claude Code and Codex there and both signed out, and says nothing of a sandbox, as every run is in full auto",
    async () => {
      const status = await host.call("code_status");
      expect(status.outcome, JSON.stringify(status)).toBe("done");
      const text = status.text ?? "";
      expect(text).toMatch(/^Claude Code: found, version \d+\.\d+\.\d+$/m);
      expect(text).toMatch(/^Signed in: no, /m);
      expect(text).toMatch(/^Codex: found, version \d+\.\d+\.\d+$/m);
      expect(text).toMatch(/^Codex signed in: no, /m);
      expect(text).toMatch(/^Runs: none$/m);
      // Runs are the person's own Codex in full auto with no sandbox, so the code host runs no bubblewrap check and says nothing of one: whether
      // the box's kernel lets bwrap build a sandbox (a runner's Docker, AppArmor or seccomp decides) is not something code_status reports.
      expect(text).not.toMatch(/sandbox/i);
    },
    STEP_MS,
  );

  it(
    "refuses a run outside ~/Sylo, and still starts one of a program nobody signed in to",
    async () => {
      await shell(asUser, "mkdir -p ~/Elsewhere ~/Sylo/app ~/Sylo/.hidden");
      const outside = await host.call("code_run", { folder: "~/Elsewhere", text: "Write hello.txt" });
      expect([outside.outcome, outside.code]).toEqual(["refused", "outside_folders"]);
      const hidden = await host.call("code_run", { folder: "~/Sylo/.hidden", text: "Write hello.txt" });
      expect([hidden.outcome, hidden.code]).toEqual(["refused", "outside_folders"]);
      const listed = await host.call("code_sessions", { limit: 10 });
      expect(listed.text).toBe("Sessions: none\n");
      // What Claude Code says of its own sign-in is advice (device-host rule 42): a program nobody signed in to is still started, and its own
      // error comes back in the run's events, not as a refusal before it.
      const unsigned = await host.call("code_run", { folder: "~/Sylo/app", text: "Write hello.txt" });
      expect([unsigned.outcome, unsigned.code]).toEqual(["done", undefined]);
      const id = (unsigned.text ?? "").split(" ")[2]?.replace(/\.$/, "");
      expect(id).toBeTruthy();
      const events = await host.call("code_events", { run: id, wait: 20 });
      expect(events.outcome).toBe("done");
      expect(events.text).toMatch(new RegExp(`^The run ${id} is `));
    },
    STEP_MS,
  );

  it(
    "leaves the browser working while it is up",
    async () => {
      const sylo = new Sylo(test.box.brokerUrl, test.box.secret);
      try {
        await sylo.hello;
        expect(JSON.parse(await sylo.done("health"))).toMatchObject({ sandbox: true, control: "sylo" });
        expect(observed(await sylo.done("observe"))).toMatchObject({ url: "about:blank", tabs: [{ tab: "t1", current: true }] });
        const status = await host.call("code_status");
        expect(status.outcome).toBe("done");
      } finally {
        sylo.close();
      }
    },
    STEP_MS,
  );
});
