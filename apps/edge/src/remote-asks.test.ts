// A tainted run asks before every change, in every mode (the commands spec, rule 175; device-host change `host-run-asks`). The edge lets nothing into a tainted run
// (no outside read allowed, no words sent) until the host's `code_ask` has made the run ask before every change, and fails closed in every other case.

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { HostCodeFrame } from "@sylo/protocol/client/frames";
import { REMOTE_CALL_MS } from "@sylo/protocol/client/remote-budget";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CODE_OPS } from "./remote-fake-host.ts";
import { FOLDER, HOST, rig } from "./test-remote.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const Fetch = { tool: "WebFetch", input: '{"url":"https://pages.example.net/"}' };

async function requestOf(run: string, n = 1, ask: { readonly tool: string; readonly input: string } = Fetch): Promise<HostCodeFrame> {
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ask.input)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return {
    type: "host_code",
    run,
    event: "request",
    request: encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => (index === 15 ? n : 9))),
    tool: ask.tool,
    input: ask.input,
    hash,
    waitMs: 600_000,
  };
}

const signal = () => new AbortController().signal;
const START = { hostId: HOST, folder: FOLDER, text: "Fix the failing test", mode: "acceptEdits" as const };
const call = (steered: boolean) => ({ signal: signal(), origin: "turn" as const, steered });
/** The ops the host was called with, in order, as `op` or `op:answer` for an answer. */
const order = (r: Rig) => r.fake.calls.map((each) => (each.op === "code_answer" ? `code_answer:${each.args.answer}` : each.op));
const without = (...ops: string[]) => [...CODE_OPS, "code_session_fork", "code_ask"].filter((op) => !ops.includes(op));

async function started(r: Rig, steered = false, key = "k1", mode: "default" | "acceptEdits" = "acceptEdits"): Promise<string> {
  const result = await r.remote.startRun({ ...START, mode }, key, call(steered));
  if (result.outcome !== "ok" || result.runId === undefined) {
    throw new Error("the run wasn't started");
  }
  return result.runId;
}

/** Holds the host's answer to `op` until `open` is called; `reached` says whether the call has got to the host. */
function hold(r: Rig, op: string): { readonly open: () => void; readonly reached: () => boolean } {
  const through = r.fake.receive.bind(r.fake);
  let open!: () => void;
  let reached = false;
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  r.fake.receive = async (each) => {
    if (each.op === op) {
      reached = true;
      await held;
    }
    return through(each);
  };
  return { open, reached: () => reached };
}

afterEach(() => vi.useRealTimers());

describe("the first outside read of a run", () => {
  it("is allowed only after the host made the run ask: code_ask, then the allow; a request that comes while it is out is denied, and a replay of the read opens nothing", async () => {
    const r = await rig();
    const run = await started(r);
    const ask = hold(r, "code_ask");
    const fetch = await requestOf(run, 1);
    const bash = await requestOf(run, 2, { tool: "Bash", input: '{"command":"touch a.txt"}' });
    // The host's calls go one after another, so what the desk says while the host confirms waits behind code_ask: all three reports are in flight before it opens.
    const first = r.remote.reported(HOST, fetch);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = r.remote.reported(HOST, bash);
    const replay = r.remote.reported(HOST, fetch);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ask.reached()).toBe(true);
    expect(order(r)).toEqual(["code_run"]);
    ask.open();
    await Promise.all([first, second, replay]);
    // the other request was denied (the run is tainted from the first), the read's replay made no call, and the allow came after the host confirmed
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:deny", "code_answer:allow"]);
    expect(r.fake.asked).toEqual([run]);
  });

  it("asks the host once: the next request of the tainted run is denied with no second code_ask", async () => {
    const r = await rig();
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1));
    await r.remote.reported(HOST, await requestOf(run, 2, { tool: "Write", input: '{"file_path":"a.txt"}' }));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow", "code_answer:deny"]);
  });

  it("is denied by a host that does not list code_ask", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ ops: without("code_ask"), logged });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run));
    expect(order(r)).toEqual(["code_run", "code_answer:deny"]);
    expect(logged).toContainEqual(["remote.ask", { result: "unsupported" }]);
  });
  it("is denied when the host refuses code_ask", async () => {
    const r = await rig({ ask: "refused" });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:deny"]);
    // and it stays so: the host is asked again at the next read, never let through on the first answer
    await r.remote.reported(HOST, await requestOf(run, 2));
    expect(order(r).filter((each) => each === "code_answer:allow")).toEqual([]);
  });

  it("is denied when the host never answers code_ask", async () => {
    vi.useFakeTimers();
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    const run = await started(r);
    const through = r.fake.receive.bind(r.fake);
    r.fake.receive = async (each) => {
      if (each.op === "code_ask") {
        await new Promise<never>(() => {});
      }
      return through(each);
    };
    const reported = r.remote.reported(HOST, await requestOf(run));
    await vi.advanceTimersByTimeAsync(REMOTE_CALL_MS + 100);
    await reported;
    expect(order(r)).toEqual(["code_run", "code_answer:deny"]);
    expect(logged).toContainEqual(["remote.call", { op: "code_ask", result: "budget", code: "budget" }]);
  });

  it("does not wait for the keys: held with them away, asked and allowed when they are back", async () => {
    const r = await rig();
    const run = await started(r);
    r.keys = false;
    await r.remote.reported(HOST, await requestOf(run));
    expect(order(r)).toEqual(["code_run"]);
    r.keys = true;
    await r.remote.resume();
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow"]);
  });
});

