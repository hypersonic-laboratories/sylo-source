// A lab task has one Vault desk, one outbound check and one browser part, whether or not it started with a browser: a plain task and a task started `--browser` ask the Vault
// the same way (the desk that also answers `busy` while the run's own sign-in card is open), and `sylo.ts` builds all three in helpers that read `work.browser` once, with no
// plain-task-only Vault left. A sign-in card cannot be open while a task runs a command in this rig (a call that opens one holds the task until it ends), so the `busy` answer
// itself is the desk's own (`vault-requests.test.ts`); what is guarded here is which desk each kind of task is given.
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import syloSource from "./sylo.ts?raw";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 15_000;
const LOGIN = "sylo vault login-add --site example.com";
const PLAIN = "sylo task start --title 'Login' --brief 'Save their example.com login for them.'";
const WITH_BROWSER = "sylo task start --browser --url 'https://www.example.com/' --title 'Login' --brief 'Save their example.com login for them.'";

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

async function opened(name: string): Promise<Device> {
  const device = await connect(name, modes, "phone");
  await device.open(0, PROTOCOL_MINOR);
  return device;
}

type VaultRequestFrame = Extract<ServerFrame, { type: "vault_request" }>;
const vaultRequests = (device: Device): VaultRequestFrame[] =>
  device.arrivals.flatMap(({ frame }) => (frame.type === "vault_request" && frame.state === "open" ? [frame as VaultRequestFrame] : []));

/** The one Vault request a task started by `start` opens, as the device is sent it, with the ids that differ from run to run taken out. */
async function requestOf(name: string, start: string): Promise<Record<string, unknown> | undefined> {
  const device = await opened(name);
  const task = readingModel((_results, call) => (call === 1 ? { commands: [LOGIN] } : { text: ["Told."] }));
  model.streamFn = splitModel(scriptedModel([{ commands: [start] }, { text: ["On it."] }]), task);
  device.send({ type: "send", clientMessageId: "m-1", text: "Add a login for example.com for me." });
  await vi.waitFor(() => expect(task.calls.length).toBeGreaterThanOrEqual(1), { timeout: WAIT_MS });
  await vi.waitFor(() => expect(vaultRequests(device)).toHaveLength(1), { timeout: WAIT_MS });
  const {
    requestId: _request,
    runId: _run,
    thread: _thread,
    expires: _expires,
    ...rest
  } = vaultRequests(device)[0] as VaultRequestFrame & Record<string, unknown>;
  return rest;
}

describe("lab: a task's Vault ask", { timeout: WAIT_MS * 4 }, () => {
  it("opens the same request on the device for a plain task and for a task started with a browser", async () => {
    const plain = await requestOf("lab-task-vault-plain", PLAIN);
    const browser = await requestOf("lab-task-vault-browser", WITH_BROWSER);
    expect(plain).toMatchObject({ state: "open", ask: { what: "login", op: "add", site: "example.com" } });
    expect(browser).toEqual(plain);
  });
});

describe("the runs factory builds a task's vault, browser and outbound in one place", () => {
  const source = syloSource;

  it("has no plain-task-only Vault", () => {
    expect(source.includes("#plainTaskVault")).toBe(false);
  });

  it("builds them in one place: the factory's body names no desk, browser object or outbound check itself", () => {
    const start = source.indexOf("tool: (runs, work, resumed) =>");
    expect(start).toBeGreaterThan(0);
    const body = source.slice(start, source.indexOf("\n          })", start));
    expect(body.length).toBeGreaterThan(2000);
    for (const named of ["vaultDetailsFor(", "#leasedBrowser(", "#browserTasks.browser(", "#browserTasks.outbound(", "#outboundOf("]) {
      expect(`${named}: ${body.includes(named)}`).toBe(`${named}: false`);
    }
    // the one place that builds them is `#taskRun`: the vault desk and the browser through their helpers, the outbound check from the object's own
    const built = source.slice(source.indexOf("  #taskRun("), source.indexOf("  #taskBrowser(work: LoopRunWork)"));
    for (const named of ["this.#taskVault(work)", "this.#taskBrowser(work)", 'this.#outboundOf("run", work.runId)']) {
      expect(`${named}: ${built.includes(named)}`).toBe(`${named}: true`);
    }
  });

  it("reads `work.browser` for the three in the helpers alone", () => {
    for (const helper of ["#taskVault", "#taskBrowser"]) {
      const at = source.indexOf(`  ${helper}(work: LoopRunWork)`);
      expect(`${helper}: ${at > 0}`).toBe(`${helper}: true`);
    }
  });
});
