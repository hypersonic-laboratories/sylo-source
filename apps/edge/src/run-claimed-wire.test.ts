// A task's closing reply goes to the person as written in the lab mode, which reads it against nothing and sends nothing back; the default mode asks nothing
// either. End to end in an account's Sylo in workerd. The object is `ModesSylo` (vitest.main.ts).
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, splitModel } from "@sylo/loop/testing";
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined, asked: [] as string[] }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => wire.model,
  toolModel: () => undefined,
  // The turn's own model reading a reply beside its commands: a yes for every reply a task's closing reply asks about (the check of a turn's reply also carries
  // what Personal Info holds: it is answered no). Every other small call has no answer.
  labelModel: () => (request: { readonly user: string }) => {
    if (request.user.startsWith("<did>") && request.user.includes("<kept>")) {
      return Promise.resolve({ text: '{"unbacked":false}', costUsd: 0, answered: true as const });
    }
    if (request.user.startsWith("<did>")) {
      wire.asked.push(request.user);
      return Promise.resolve({ text: '{"unbacked":true}', costUsd: 0, answered: true as const });
    }
    return Promise.resolve({ costUsd: 0 });
  },
}));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const WAIT_MS = 30_000;
const CLAIM = "Chart's attached, script below.";
const CORRECTED = "No chart was made; the totals are in this message.";

afterEach(() => {
  wire.asked = [];
  vi.restoreAllMocks();
});

async function open(): Promise<Device> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  const device = await connect(person.name, modes);
  const frames = await device.open(0, DETAILS_MINOR);
  const found = frames.find((frame: ServerFrame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...signed } = person.session(key);
  device.send(signed as ClientFrame);
  await device.drain();
  return device;
}

/** A turn that starts one task, whose closing reply is `closing` in turn. */
async function runTask(device: Device, closing: readonly string[], until: string): Promise<void> {
  const conversation = scriptedModel([{ commands: ['sylo task start --title "October chart" --brief "Chart October spending."'] }], { text: ["On it."] });
  const task = scriptedModel(closing.map((text) => ({ text: [text] })));
  wire.model = splitModel(conversation, task);
  device.send({ type: "send", clientMessageId: `m-${crypto.randomUUID()}`, text: "chart my October spending" });
  await device.until((frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes(until), WAIT_MS);
  await device.drain();
}

const saidBy = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));

describe("a task's closing reply in a mode without the phrase nets", () => {
  it("is read against nothing in lab: a reply that tells of a chart no command made reaches the person as written, and no model is asked", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    }
    const device = await open();
    await runTask(device, [CLAIM, CORRECTED], CLAIM);
    await device.drain();
    expect(wire.asked).toEqual([]);
    expect(lines.filter((line) => line.includes("run.claimed"))).toEqual([]);
    expect(saidBy(device)).toContain(CLAIM);
    expect(saidBy(device).join("\n")).not.toContain("No chart was made");
  }, 90_000);
});
