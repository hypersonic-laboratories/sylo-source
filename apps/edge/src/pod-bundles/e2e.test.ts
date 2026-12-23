// A pod app end to end through a real per-person object in lab, crossing every seam an app's call crosses: the registry and check (`sylo bundle`), the grant frame, the screen's
// `app_call`, Sylo's own `sylo <app> <action>`, the server code in a real Dynamic Worker through the shim, `AppRuns`, the run's dispatch, `#appHosts`, `Hosts` and the host's socket.
// Each seam was a stub in the other tests, so a revert of any adapter, shape, key or gate in the path fails here. The object is `ModesSylo` (vitest.main.ts).
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { HOST_MACHINE_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRANT_HEADER, ROLE_HEADER, USER_ID_HEADER } from "../connect.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "../test-backend.ts";
import { holdClock, releaseClock } from "../test-clock.ts";
import { connect, Device, drainAtEnd } from "../test-device.ts";
import { replied } from "../test-replied.ts";
import { loggedLines, StubHost } from "./test-rig.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 20_000;
const SECRET = "s".repeat(43);
const PROFILES = "http://127.0.0.1:4317/api/profiles";
const PROFILES_ANSWER =
  '{"status":200,"type":"application/json","body":{"profiles":[{"name":"main","usage_7d_percent":41},{"name":"spare","usage_7d_percent":7}]}}';
const PICK = ["profiles[].name", "profiles[].usage_7d_percent"];
const NUMBERS = {
  profiles: [
    { name: "main", usage_7d_percent: 41 },
    { name: "spare", usage_7d_percent: 7 },
  ],
};

// One line each, with no single quote in them, since the command line holds each file in single quotes.
const MANIFEST = JSON.stringify({
  sylo: 1,
  kind: "app",
  id: "claude-usage",
  version: 1,
  title: "Claude usage",
  subtitle: "Limits at a glance",
  description: "Reads HyperRouter on your Mac and shows the use of each account.",
  by: "Your Sylo",
  can: ["Read the status page on your Mac"],
  cannot: ["Change anything"],
  app: {
    view: "view/index.html",
    glyph: "gauge",
    place: "tab",
    capabilities: [
      { api: "host.fetch", why: "Read the usage page on your Mac" },
      { api: "net", why: "Read one public page", origins: ["https://example.com"] },
    ],
    actions: {
      read: { says: "The 7-day use of each account.", kind: "read" },
      both: { says: "Two pages of the Mac at once in one run.", kind: "read" },
    },
    server: { entry: "server/index.js", functions: ["read", "both"] },
  },
});
const SERVER = [
  `export async function read(_args, sylo) { const r = await sylo.call("host.fetch", { url: "${PROFILES}", pick: ${JSON.stringify(PICK)} }); return r.body; }`,
  `export async function both(_args, sylo) { const [a, b] = await Promise.all([sylo.call("host.fetch", { url: "http://127.0.0.1:4317/a" }), sylo.call("host.fetch", { url: "http://127.0.0.1:4317/b" })]); return { a: a.body, b: b.body }; }`,
].join(" ");

const VIEW = "<!doctype html><html><head><title>Usage</title></head><body><p>Usage</p></body></html>";

const hostAnswer = (program: string): string => {
  if (program.startsWith(`U = "${PROFILES}"`)) {
    return PROFILES_ANSWER;
  }
  return `{"status":200,"type":"text/plain","body":"page-${program.startsWith('U = "http://127.0.0.1:4317/a"') ? "a" : "b"}"}`;
};

let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logs = vi.spyOn(console, "log");
});
afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

let turns = 0;
/** One turn: the person says `text`, the model runs `commands` and then replies; what each model call read, all of it. */
async function turn(device: Device, text: string, commands: readonly string[]): Promise<string> {
  turns += 1;
  const reply = `Finished ${turns}.`;
  const scripted = scriptedModel([...commands.map((command) => ({ commands: [command] })), { text: [reply] }]);
  model.streamFn = scripted.streamFn;
  device.send({ type: "send", clientMessageId: `e2e-${turns}`, text });
  await replied(device, reply);
  // The command results the model read, last call's history: every result of the turn is in it.
  return (scripted.calls.at(-1)?.messages ?? [])
    .filter((message) => message.role === "toolResult")
    .map((message) => textOf(message))
    .join("\n");
}

