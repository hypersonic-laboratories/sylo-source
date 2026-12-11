// The Mac's hands on its own Sylo, end to end in the workerd a home ships, its bundle built from this commit (the device-host spec, rules 89 to
// 96; the client protocol, rules 972 to 977): the host connects to the runtime's loopback socket with the per-boot secret, never through the
// relay; only a host proved by the home device links, one with no proof or another device's is closed with 1008; and a send goes in two steps,
// its prepare answered with the device's approval and its commit sent once, across a reconnect of the host as well. The host here speaks the
// frames the desktop app's connection speaks, with the computer's own dev device signing its proof and approvals.

import { rmSync } from "node:fs";
import type { DevDevice, TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { HOST_PROOF_MINOR, type HostFrame, type ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Frame, type Home, modelStream, ok, Phone, startHome, testRoot, type World } from "./test-runtime.ts";
import { until } from "./testing.ts";

// biome-ignore lint/security/noSecrets: a test phone number in Portugal's mobile range, no one's.
const PHONE = "+351912345678";
const SEND = `sylo mac messages-send --to ${PHONE} --text "On my way"`;
/** A link's secret as a host makes one: here a fixed word of the right length, made at run time. */
const LINK_SECRET = "h".repeat(43);

/** OpenRouter's event stream for a reply that runs `commands`, one `sylo` call each. */
function toolStream(commands: readonly string[]): Uint8Array {
  const calls = commands.map((command, index) => ({
    index,
    id: `call_${index}_${command.length}`,
    type: "function",
    function: { name: "sylo", arguments: JSON.stringify({ command }) },
  }));
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", content: null, tool_calls: calls } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 12, completion_tokens: 1, cost: 0.001 } },
  ];
  return new TextEncoder().encode(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

/** The Mac's host on the runtime's loopback socket, as the desktop app connects (device-host spec, rule 89): `sylo.host`, `Sylo-Local`, no token. */
class LocalHost {
  readonly frames: ToHostFrame[] = [];
  readonly closed: Promise<number>;
  readonly #socket: WebSocket;
  readonly #opened: Promise<void>;

  constructor(port: number, secret: string) {
    // Node's WebSocket takes headers beside its protocols, as the Mac's URL session sends `Sylo-Local`.
    const init = { protocols: ["sylo", "sylo.host"], headers: { "Sylo-Local": secret } };
    this.#socket = new WebSocket(`ws://127.0.0.1:${port}/host`, init as unknown as string[]);
    this.#opened = new Promise((resolve, reject) => {
      this.#socket.addEventListener("open", () => resolve(), { once: true });
      this.#socket.addEventListener("error", () => reject(new Error("the host's socket didn't open")), { once: true });
    });
    this.closed = new Promise((resolve) => this.#socket.addEventListener("close", (event) => resolve(event.code), { once: true }));
    this.#socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(String(event.data));
      if (decoded.ok) {
        this.frames.push(decoded.frame);
      }
    });
  }

  send(frame: HostFrame): void {
    this.#socket.send(encodeHostFrame(frame));
  }

  close(code = 1001): void {
    this.#socket.close(code === 1001 ? 1000 : code);
  }

  /** Says hello and waits for the welcome's activation key, which a proof names (client protocol, rule 972). */
  async hello(): Promise<Uint8Array> {
    await this.#opened;
    this.send({ type: "hello", minor: HOST_PROOF_MINOR, afterSeq: 0, client: "sylo-mac/0.1.0" });
    await until(() => this.frames.some((frame) => frame.type === "welcome"), 10_000, "the host's welcome");
    const welcome = this.frames.find((frame) => frame.type === "welcome");
    const key = welcome?.type === "welcome" ? decodeBase64url(welcome.activationKey ?? "") : undefined;
    if (key === undefined || key.length === 0) {
      throw new Error("a welcome without the activation key");
    }
    return key;
  }

  identify(hostId: string, proof?: Uint8Array): void {
    this.send({
      type: "host_hello",
      hostId,
      secret: LINK_SECRET,
      platform: "macos",
      label: "Studio Mac",
      app: "sylo-mac/0.1.0",
      ops: [...deviceHostOps],
      state: "ready",
      ...(proof === undefined ? {} : { proof: encodeBase64url(proof) }),
    });
  }

  calls(): Extract<ToHostFrame, { type: "host_call" }>[] {
    return this.frames.filter((frame): frame is Extract<ToHostFrame, { type: "host_call" }> => frame.type === "host_call");
  }

  async call(index: number, ms = 30_000): Promise<Extract<ToHostFrame, { type: "host_call" }>> {
    await until(() => this.calls().length > index, ms, `host call ${index}`);
    return this.calls()[index] as Extract<ToHostFrame, { type: "host_call" }>;
  }
}

/** A host proof `device` makes for `hostId` and the welcome's activation (crypto objects spec, rule 238). */
function proofOf(world: World, device: DevDevice, hostId: string, activationKey: Uint8Array): Uint8Array {
  const aud = ok(world.crypto.decodeObject("activation-key", activationKey)).id;
  const members: TapeMap = { account: world.account, bundle: world.chain.last().head, host: hostId, aud, at: Date.now() };
  return ok(device.sign("host-proof", members, "background")).signed;
}