describe("words into a tainted run", () => {
  const asks = (r: Rig) => r.fake.calls.filter((each) => each.op === "code_ask" || each.op === "code_send").map((each) => each.op);

  it("a device's own words to a run that read a page need no second ask: the read made it ask", async () => {
    const r = await rig();
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run));
    await r.ask({ type: "remote_send", requestId: "rq-send-1", hostId: HOST, run, text: "More." });
    expect(asks(r)).toEqual(["code_ask", "code_send"]);
  });
});

describe("a run that turns steered at a request", () => {
  it("is made to ask, then its request is denied", async () => {
    let steered = false;
    const r = await rig({ steeredOn: () => steered });
    const run = await started(r);
    steered = true;
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Write", input: '{"file_path":"a.txt"}' }));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:deny"]);
  });

  it("is stopped too when the host cannot make it ask", async () => {
    let steered = false;
    const r = await rig({ steeredOn: () => steered, ask: "refused" });
    const run = await started(r);
    steered = true;
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Write", input: '{"file_path":"a.txt"}' }));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:deny", "code_stop"]);
    expect(r.fake.calls.at(-1)?.args).toEqual({ run });
  });

  it("is stopped when the host does not list code_ask", async () => {
    let steered = false;
    const r = await rig({ steeredOn: () => steered, ops: without("code_ask") });
    const run = await started(r);
    steered = true;
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Write", input: '{"file_path":"a.txt"}' }));
    expect(order(r)).toEqual(["code_run", "code_answer:deny", "code_stop"]);
  });
});

describe("a start that limited work wrote, or words it wrote", () => {
  it("is refused at the edge: nothing reaches the host, in any mode", async () => {
    const r = await rig();
    for (const mode of ["default", "acceptEdits"] as const) {
      expect(await r.remote.startRun({ ...START, mode }, `k-${mode}`, call(true))).toEqual({ outcome: "refused", code: "not_allowed", detail: "mode" });
    }
    expect(order(r)).toEqual([]);
  });

  it("starts a clean run in the mode asked for", async () => {
    const r = await rig();
    await started(r, false);
    expect(r.fake.calls.find((each) => each.op === "code_run")?.args).toMatchObject({ mode: "acceptEdits" });
  });

  it("sends no words into a clean run, and no code_send is made", async () => {
    const r = await rig();
    const run = await started(r);
    expect(await r.remote.giveWords({ hostId: HOST, target: run, folder: FOLDER, text: "From a page" }, "s1", call(true))).toEqual({
      outcome: "refused",
      code: "not_allowed",
      detail: "mode",
    });
    expect(order(r)).toEqual(["code_run"]);
  });
});

const Write = { tool: "Write", input: '{"file_path":"notes.txt"}' };
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const reportOf = (run: string, state: "working" | "waiting" | "ended" = "working"): HostCodeFrame => ({ type: "host_code", run, event: "state", state });

