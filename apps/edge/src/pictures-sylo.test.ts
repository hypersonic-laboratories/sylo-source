// The pictures your Sylo makes, in a person's own Sylo end to end in workerd (client protocol, rules 910 to 914; commands spec, rules 201 and 202): a turn
// runs `sylo image make` against a recorded answer in the shape OpenRouter gives, the message after it carries the picture's card, a device reads the body,
// it all survives an eviction, an older connection hears nothing of it, and what is logged is a count, a size and the Sparks, never a word of the prompt.
import { abortAllDurableObjects, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { ArtifactRef } from "@sylo/loop/artifact-store";
import { scriptedModel } from "@sylo/loop/testing";
import { PICTURE_MINOR } from "@sylo/protocol/client/artifacts";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sparksOf } from "./sparks.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const world = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  requests: [] as { url: string; headers: Headers; body: unknown }[],
  /** While true, the picture's call waits for `finish`, standing in for one slower than the turn. */
  slow: false,
  finish: undefined as (() => void) | undefined,
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => world.streamFn,
  labelModel: () => undefined,
}));
vi.mock("./images.ts", async (original) => {
  const real = await original<typeof import("./images.ts")>();
  return { ...real, imagesFromEnv: () => real.fakeImages() };
});

const COST_USD = 0.0336;

// A PNG of 1024 by 1024 as far as the fake engine reads one: the signature, the IHDR chunk's length and name, then the size.
function recordedPng(): string {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, 1024);
  new DataView(bytes.buffer).setUint32(20, 1024);
  return btoa(String.fromCharCode(...bytes));
}

