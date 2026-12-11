// A frame that waits for a device's sub-intent must not hold back the frames behind it: the `session` frame that brings the sub-intent is one of
// them. These run an account's Sylo in workerd, where the wait is the real one (15 and 20 seconds), so a frame answered inside the test's few seconds
// was answered by the sub-intent, not by the wait running out.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

// Your Sylo's turns would call a model; nothing here starts one.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

// Well inside the shortest wait (15 seconds), with room for a busy machine.
const ANSWER_MS = 6000;

const woken = new Set<string>();

afterEach(async () => {
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface World {
  readonly person: TestPerson;
  readonly device: Device;
  readonly activationKey: string;
}

/** An account's Sylo whose device holds a session (conversation and core), and nothing else: no `files`, no `connectors`. */
async function setUp(): Promise<World> {
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  serve(new TestBackend(person));
  woken.add(person.name);
  const device = await connect(person.name);
  const opened = await device.open(0, SERVER_MINOR);
  const found = opened.find((frame) => frame.type === "welcome");
  const activationKey = found?.type === "welcome" ? found.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session);
  await device.drain();
  return { person, device, activationKey };
}

function subIntent(world: World, scope: "files" | "connectors") {
  const { id: _, ...frame } = world.person.session(world.activationKey, { kind: "sub", scopes: [{ scope, epoch: 1 }] });
  return frame;
}

function sent<T extends ServerFrame["type"]>(device: Device, type: T, matches: (frame: Extract<ServerFrame, { type: T }>) => boolean = () => true) {
  return device
    .until((frame): boolean => frame.type === type && matches(frame as Extract<ServerFrame, { type: T }>), ANSWER_MS)
    .catch(() => Promise.reject(new Error(`no ${type} in ${ANSWER_MS} ms`)));
}

describe("a frame that waits for a device's sub-intent", () => {
  it(
    "files_list is answered when the sub-intent behind it arrives, not when the wait runs out",
    async () => {
      const world = await setUp();
      world.device.send({ type: "files_list", requestId: "l-1" });
      await sent(world.device, "intent_request", (frame) => frame.scope === "files" && frame.state === "open");
      world.device.send(subIntent(world, "files"));
      const page = await sent(world.device, "files_page", (frame) => frame.requestId === "l-1");
      expect(page.frame).toEqual({ type: "files_page", requestId: "l-1", files: [] });
    },
    ANSWER_MS * 3,
  );

  it(
    "files_list is answered no_keys when the person says no, not when the wait runs out",
    async () => {
      const world = await setUp();
      world.device.send({ type: "files_list", requestId: "l-1" });
      const asked = await sent(world.device, "intent_request", (frame) => frame.scope === "files" && frame.state === "open");
      world.device.send({ type: "intent_decline", requestId: asked.frame.type === "intent_request" ? asked.frame.requestId : "" });
      const page = await sent(world.device, "files_page", (frame) => frame.requestId === "l-1");
      expect(page.frame).toMatchObject({ type: "files_page", requestId: "l-1", code: "no_keys" });
    },
    ANSWER_MS * 3,
  );

  it(
    "files frames still answer in the order they came",
    async () => {
      const world = await setUp();
      world.device.send({ type: "files_list", requestId: "l-1" }, { type: "usage_get", requestId: "u-1" }, { type: "files_list", requestId: "l-2" });
      await sent(world.device, "intent_request", (frame) => frame.scope === "files" && frame.state === "open");
      world.device.send(subIntent(world, "files"));
      await sent(world.device, "files_page", (frame) => frame.requestId === "l-2");
      const answered = world.device.arrivals.flatMap(({ frame }) => (frame.type === "files_page" || frame.type === "usage" ? [frame.requestId] : []));
      expect(answered).toEqual(["l-1", "u-1", "l-2"]);
    },
    ANSWER_MS * 3,
  );

  it(
    "a change of a connection's permissions is answered when the sub-intent behind it arrives, not when the wait runs out",
    async () => {
      const world = await setUp();
      world.device.send({ type: "connector_permissions", requestId: "p-1", connection: "c1", allow: ["read"], from: 0 });
      await sent(world.device, "intent_request", (frame) => frame.scope === "connectors" && frame.state === "open");
      world.device.send(subIntent(world, "connectors"));
      const result = await sent(world.device, "permissions_result", (frame) => frame.requestId === "p-1");
      // The connection is not one this Sylo keeps: that it says so, and not that no device answered, is the proof the sub-intent reached it.
      expect(result.frame).toMatchObject({ type: "permissions_result", requestId: "p-1", outcome: "failed", code: "not_found" });
    },
    ANSWER_MS * 3,
  );
});