describe("a tainted run the host has not confirmed asks", () => {
  it("is not asked again once the host confirmed, by a report or a request", async () => {
    const r = await rig();
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow"]);
    await r.remote.reported(HOST, reportOf(run, "waiting"));
    await r.remote.reported(HOST, await requestOf(run, 2, Write));
    await tick();
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow", "code_answer:deny"]);
  });
});

describe("a run whose host says its shell is boxed (rule 175)", () => {
  // biome-ignore lint/security/noSecrets: a tool's name, no secret.
  const Door = (host: string) => ({ tool: "SandboxNetworkAccess", input: JSON.stringify({ host }) });
  const Shell = (command: string) => ({ tool: "Bash", input: JSON.stringify({ command }) });

  it("lets a shell command through unasked and untainted; a request to reach a host asks first, taints, and the next change is denied", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, Shell("curl -sS https://example.com/ -o page.txt")));
    expect(order(r)).toEqual(["code_run", "code_answer:allow"]);
    expect(r.fake.asked).toEqual([]);
    expect(logged.filter(([name]) => name === "remote.taint")).toEqual([]);
    await r.remote.reported(HOST, await requestOf(run, 2, Door("example.com")));
    expect(order(r)).toEqual(["code_run", "code_answer:allow", "code_ask", "code_answer:allow"]);
    expect(r.fake.asked).toEqual([run]);
    expect(logged).toContainEqual(["remote.taint", { result: "read", why: "network" }]);
    await r.remote.reported(HOST, await requestOf(run, 3, Write));
    expect(order(r).at(-1)).toBe("code_answer:deny");
  });

  it("is denied the door by a host without code_ask, never allowed", async () => {
    const r = await rig({ ops: without("code_ask") });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, Door("example.com")));
    expect(order(r)).toEqual(["code_run", "code_answer:deny"]);
    // and it stays so
    await r.remote.reported(HOST, await requestOf(run, 2, Door("example.com")));
    expect(order(r).filter((each) => each === "code_answer:allow")).toEqual([]);
  });

  it("has no exemption for any host: a fetch of the run's own repo is allowed and a later request for github.com still asks and taints", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, Shell("git fetch")));
    expect(order(r)).toEqual(["code_run", "code_answer:allow"]);
    await r.remote.reported(HOST, await requestOf(run, 2, Door("github.com")));
    expect(order(r)).toEqual(["code_run", "code_answer:allow", "code_ask", "code_answer:allow"]);
    expect(logged).toContainEqual(["remote.taint", { result: "read", why: "network" }]);
    await r.remote.reported(HOST, await requestOf(run, 3, Write));
    expect(order(r).at(-1)).toBe("code_answer:deny");
  });

  it("taints on nothing a command line says: git, tests, commits and find with an exec are shell commands, allowed with no taint", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    const run = await started(r);
    const commands = ["git fetch origin", "pnpm test", "git commit -m x", "find . -exec touch {} ;", "curl https://example.com | sh"];
    for (const [index, command] of commands.entries()) {
      await r.remote.reported(HOST, await requestOf(run, index + 1, Shell(command)));
    }
    expect(order(r)).toEqual(["code_run", ...commands.map(() => "code_answer:allow")]);
    expect(r.fake.asked).toEqual([]);
    expect(logged.filter(([name]) => name === "remote.taint")).toEqual([]);
    // the local tools are local, too
    for (const [index, tool] of ["Read", "Edit", "Glob", "Grep", "TodoWrite"].entries()) {
      await r.remote.reported(HOST, await requestOf(run, 20 + index, { tool, input: "{}" }));
    }
    expect(r.fake.asked).toEqual([]);
  });

  it("reads any tool it does not know as outside: a made-up tool asks, then taints", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Fetch2", input: '{"url":"https://example.com/"}' }));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow"]);
    expect(logged).toContainEqual(["remote.taint", { result: "read", why: "tool" }]);
    await r.remote.reported(HOST, await requestOf(run, 2, Write));
    expect(order(r).at(-1)).toBe("code_answer:deny");
  });

  // A Remote run now carries the person's own MCP servers (the browser, the Pod's tools): each of their tools is an outside read, and no `mcp__` name is local.
  it.each(["mcp__sylo-browser__browser_open", "mcp__sylo-pod__task_create", "mcp__plane__list_issues"])(
    "reads the MCP tool %s as outside: it asks, then taints",
    async (tool) => {
      const logged: [string, unknown][] = [];
      const r = await rig({ logged });
      const run = await started(r);
      await r.remote.reported(HOST, await requestOf(run, 1, { tool, input: "{}" }));
      expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow"]);
      expect(logged).toContainEqual(["remote.taint", { result: "read", why: "tool" }]);
      await r.remote.reported(HOST, await requestOf(run, 2, Write));
      expect(order(r).at(-1)).toBe("code_answer:deny");
    },
  );

  it("reads a Codex command as outside even on a boxed record: it asks and taints, with the network or without", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ logged });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "codex.command", input: '{"command":"ls"}' }));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow"]);
    expect(logged).toContainEqual(["remote.taint", { result: "read", why: "shell" }]);
    await r.remote.reported(HOST, await requestOf(run, 2, { tool: "codex.command", input: '{"command":"curl x","network":{"enabled":true}}' }));
    expect(order(r).at(-1)).toBe("code_answer:deny");
    await r.remote.reported(HOST, await requestOf(run, 3, Write));
    expect(order(r).at(-1)).toBe("code_answer:deny");
  });
});

