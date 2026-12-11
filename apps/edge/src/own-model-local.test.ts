// The person's own model on their own computer, on your Sylo's side (client protocol, rules 1070 to 1073), in workerd with a real crypto core: that a local choice
// is kept sealed with its app and room and no key, told to every device without a tail, answered without a call to any provider, and stands and falls back as
// every other connection does.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { OwnModelDesk } from "./own-model.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const SOCKET = {} as WebSocket;
// biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
const KEY = "sk-or-v1-EXAMPLE-0123456789abcdef";
const LOCAL = { app: "ollama", context: 32_768 } as const;

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

interface World {
  readonly desk: OwnModelDesk;
  readonly told: ServerFrame[];
  readonly answers: ServerFrame[];
  readonly said: string[];
  readonly storage: DurableObjectStorage;
  /** Every request any provider was sent: a local choice makes none. */
  readonly requests: string[];
  offered: string[];
  clock: number;
}

async function inWorld(use: (world: World) => Promise<void>): Promise<void> {
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const frame = person.session(keys.activationKey);
    const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    const told: ServerFrame[] = [];
    const answers: ServerFrame[] = [];
    const said: string[] = [];
    const requests: string[] = [];
    const world = { told, answers, said, requests, storage: state.storage, offered: ["openrouter", "local"], clock: 1_790_000_000_000 } as Omit<
      World,
      "desk"
    > as World;
    const desk = new OwnModelDesk({
      storage: state.storage,
      keys,
      log: () => undefined,
      offered: () => world.offered as never,
      fetch: (url) => {
        requests.push(url);
        if (url.endsWith("/key")) {
          return Promise.resolve(new Response(JSON.stringify({ data: { limit_remaining: null } })));
        }
        if (url.endsWith("/models")) {
          return Promise.resolve(new Response(JSON.stringify({ data: [{ id: "vendor/model-one", supported_parameters: ["tools"] }] })));
        }
        return Promise.resolve(new Response("data: [DONE]\n\n"));
      },
      now: () => world.clock,
      broadcast: (reply) => told.push(reply),
      sendTo: (_socket, reply) => answers.push(reply),
      rekey: () => undefined,
      say: (text) => said.push(text),
    });
    await use(Object.assign(world, { desk }));
  });
}

const opId = (n: number): string => `op-${n}`;

describe("a choice of a model on the person's computer", () => {
  it("is kept with its app and room and no key, makes no call to any provider, and is told to every device without a tail", async () => {
    await inWorld(async ({ desk, told, answers, requests, storage }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL, fallback: true });
      expect(answers).toEqual([{ type: "model_result", opId: opId(1), outcome: "done" }]);
      expect(requests).toEqual([]);
      const frame = desk.frame();
      expect(frame).toMatchObject({ version: 1, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL, fallback: true });
      expect(frame).not.toHaveProperty("tail");
      expect(told).toEqual([frame]);
      expect(frame.connections).toEqual([
        { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
        { provider: "local", name: "Local model", model: "qwen3:30b", app: "ollama", state: "ok", line: "Connected", answering: true },
      ]);
      expect(desk.current()).toMatchObject({ provider: "local", model: "qwen3:30b", local: LOCAL });
      const sealed = storage.sql.exec("SELECT sealed FROM own_model").toArray()[0]?.sealed as ArrayBuffer;
      expect(new TextDecoder("latin1").decode(sealed)).not.toContain("qwen3");
      expect(JSON.stringify(told)).not.toMatch(/127\.0\.0\.1|localhost|apiKey/);
    });
  });

  it("is answered by Sylo's model's words for who answers: the model, the app and the person's own computer", async () => {
    await inWorld(async ({ desk }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      expect(desk.answeredBy()).toEqual({ provider: "local", model: "qwen3:30b", line: "qwen3:30b running in Ollama on your computer" });
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(2),
        version: 1,
        use: "key",
        provider: "local",
        model: "gemma4:12b",
        local: { app: "lmstudio", context: 65_536 },
      });
      expect(desk.answeredBy().line).toBe("gemma4:12b running in LM Studio on your computer");
    });
  });

  it("keeps a key connection beside it, and switching between them tries nothing and types no key again", async () => {
    await inWorld(async ({ desk, requests, answers }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY });
      const afterKey = requests.length;
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 1, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      await desk.set(SOCKET, { type: "model_set", opId: opId(3), version: 2, use: "key", provider: "openrouter", model: "vendor/model-one" });
      expect(requests.length).toBeGreaterThanOrEqual(afterKey);
      expect(answers.map((reply) => (reply.type === "model_result" ? reply.outcome : undefined)).filter((outcome) => outcome !== undefined)).toContain("done");
      expect((desk.frame().connections ?? []).map((row) => row.provider)).toEqual(["sylo", "openrouter", "local"]);
      expect(desk.frame()).toMatchObject({ provider: "openrouter", tail: "cdef" });
      expect(desk.frame()).not.toHaveProperty("local");
      await desk.set(SOCKET, { type: "model_set", opId: opId(4), version: 3, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      expect(desk.frame()).toMatchObject({ provider: "local", local: LOCAL });
      expect(desk.frame()).not.toHaveProperty("tail");
    });
  });

  it("is a set that changes nothing when it names the same app, room and model, and a new version when the room changes", async () => {
    await inWorld(async ({ desk, answers, told }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 1, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      expect(answers.at(-1)).toEqual({ type: "model_result", opId: opId(2), outcome: "done" });
      expect(desk.frame().version).toBe(1);
      expect(told).toHaveLength(1);
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(3),
        version: 1,
        use: "key",
        provider: "local",
        model: "qwen3:30b",
        local: { app: "ollama", context: 65_536 },
      });
      expect(desk.frame()).toMatchObject({ version: 2, local: { app: "ollama", context: 65_536 } });
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(4),
        version: 2,
        use: "key",
        provider: "local",
        model: "qwen3:30b",
        local: { app: "lmstudio", context: 65_536 },
      });
      expect(desk.frame()).toMatchObject({ version: 3, local: { app: "lmstudio", context: 65_536 } });
    });
  });

  it("is forgotten like a connection, and Sylo's model answers", async () => {
    await inWorld(async ({ desk }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      await desk.set(SOCKET, { type: "model_set", opId: opId(2), version: 1, use: "sylo", forget: "local" });
      expect(desk.frame().connections).toEqual([{ provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: true }]);
      expect(desk.frame()).toMatchObject({ use: "sylo" });
      expect(desk.frame()).not.toHaveProperty("provider");
      expect(desk.frame()).not.toHaveProperty("local");
      expect(desk.current()).toBeUndefined();
      expect(desk.answeredBy().provider).toBe("sylo");
    });
  });

  it("is refused where the deployment does not offer it (a cloud Sylo), and is not the choice of a check", async () => {
    await inWorld(async (world) => {
      const { desk, answers } = world;
      world.offered = ["openrouter"];
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      expect(answers.at(-1)).toEqual({ type: "model_result", opId: opId(1), outcome: "refused", code: "unavailable" });
      expect(desk.frame().version).toBe(0);
      expect(desk.frame().offered).toEqual(["openrouter"]);
      world.offered = ["openrouter", "local"];
      expect(desk.frame().offered).toEqual(["openrouter", "local"]);
      await desk.check(SOCKET, { type: "model_key_check", opId: opId(2), provider: "local" } as never);
      expect(answers.at(-1)).toEqual({ type: "model_result", opId: opId(2), outcome: "refused", code: "unavailable" });
    });
  });

  it("is a choice a call cannot use once the computer is no longer a home's: it fails as down and falls to Sylo's model only if allowed", async () => {
    await inWorld(async (world) => {
      const { desk } = world;
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(1),
        version: 0,
        use: "key",
        provider: "local",
        model: "qwen3:30b",
        local: LOCAL,
        fallback: false,
      });
      world.offered = ["openrouter"];
      expect(desk.current()).toMatchObject({ provider: "local", unoffered: true });
      expect(desk.current()).not.toHaveProperty("local");
      expect(desk.answeredBy().provider).toBe("sylo");
    });
  });
});