/**
 * The computer's approval of a prepare's action object, with its presence key (crypto objects spec, rule 243). `nbf` is at least two minutes
 * after the home's storage began (rule 79), which was no later than `ready`, and within the two minutes of skew a check allows.
 */
function approvalOf(world: World, action: Uint8Array, hostId: string, ready: number): string {
  const nbf = ready + 121_000;
  const members: TapeMap = {
    account: world.account,
    bundle: world.chain.last().head,
    action: ok(world.crypto.decodeObject("action", action)).id,
    count: 1,
    nbf,
    exp: nbf + 300_000,
    ext: { "!acting": hostId },
  };
  return encodeBase64url(ok(world.mac.sign("approval", members, "passcode")).signed);
}

async function proved(home: Home, hostId: string): Promise<LocalHost> {
  const host = new LocalHost(home.workerd.port, encodeBase64url(home.keeper.secret));
  const key = await host.hello();
  host.identify(hostId, proofOf(home.world, home.world.mac, hostId, key));
  return host;
}

describe("the Mac's hands on its own Sylo", () => {
  const root = testRoot();
  let home: Home;
  let ready = 0;

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root));
    ready = Date.now();
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("takes no host without the per-boot secret, before the upgrade", async () => {
    const wrong = new LocalHost(home.workerd.port, encodeBase64url(new Uint8Array(32).fill(3)));
    await expect(wrong.hello()).rejects.toThrow();
  });

  it("closes a host with no proof, or one another device of the person's signed, with 1008, and links neither", async () => {
    const { world } = home;
    const unproved = new LocalHost(home.workerd.port, encodeBase64url(home.keeper.secret));
    await unproved.hello();
    unproved.identify("mac-unproved");
    expect(await unproved.closed).toBe(1008);

    const phone = world.phone;
    const other = new LocalHost(home.workerd.port, encodeBase64url(home.keeper.secret));
    const key = await other.hello();
    other.identify("mac-other", proofOf(world, phone, "mac-other", key));
    expect(await other.closed).toBe(1008);
  });

  it("links a host the home device proved, and a send goes as a prepare and one commit, which a reconnect never sends again", async () => {
    const { relay, world } = home;
    const host = await proved(home, "mac-home");
    const phone = await Phone.open(world, relay);
    await phone.connect();
    await until(() => phone.inner.some((frame) => frame.type === "hosts" && JSON.stringify(frame).includes("mac-home")), 15_000, "the Mac listed to the phone");
    let turns = 0;
    relay.answer = (request: Frame, body: Uint8Array) => {
      if (request.role !== "turn") {
        return { status: 200, body: new TextEncoder().encode(JSON.stringify({ vectors: [] })) };
      }
      // The plan of a message's first words is a call of its own before the turn's: it is not one of the runs the command's two calls count.
      if (Buffer.from(body).toString().includes("You read the first words of a message")) {
        return { status: 200, body: modelStream("Told her.") };
      }
      turns += 1;
      // The first run of the command reads its manual (a consequential action's first call), the second runs it, then the reply.
      return { status: 200, body: turns <= 2 ? toolStream([SEND]) : modelStream("Told her.") };
    };
    phone.say({ type: "send", clientMessageId: "hands-1", text: "Tell Ana I'm on my way" });
    const prepare = await host.call(0);
    expect(prepare).toMatchObject({ op: "messages_send", args: { to: PHONE, text: "On my way" } });
    expect(prepare.action).toBeDefined();
    // The hands' call never went through the relay: the tunnel carried no host frame and no word of the call but the model's own.
    expect(relay.frames.some((frame) => frame.type.startsWith("host_"))).toBe(false);
    const action = decodeBase64url(prepare.action ?? "") ?? new Uint8Array();
    await until(() => Date.now() >= ready + 3000, 5000, "the approval's start inside the skew");
    const approval = approvalOf(world, action, "mac-home", ready);
    host.send({ type: "host_result", callId: prepare.callId, outcome: "approved", approval });
    const commit = await host.call(1);
    expect(commit).toMatchObject({ op: "messages_send", args: prepare.args, work: prepare.work });
    expect(commit.commit).toBe(encodeBase64url(ok(world.crypto.decodeObject("approval", decodeBase64url(approval) ?? new Uint8Array())).id));

    // The Mac drops before it answers, and comes back with a fresh proof: the commit isn't sent again, and its result, kept, is.
    host.close();
    await host.closed;
    const again = await proved(home, "mac-home");
    await until(() => again.frames.some((frame) => frame.type === "pong" || frame.type === "host_call"), 3000, "a frame after the hello").catch(
      () => undefined,
    );
    again.send({ type: "host_result", callId: commit.callId, outcome: "done", text: "Sent to Ana.", grant: "asked" });
    // The prepare's approval said again, as a host that kept it would, finds it used: nothing more is sent.
    again.send({ type: "host_result", callId: prepare.callId, outcome: "approved", approval });
    await until(() => phone.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("Told her.")), 30_000, "the turn's reply");
    expect(again.calls().filter((call) => call.commit !== undefined)).toEqual([]);
    expect([...host.calls(), ...again.calls()].filter((call) => call.commit !== undefined)).toHaveLength(1);
    phone.close();
  }, 90_000);
});