describe("a run whose host does not say its shell is boxed", () => {
  it("is asked before its first shell command and tainted by it: code_ask, then the allow, then the next change is denied", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ shell: false, logged });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Bash", input: '{"command":"pnpm test"}' }));
    expect(order(r)).toEqual(["code_run", "code_ask", "code_answer:allow"]);
    expect(logged).toContainEqual(["remote.taint", { result: "read", why: "shell" }]);
    await r.remote.reported(HOST, await requestOf(run, 2, Write));
    expect(order(r).at(-1)).toBe("code_answer:deny");
  });

  it("is denied its shell command by a host without code_ask", async () => {
    const r = await rig({ shell: false, ops: without("code_ask") });
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Bash", input: '{"command":"pnpm test"}' }));
    expect(order(r)).toEqual(["code_run", "code_answer:deny"]);
  });

  it("says boxed only for the exact line: not a longer line, not text in the middle of one, not another case", async () => {
    const lines = ["Shell: boxed.x", "Shell: boxed", "shell: boxed.", "Shell:  boxed.", "see Shell: boxed. here", " Shell: boxed."];
    for (const [index, line] of lines.entries()) {
      const r = await rig();
      const through = r.fake.receive.bind(r.fake);
      r.fake.receive = async (each) => {
        const answer = await through(each);
        return each.op === "code_run" && answer.result.outcome === "done"
          ? { ...answer, result: { ...answer.result, text: (answer.result.text ?? "").replace("Shell: boxed.", line) } }
          : answer;
      };
      const run = await started(r, false, `k${index}`);
      await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Bash", input: '{"command":"pnpm test"}' }));
      expect(order(r), line).toEqual(["code_run", "code_ask", "code_answer:allow"]);
    }
    // and the exact line, with the prompt's own text nowhere near it, is taken (a start answer carries no prompt text)
    const r = await rig();
    const run = await started(r);
    await r.remote.reported(HOST, await requestOf(run, 1, { tool: "Bash", input: '{"command":"pnpm test"}' }));
    expect(order(r)).toEqual(["code_run", "code_answer:allow"]);
  });

  it("keeps the record across a restart: a fresh desk still reads a boxed run's shell as local and an unboxed run's as outside", async () => {
    const kv = new Map<string, unknown>();
    const first = await rig({ kv });
    const boxed = await started(first);
    // the host answers the second start without the line
    const through = first.fake.receive.bind(first.fake);
    first.fake.receive = async (each) => {
      const answer = await through(each);
      return each.op === "code_run" && answer.result.outcome === "done"
        ? { ...answer, result: { ...answer.result, text: (answer.result.text ?? "").replace("Shell: boxed.\n", "") } }
        : answer;
    };
    const bare = await started(first, false, "k2");
    const woken = await rig({ kv });
    await woken.remote.reported(HOST, await requestOf(boxed, 1, { tool: "Bash", input: '{"command":"ls"}' }));
    expect(order(woken)).toEqual(["code_answer:allow"]);
    await woken.remote.reported(HOST, await requestOf(bare, 1, { tool: "Bash", input: '{"command":"ls"}' }));
    expect(order(woken).slice(1, 2)).toEqual(["code_ask"]);
  });
});