async function linkHost(userId: string, answerWith: (program: string) => string): Promise<StubHost> {
  const response = await syloStub(modes, userId).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: userId, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  const host = new StubHost(response.webSocket, (call) => answerWith(String((call.args as Record<string, unknown>).code ?? "")));
  host.send({ type: "hello", minor: HOST_MACHINE_MINOR, afterSeq: 0, client: "sylo-mac/0.1.0" });
  host.send({
    type: "host_hello",
    hostId: "mac-a",
    secret: SECRET,
    platform: "macos",
    label: "Bison",
    app: "sylo-mac/0.1.0",
    ops: [...deviceHostOps],
    state: "ready",
    machine: "aaaaaaaaaaaa_bbbbbbbbbb",
  });
  await host.synced();
  return host;
}

/** A full device in lab that said `pod_bundles`, with the app installed through the real `sylo bundle` commands, and the person's Allow sent. */
async function setUp(
  userId: string,
  answerWith: (program: string) => string = hostAnswer,
  linked = true,
  allow = true,
  /** A connection already open and speaking `pod_bundles`, in place of the full device this makes. */
  opened?: Device,
): Promise<{ device: Device; host: StubHost | undefined; installed: string }> {
  const device = opened ?? (await connect(userId, modes));
  if (opened === undefined) {
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["pod_bundles", "pod_app_numbers"] });
    await device.drain();
  }
  const host = linked ? await linkHost(userId, answerWith) : undefined;
  const read = await turn(device, "Make me a Claude usage app", [
    "sylo bundle draft --kind app --id claude-usage",
    `sylo bundle put --id claude-usage --path sylo.json --text '${MANIFEST}'`,
    `sylo bundle put --id claude-usage --path server/index.js --text '${SERVER}'`,
    `sylo bundle put --id claude-usage --path view/index.html --text '${VIEW}'`,
    "sylo bundle check --id claude-usage",
    "sylo bundle install --draft claude-usage",
  ]);
  expect(read).toContain("is a valid app");
  expect(read).toContain('Installed app "Claude usage"');
  if (allow) {
    device.send({ type: "app_grant", app: "claude-usage", version: 1, capabilities: ["host.fetch", "net"], folders: [] });
    await device.until(
      (frame) => frame.type === "app_grants" && frame.apps.some((each) => each.app === "claude-usage" && each.capabilities.length === 2),
      WAIT_MS,
    );
  }
  return { device, host, installed: read };
}

/** The commands that make, check and install a small app whose one `read` is `server`, with no capability. */
function appOf(id: string, server: string): string[] {
  const manifest = JSON.stringify({
    sylo: 1,
    kind: "app",
    id,
    version: 1,
    title: id,
    subtitle: "Test",
    description: "A test app.",
    by: "Your Sylo",
    can: ["Read"],
    cannot: ["Change anything"],
    app: {
      view: "view/index.html",
      glyph: "gauge",
      place: "tab",
      capabilities: [],
      actions: { read: { says: "Reads it.", kind: "read" } },
      server: { entry: "server/index.js", functions: ["read"] },
    },
  });
  return [
    `sylo bundle draft --kind app --id ${id}`,
    `sylo bundle put --id ${id} --path sylo.json --text '${manifest}'`,
    `sylo bundle put --id ${id} --path server/index.js --text '${server}'`,
    `sylo bundle put --id ${id} --path view/index.html --text '${VIEW}'`,
    `sylo bundle install --draft ${id}`,
  ];
}

let calls = 0;
/** The screen's `app_call`, answered. */
async function screenCall(device: Device, method: string, args: Record<string, unknown>): Promise<Extract<ServerFrame, { type: "app_result" }>> {
  calls += 1;
  const call = `s-${calls}`;
  device.send({ type: "app_call", app: "claude-usage", call, method, args });
  const frame = await device.until((each) => each.type === "app_result" && each.call === call, WAIT_MS);
  return frame.frame as Extract<ServerFrame, { type: "app_result" }>;
}

