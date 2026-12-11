// A browser's companion talks in a ghost chat as a device does, end to end in workerd (client protocol rules 1127 to 1134): the turn is answered to that connection,
// and another connection of the account hears nothing. The frames were once refused `device_required` and the web's message waited for ever.
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, AssistantMessageEvent } from "./model/contract.ts";
import { type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "./test-backend.ts";
import { connect, connectCompanion, type Device } from "./test-device.ts";

const REPLY = "COMPANIONREPLY-52d1";

vi.mock("./turn-host.ts", () => {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const done: AssistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "COMPANIONREPLY-52d1" }],
    api: "t",
    provider: "t",
    model: "t",
    usage,
    stopReason: "stop",
    timestamp: 0,
  };
  return {
    turnModel: () => undefined,
    labelModel: () => undefined,
    callModel: () => () => {
      const events: AssistantMessageEvent[] = [{ type: "text_delta", contentIndex: 0, delta: "COMPANIONREPLY-52d1", partial: done }];
      return {
        async *[Symbol.asyncIterator]() {
          for (const event of events) {
            yield event;
          }
        },
        result: async () => done,
      };
    },
    callModelOn: () => () => {
      throw new Error("not asked");
    },
  };
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

afterEach(() => {
  (globalThis as { loopModes?: string | undefined }).loopModes = undefined;
  vi.restoreAllMocks();
});

async function world(): Promise<{ readonly person: TestPerson; readonly browser: TestBrowser; readonly grant: SignedRoutine }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = person.grant(browser.publicKey, {});
  backend.putDeposit(person, grant);
  return { person, browser, grant };
}

async function companion(w: Awaited<ReturnType<typeof world>>): Promise<Device> {
  const device = await connectCompanion(w.person.name, encodeBase64url(w.grant.id), undefined, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["ghost"] } as never);
  const welcome = (await device.drain()).find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
  const proof = await w.browser.proof({
    account: w.person.account,
    grant: w.grant.id,
    activationKey: welcome?.activationKey ?? "",
    challenge: welcome?.challenge ?? "",
  });
  device.send({ type: "companion", grant: w.grant.intent, proof });
  await device.answered();
  await device.drain();
  return device;
}

describe("a ghost from a browser's companion", () => {
  it("is answered to the companion, not refused device_required, and no other connection hears it", { timeout: 30_000 }, async () => {
    const w = await world();
    (globalThis as { loopModes?: string | undefined }).loopModes = `${encodeBase64url(w.person.account)}=lab`;
    const browser = await companion(w);
    const phone = await connect(w.person.name, modes);
    await phone.open(0, CAPS_MINOR, "test/1.0", ["ghost"]);

    browser.send({ type: "ghost_send", ghost: "ghost-web-1", id: "msg-web-0001", text: "hello", before: 0 });
    const { frame } = await browser.until((sent) => sent.type === "ghost_reply" && sent.final);
    expect(browser.arrivals.some((arrival) => arrival.frame.type === "error")).toBe(false);
    expect(frame).toMatchObject({ type: "ghost_reply", ghost: "ghost-web-1", id: "msg-web-0001", final: true });
    expect(JSON.stringify(frame)).toContain(REPLY);
    browser.send({ type: "ghost_close", ghost: "ghost-web-1" });
    await browser.answered();
    expect((await phone.drain()).some((heard) => heard.type.startsWith("ghost_"))).toBe(false);
  });
});