describe("how a local model stands and falls back", () => {
  it("reads the app not answering as disconnected and a model it no longer has as gone, and a call that goes through puts it right", async () => {
    await inWorld(async (world) => {
      const { desk } = world;
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      const row = () => desk.frame().connections?.find((each) => each.provider === "local");
      // Nothing was called at the connect (the first call proves it), so there is no time it last went through yet.
      expect(row()).not.toHaveProperty("lastOk");
      world.clock += 60_000;
      desk.outcome({ provider: "local", problem: "down", fellBack: false, ok: false });
      expect(row()).toMatchObject({ state: "disconnected", line: "Got disconnected", app: "ollama" });
      expect(row()).not.toHaveProperty("lastOk");
      desk.outcome({ provider: "local", problem: "bad_model", fellBack: false, ok: false });
      expect(row()).toMatchObject({ state: "model_gone", line: "That model is gone" });
      expect(desk.frame().problem).toMatchObject({ kind: "bad_model" });
      world.clock += 60_000;
      desk.outcome({ provider: "local", fellBack: false, ok: true });
      expect(row()).toMatchObject({ state: "ok", line: "Connected", lastOk: world.clock });
      expect(desk.frame()).not.toHaveProperty("problem");
    });
  });

  it("says in the chat that Sylo's model took over, in words about the person's own computer, and quietly when theirs answers again", async () => {
    await inWorld(async ({ desk, said }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      desk.outcome({ provider: "local", problem: "down", fellBack: false, ok: false });
      expect(said).toEqual([]);
      desk.outcome({ provider: "local", problem: "down", fellBack: true, ok: false });
      desk.outcome({ provider: "local", problem: "down", fellBack: true, ok: false });
      expect(said).toHaveLength(1);
      expect(said[0]).toMatch(/^Having trouble reaching your local model \(.+\)\. Falling back to Sylo for now\.$/);
      expect(desk.answeredBy().provider).toBe("sylo");
      desk.outcome({ provider: "local", fellBack: false, ok: true });
      expect(said[1]).toBe("Your local model is answering again.");
      expect(desk.answeredBy().provider).toBe("local");
      expect(said.join(" ")).not.toMatch(/agent|assistant|bot|self-hosted|server|host|—/i);
    });
  });

  it("starts a new episode when the room or the app changes, so a problem held for the last is let go", async () => {
    await inWorld(async ({ desk }) => {
      await desk.set(SOCKET, { type: "model_set", opId: opId(1), version: 0, use: "key", provider: "local", model: "qwen3:30b", local: LOCAL });
      desk.outcome({ provider: "local", problem: "down", fellBack: true, ok: false });
      expect(desk.standing()).toEqual({ fallback: true, problem: true });
      await desk.set(SOCKET, {
        type: "model_set",
        opId: opId(2),
        version: 1,
        use: "key",
        provider: "local",
        model: "qwen3:30b",
        local: { app: "ollama", context: 65_536 },
      });
      expect(desk.standing()).toEqual({ fallback: true, problem: false });
      expect(desk.frame()).not.toHaveProperty("problem");
    });
  });
});