describe("a made app across every seam, in lab", { timeout: 90_000 }, () => {
  it("(1) the screen's host.fetch reaches the host and gets the picked body", async () => {
    const { device, host } = await setUp("e2e-screen");
    const reply = await screenCall(device, "host.fetch", { url: PROFILES, pick: PICK });
    expect(reply).toMatchObject({ ok: true, result: { status: 200, body: NUMBERS } });
    // One for the install's self-test and one for this call.
    expect(host?.programs().filter((program) => program.startsWith(`U = "${PROFILES}"`))).toHaveLength(2);
  });

  it("(2) Sylo's own `sylo claude-usage read` runs the server function in the sandbox through the host and returns the same numbers", async () => {
    const { device, host } = await setUp("e2e-sylo");
    const read = await turn(device, "How's my Claude usage?", ["sylo claude-usage read"]);
    expect(read).toContain('"usage_7d_percent":41');
    expect(read).toContain('"name":"spare"');
    expect(host?.programs().some((program) => program.startsWith(`U = "${PROFILES}"`))).toBe(true);
    const run = loggedLines(logs, "podapp.run").find((line) => line.app === "claude-usage" && line.fn === "read");
    expect(run).toMatchObject({ outcome: "ok", calls: 1 });
    expect(run?.refused).toBeUndefined();
  });

  it("(3b) a call for an app that is not installed is refused not_available and still leaves a log line with the code", async () => {
    const { device } = await setUp("e2e-refused");
    device.send({ type: "app_call", app: "no-such-app", call: "r-1", method: "kv.get", args: { key: "a" } });
    const frame = await device.until((each) => each.type === "app_result" && each.call === "r-1", WAIT_MS);
    expect(frame.frame).toMatchObject({ type: "app_result", ok: false, error: { code: "not_available" } });
    expect(loggedLines(logs, "podapp.call").some((line) => line.method === "kv.get" && line.outcome === "error" && line.code === "not_available")).toBe(true);
  });

  it("(3) net.fetch to a listed origin returns its body, and an unlisted origin answers not_allowed with the code in the log", async () => {
    const { device } = await setUp("e2e-net");
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith("https://example.com/")
        ? Promise.resolve(new Response('{"hello":"world"}', { headers: { "content-type": "application/json" } }))
        : real(input, init);
    });
    const listed = await screenCall(device, "net.fetch", { url: "https://example.com/data" });
    expect(listed).toMatchObject({ ok: true, result: { status: 200 } });
    expect(JSON.stringify(listed)).toContain("hello");
    const unlisted = await screenCall(device, "net.fetch", { url: "https://elsewhere.example.org/data" });
    expect(unlisted).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(loggedLines(logs, "podapp.call").some((line) => line.method === "net.fetch" && line.outcome === "error" && line.code === "not_allowed")).toBe(true);
  });

  it("(4) two host.fetch calls of one run, made together, reach the host twice, each with its own answer", async () => {
    const { device, host } = await setUp("e2e-twice");
    const read = await turn(device, "Read both pages of my app", ["sylo claude-usage both"]);
    expect(read).toContain("page-a");
    expect(read).toContain("page-b");
    expect(
      host?.programs().filter((program) => program.startsWith('U = "http://127.0.0.1:4317/a"') || program.startsWith('U = "http://127.0.0.1:4317/b"')),
    ).toHaveLength(2);
    expect(loggedLines(logs, "podapp.run").find((line) => line.fn === "both")).toMatchObject({ outcome: "ok", calls: 2 });
  });

  it("names the code of a refusal in the log, the run's count and the app's detail when no host is linked", async () => {
    const { device } = await setUp("e2e-nohost", hostAnswer, false);
    const reply = await screenCall(device, "host.fetch", { url: PROFILES });
    expect(reply).toMatchObject({ ok: false, error: { code: "no_host" } });
    expect(loggedLines(logs, "podapp.call").some((line) => line.method === "host.fetch" && line.outcome === "error" && line.code === "no_host")).toBe(true);
    const read = await turn(device, "How's my Claude usage?", ["sylo claude-usage read", "sylo bundle show --id claude-usage"]);
    expect(loggedLines(logs, "podapp.run").find((line) => line.fn === "read")).toMatchObject({ calls: 1, refused: "no_host:1" });
    expect(read).toContain("call host.fetch no_host");
  });

  it("(6) the install runs the app's read once under a provisional grant: ok with a host, and nothing kept as a grant", async () => {
    const { device, host, installed } = await setUp("e2e-selftest", hostAnswer, true, false);
    // The app declares net but its read only uses host.fetch, so the install says the network was not checked rather than a bare ok.
    expect(installed).toContain("self-test: ok, but net.fetch was not called, so the network was not checked.");
    expect(host?.programs().filter((program) => program.startsWith(`U = "${PROFILES}"`))).toHaveLength(1);
    // The person has not allowed anything, so the screen is still refused: the self-test left no grant behind.
    expect(await screenCall(device, "host.fetch", { url: PROFILES })).toMatchObject({ ok: false, error: { code: "not_granted" } });
  });

  it("(7) the install says which call the self-test was refused at when no host is linked", async () => {
    const { installed } = await setUp("e2e-selftest-nohost", hostAnswer, false, false);
    expect(installed).toContain("self-test: host.fetch no_host");
    expect(installed).toContain("until the self-test is ok");
  });

  it("(8) a read that writes is refused in the self-test and saves nothing", async () => {
    const { device } = await setUp("e2e-selftest-write", hostAnswer, false, false);
    const made = await turn(
      device,
      "Make a writer app",
      appOf("writer", 'export async function read(_a, sylo) { await sylo.call("kv.set", { key: "k", value: 1 }); return 1; }'),
    );
    expect(made).toContain("self-test: kv.set not_allowed");
    device.send({ type: "app_call", app: "writer", call: "w-1", method: "kv.get", args: { key: "k" } });
    const kept = await device.until((each) => each.type === "app_result" && each.call === "w-1", WAIT_MS);
    expect(JSON.stringify(kept.frame)).not.toContain('"result":1');
    expect(loggedLines(logs, "podapp.call").some((line) => line.method === "kv.set" && line.outcome === "self_test_refused")).toBe(true);
  });

  it("(12) a read that keys by the person's day from sylo.context() self-tests ok, with no refusal to report", async () => {
    const { device } = await setUp("e2e-selftest-context", hostAnswer, false, false);
    const made = await turn(
      device,
      "Make a habits app",
      appOf("habits-day", "export async function read(_a, sylo) { const day = await sylo.context(); return { today: day.today }; }"),
    );
    expect(made).toContain("self-test: ok.");
    expect(made).not.toContain("was refused");
  });

  it("(11) an answer with decimals reaches the screen, and one too big for a frame fails at once with a named error", async () => {
    const { device } = await setUp("e2e-numbers", hostAnswer, false, false);
    const server =
      'export async function read(a) { return a && a.big ? { text: "x".repeat(130000) } : { latitude: 37.77, current: { temperature_2m: 12.3 } }; }';
    await turn(device, "Make a weather-shaped app", appOf("weather", server));
    const ask = async (call: string, args: Record<string, unknown>): Promise<Extract<ServerFrame, { type: "app_result" }>> => {
      device.send({ type: "app_call", app: "weather", call, method: "app.call", args: { action: "read", args } });
      const frame = await device.until((each) => each.type === "app_result" && each.call === call, WAIT_MS);
      return frame.frame as Extract<ServerFrame, { type: "app_result" }>;
    };
    expect(await ask("d-1", {})).toMatchObject({ ok: true, result: { latitude: 37.77, current: { temperature_2m: 12.3 } } });
    const started = Date.now();
    expect(await ask("d-2", { big: true })).toMatchObject({ ok: false, error: { code: "too_large" } });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(loggedLines(logs, "podapp.answer").some((line) => line.outcome === "too_large")).toBe(true);
  });

  it("(13) two times for one function are two schedules: each says whether its own routine is kept, and the first stays when the second is signed", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const device = await connect(person.name, modes);
    const welcome = (await device.open(0, CAPS_MINOR, "test/1.0", ["pod_bundles", "pod_app_routines"])).find((frame) => frame.type === "welcome");
    if (welcome?.type !== "welcome") {
      throw new Error("no welcome");
    }
    const { id: _, ...session } = person.session(welcome.activationKey ?? "");
    device.send(session);
    await device.drain();
    const schedule = [
      { run: "read", at: ["08:00"] },
      { run: "read", at: ["20:30"] },
    ];
    const commands = appOf("digest", "export async function read() { return { ok: true }; }").map((command) =>
      command
        .replace('"capabilities":[]', '"capabilities":[{"api":"background","why":"Read twice a day"}]')
        .replace('"functions":["read"]', `"functions":["read"],"schedule":${JSON.stringify(schedule)}`),
    );
    expect(await turn(device, "Make a digest app", commands)).toContain('Installed app "digest"');
    device.send({ type: "app_grant", app: "digest", version: 1, capabilities: ["background"], folders: [] });
    await device.until((frame) => frame.type === "app_grants" && frame.apps.some((each) => each.app === "digest"), WAIT_MS);
    const states = (): readonly string[] | undefined => {
      const told = device.arrivals.flatMap(({ frame }) => (frame.type === "app_routines" && frame.app === "digest" ? [frame] : [])).at(-1);
      return told?.items.map((each) => each.state);
    };
    const sign = (at: number): void => {
      const signed = person.routineIntent({ schedule: { tz: "UTC", at: [at] }, scopes: ["core"] });
      device.send({ type: "app_routine", app: "digest", version: 1, run: "read", intent: signed.intent });
    };
    sign(480);
    await vi.waitFor(() => expect(states()).toEqual(["kept", "none"]), WAIT_MS);
    sign(1230);
    await vi.waitFor(() => expect(states()).toEqual(["kept", "kept"]), WAIT_MS);
    const shown = await turn(device, "What does it run?", ["sylo bundle show --id digest"]);
    expect(shown).toContain("schedule: read at 08:00, signed routine: yes");
    expect(shown).toContain("schedule: read at 20:30, signed routine: yes");
  });

  it("(9) an action added in the conversation is callable at the next step of the same turn", async () => {
    const { device } = await setUp("e2e-midturn", hostAnswer, false, false);
    const read = await turn(device, "Make a pocket app and read it", [
      ...appOf("pocket", "export async function read() { return { pocket: 7 }; }"),
      "sylo pocket read",
    ]);
    expect(read).toContain("self-test: ok.");
    expect(read).toContain('"pocket":7');
    expect(read).not.toContain("unknown");
  });

  it("(10) the line after a message names the installed apps beside the skill line, whether or not a Hub skill matched", async () => {
    // The Hub's skills are read from the seed, whose head lives 30 days: the clock is held at its signing, not at the day the tests run.
    holdClock();
    const { device } = await setUp("e2e-appsline");
    const ask = async (text: string, id: string): Promise<string> => {
      const reply = `Seen ${id}.`;
      const scripted = scriptedModel([{ text: [reply] }]);
      model.streamFn = scripted.streamFn;
      device.send({ type: "send", clientMessageId: id, text });
      await replied(device, reply);
      return textOf(scripted.calls[0]?.messages.at(-1));
    };
    const matched = await ask("Cancel my Netflix subscription.", "apps-1");
    expect(matched).toContain("A skill may fit this: sylo skill read --name act-on-a-website.");
    expect(matched).toContain("Their apps: Claude usage (");
    expect(await ask("What should I have for lunch?", "apps-2")).toContain("Their apps: Claude usage (");
    expect(await ask("How is my claude-usage doing?", "apps-3")).toContain(
      "The person's app claude-usage (Claude usage) may fit: sylo bundle actions --id claude-usage",
    );
  });

  it("(5) a browser's companion on an object that is already awake is sent the registry and its grants, and its screen call is answered with the capability and refused without", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const browser = await TestBrowser.create();
    const grant = person.grant(browser.publicKey, {});
    backend.putDeposit(person, grant);
    // A browser's connection, proved as a companion: its hello names `caps`, and the frames are what the proof was answered with.
    const open = async (caps: readonly string[]): Promise<{ companion: Device; frames: ServerFrame[] }> => {
      const response = await syloStub(modes, person.name).fetch("https://sylo.invalid/connect", {
        headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "companion", [GRANT_HEADER]: encodeBase64url(grant.id) },
      });
      if (response.webSocket === null) {
        throw new Error(`no WebSocket: ${response.status}`);
      }
      drainAtEnd(person.name, modes);
      const companion = new Device(response.webSocket);
      companion.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: [...caps] } as never);
      const welcome = (await companion.drain()).find((frame) => frame.type === "welcome");
      if (welcome?.type !== "welcome") {
        throw new Error("no welcome");
      }
      const proof = await browser.proof({
        account: person.account,
        grant: grant.id,
        activationKey: welcome.activationKey ?? "",
        challenge: welcome.challenge ?? "",
      });
      companion.send({ type: "companion", grant: grant.intent, proof });
      return { companion, frames: await companion.answered() };
    };
    // The first browser wakes the object and makes the app; the next ones open on an object that is already awake.
    const first = await open(["pod_bundles", "pod_apps_any_client"]);
    await setUp(person.name, hostAnswer, true, true, first.companion);

    const capped = await open(["pod_bundles", "pod_apps_any_client"]);
    expect(capped.frames.find((frame) => frame.type === "bundles")).toMatchObject({ on: true, items: [{ id: "claude-usage" }] });
    expect(capped.frames.find((frame) => frame.type === "app_grants")).toMatchObject({ apps: [{ app: "claude-usage" }] });
    capped.companion.send({ type: "bundle_get", id: "claude-usage" });
    await capped.companion.until((frame) => frame.type === "bundle_data" && frame.id === "claude-usage" && frame.missing !== true);
    capped.companion.send({ type: "app_call", app: "claude-usage", call: "k-1", method: "host.fetch", args: { url: PROFILES, pick: PICK } });
    const answered = await capped.companion.until((frame) => frame.type === "app_result" && frame.call === "k-1");
    expect(answered.frame).toMatchObject({ ok: true, result: { status: 200, body: NUMBERS } });

    const plain = await open(["pod_bundles"]);
    expect(plain.frames.some((frame) => frame.type === "bundles")).toBe(false);
    plain.companion.send({ type: "app_call", app: "claude-usage", call: "k-2", method: "host.fetch", args: { url: PROFILES } });
    const refused = await plain.companion.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error", code: "device_required" });
  });

  it("(6) a browser's companion grants net and host.fetch, and the view's net.fetch and host.fetch are both answered from the store", async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
        return backend.handle(request);
      }
      return request.url.startsWith("https://example.com/")
        ? Promise.resolve(new Response('{"hello":"world"}', { headers: { "content-type": "application/json" } }))
        : real(input, init);
    });
    const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
    await keyRelease.fetch("https://keyrelease.internal/test/up");
    const browser = await TestBrowser.create();
    const grant = person.grant(browser.publicKey, {});
    backend.putDeposit(person, grant);
    const response = await syloStub(modes, person.name).fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "companion", [GRANT_HEADER]: encodeBase64url(grant.id) },
    });
    if (response.webSocket === null) {
      throw new Error(`no WebSocket: ${response.status}`);
    }
    drainAtEnd(person.name, modes);
    const companion = new Device(response.webSocket);
    companion.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["pod_bundles", "pod_apps_any_client"] } as never);
    const welcome = (await companion.drain()).find((frame) => frame.type === "welcome");
    if (welcome?.type !== "welcome") {
      throw new Error("no welcome");
    }
    const proof = await browser.proof({
      account: person.account,
      grant: grant.id,
      activationKey: welcome.activationKey ?? "",
      challenge: welcome.challenge ?? "",
    });
    companion.send({ type: "companion", grant: grant.intent, proof });
    const frames = await companion.answered();
    expect(frames.filter((frame) => frame.type === "app_grants").flatMap((frame) => (frame.type === "app_grants" ? frame.apps : []))).toEqual([]);
    // The app is made and installed by the same companion, before it allows anything.
    await setUp(person.name, hostAnswer, true, false, companion);
    companion.send({ type: "app_grant", app: "claude-usage", version: 1, capabilities: ["host.fetch", "net"], folders: [] });
    const answered = await companion.until(
      (frame) => frame.type === "app_grants" && frame.apps.some((each) => each.app === "claude-usage" && each.capabilities.length === 2),
      WAIT_MS,
    );
    expect(answered.frame).toMatchObject({ apps: [{ app: "claude-usage", version: 1, capabilities: ["host.fetch", "net"] }] });
    // The grant was kept, and the line says which app and capabilities: this is the seam where a grant used to vanish without a word.
    expect(loggedLines(logs, "podapp.grant").find((line) => line.app === "claude-usage")).toMatchObject({ kept: true, capabilities: "host.fetch,net" });
    calls += 1;
    const net = `n-${calls}`;
    companion.send({ type: "app_call", app: "claude-usage", call: net, method: "net.fetch", args: { url: "https://example.com/data" } });
    const netAnswer = await companion.until((frame) => frame.type === "app_result" && frame.call === net, WAIT_MS);
    expect(netAnswer.frame).toMatchObject({ ok: true, result: { status: 200 } });
    expect(JSON.stringify(netAnswer.frame)).toContain("hello");
    calls += 1;
    const viaHost = `n-${calls}`;
    companion.send({ type: "app_call", app: "claude-usage", call: viaHost, method: "host.fetch", args: { url: PROFILES, pick: PICK } });
    const hostAnswerFrame = await companion.until((frame) => frame.type === "app_result" && frame.call === viaHost, WAIT_MS);
    expect(hostAnswerFrame.frame).toMatchObject({ ok: true, result: { status: 200, body: NUMBERS } });
    // Both came from the store the grant was kept in: no call is refused for a grant the frame already says is held.
    expect(loggedLines(logs, "podapp.call").some((line) => line.outcome === "not_granted")).toBe(false);
  });
});