vi.mock("./model/picture-make.ts", async (original) => {
  const real = await original<typeof import("./model/picture-make.ts")>();
  return {
    ...real,
    pictureMakerFromEnv: (
      _env: unknown,
      _send: unknown,
      spend?: Parameters<typeof real.pictureMakerFromEnv>[2],
      guard?: Parameters<typeof real.pictureMakerFromEnv>[3],
    ) =>
      real.pictureMakerFromEnv(
        { MODEL_BASE_URL: "https://openrouter.test/api/v1", OPENROUTER_API_KEY: "test-key" },
        async (url, init) => {
          world.requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
          if (world.slow) {
            await new Promise<void>((resolve) => {
              world.finish = resolve;
            });
          }
          return Response.json({
            choices: [
              { message: { role: "assistant", content: "", images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${recordedPng()}` } }] } },
            ],
            usage: { cost: COST_USD },
          });
        },
        spend,
        guard,
      ),
  };
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const CANARY = "zanzibar";

afterEach(() => {
  vi.restoreAllMocks();
  world.requests.length = 0;
  world.slow = false;
  world.finish = undefined;
});

function hear(lines: string[]): void {
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
  }
}

async function open(userId: string, minor = PICTURE_MINOR): Promise<Device> {
  const device = await connect(userId);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
  await device.drain();
  return device;
}

async function say(device: Device, text: string, reply: string): Promise<void> {
  device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await vi.waitFor(() => expect(device.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === reply)).toBe(true), {
    timeout: WAIT_MS,
  });
  await device.until((frame) => frame.type === "presence" && frame.state === "idle", WAIT_MS);
}

function cardsOn(frame: ServerFrame | undefined): readonly ArtifactRef[] {
  return frame?.type === "message" && frame.from === "sylo" ? (frame.artifacts ?? []) : [];
}

function replyTo(device: Device, text: string): ServerFrame | undefined {
  return device.arrivals.map(({ frame }) => frame).find((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text);
}

describe("the pictures your Sylo makes", () => {
  it("makes one in a turn, hangs it on the next message, reads it back, and keeps no word of the prompt in the log", { timeout: TEST_MS }, async () => {
    const userId = "pictures turn";
    const lines: string[] = [];
    hear(lines);
    const device = await open(userId);
    world.streamFn = scriptedModel([
      { commands: [`sylo image make --prompt "A hedgehog reading a newspaper, ${CANARY}"`] },
      { text: ["Here is your hedgehog."] },
    ]).streamFn;
    await say(device, "Make me a picture of a hedgehog reading a newspaper", "Here is your hedgehog.");

    // The request that left: the model's zero-retention routing, the picture asked for as words, and nothing that names the person.
    expect(world.requests).toHaveLength(1);
    expect(world.requests[0]?.body).toMatchObject({
      model: "microsoft/mai-image-2.6",
      modalities: ["image"],
      provider: { zdr: true, data_collection: "deny" },
    });
    expect(JSON.stringify(world.requests[0]?.body)).not.toContain(userId);
    expect(Object.keys(world.requests[0]?.body as object)).not.toContain("user");

    const message = replyTo(device, "Here is your hedgehog.");
    expect(message).toMatchObject({
      type: "message",
      artifacts: [{ kind: "picture", format: "webp", state: "ready", version: 1, excerpt: expect.stringMatching(/^\d+x\d+$/u) }],
    });
    const id = cardsOn(message)[0]?.id ?? "";
    expect(device.arrivals.some(({ frame }) => frame.type === "artifact" && frame.artifact.id === id && frame.artifact.kind === "picture")).toBe(true);

    device.send({ type: "artifact_get", requestId: "get-1", id });
    const { frame: body } = await device.until((frame) => frame.type === "artifact_body" && frame.requestId === "get-1", WAIT_MS);
    expect(body).toMatchObject({ id, version: 1, format: "webp" });
    const text = body.type === "artifact_body" && "text" in body ? body.text : "";
    expect(text).toMatch(/^[A-Za-z0-9+/]+={0,2}$/u);
    // A WebP: RIFF, then WEBP, as base64 starts.
    expect(atob(text.slice(0, 16)).slice(0, 4)).toBe("RIFF");

    // The pictures are not documents: `sylo doc list` finds none of them.
    world.streamFn = scriptedModel([{ commands: ["sylo doc list"] }, { text: ["No documents."] }]).streamFn;
    await say(device, "List my documents", "No documents.");

    // After an eviction the library, the body and the card on the message come back.
    await abortAllDurableObjects();
    const again = await open(userId);
    again.send({ type: "artifacts_list", requestId: "list-1" });
    const { frame: page } = await again.until((frame) => frame.type === "artifacts_page" && frame.requestId === "list-1", WAIT_MS);
    expect(page.type === "artifacts_page" ? page.artifacts.map((each) => each.id) : []).toEqual([id]);
    again.send({ type: "artifact_get", requestId: "get-2", id });
    expect((await again.until((frame) => frame.type === "artifact_body" && frame.requestId === "get-2", WAIT_MS)).frame).toMatchObject({
      format: "webp",
      text,
    });

    // What was logged says a picture was made, its size and what it cost in Sparks, and nothing of what it was made from.
    vi.restoreAllMocks();
    const logged = lines.join("\n");
    expect(logged).toContain("picture.made");
    expect(logged).toContain(String(sparksOf(COST_USD)));
    for (const word of [CANARY, "hedgehog", "newspaper", id, text.slice(0, 40)]) {
      expect(logged, word).not.toContain(word);
    }
  });

  it("tells a connection of an older minor nothing of it", { timeout: TEST_MS }, async () => {
    const userId = "pictures older minor";
    const old = await open(userId, PICTURE_MINOR - 1);
    const current = await open(userId);
    world.streamFn = scriptedModel([{ commands: ['sylo image make --prompt "A lighthouse at dusk"'] }, { text: ["Made it."] }]).streamFn;
    await say(current, "Draw a lighthouse", "Made it.");
    expect(cardsOn(replyTo(current, "Made it."))).toHaveLength(1);

    await vi.waitFor(
      () => expect(old.arrivals.some(({ frame }) => frame.type === "message" && frame.from === "sylo" && frame.text === "Made it.")).toBe(true),
      {
        timeout: WAIT_MS,
      },
    );
    const heard = old.arrivals.map(({ frame }) => frame);
    expect(heard.some((frame) => frame.type === "artifact")).toBe(false);
    expect(heard.flatMap((frame) => cardsOn(frame))).toEqual([]);
  });

  it("hangs a picture that outlasts its turn under the reply that tells how it ended", { timeout: TEST_MS }, async () => {
    const userId = "pictures outlast";
    const device = await open(userId);
    world.slow = true;
    const scripted = scriptedModel([
      { commands: ['sylo image make --prompt "A fox"'] },
      { text: ["Still drawing."] },
      { text: ["Here it is."] },
      { text: ["Here it is."] },
    ]);
    world.streamFn = scripted.streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Draw a fox" });
    await vi.waitFor(() => expect(world.finish).toBeDefined(), { timeout: WAIT_MS });
    // The person writes again while it draws: the turn goes on without it, answers and ends.
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "How long will it take?" });
    await vi.waitFor(() => expect(replyTo(device, "Still drawing.")).toBeDefined(), { timeout: WAIT_MS });
    expect(cardsOn(replyTo(device, "Still drawing."))).toEqual([]);
    // It ends inside the object, as its own work does.
    await runInDurableObject(syloStub(env, userId), () => {
      world.finish?.();
    });
    await vi.waitFor(() => expect(replyTo(device, "Here it is.")).toBeDefined(), { timeout: WAIT_MS });
    expect(cardsOn(replyTo(device, "Here it is."))).toHaveLength(1);
  });
});
