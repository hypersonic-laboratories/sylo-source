// The person's ChatGPT plan on the Model desk (client protocol, rules 940 to 944), in workerd with a real crypto core and a mock of OpenAI: a sign-in
// handed over becomes the connection that answers, with its account and plan on the row and no tail; the route is told only where ChatGPT is offered; a
// sign-in the deployment does not take is refused with a reason; a call that finds the person signed out reads as such; a plan limit carries its reset
// time when ChatGPT said one; and removing the connection removes the sign-in. No token is real and none is in a frame or a log.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { ModelSettingsFrame } from "@sylo/protocol/client/model";
import { describe, expect, it } from "vitest";
import type { FetchFn } from "./model/request.ts";
import { CHATGPT_MODEL, OwnModelDesk } from "./own-model.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const NOW = 1_790_000_000_000;
const PLAN_SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

function base64url(value: object): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jwt(claims: object): string {
  return `${base64url({ alg: "none" })}.${base64url(claims)}.bWFkZS11cA`;
}

const ACCESS = jwt({ exp: NOW / 1000 + 3600 });
const ID_TOKEN = jwt({ email: "jack@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } });

interface World {
  readonly desk: OwnModelDesk;
  readonly told: ServerFrame[];
  readonly answers: ServerFrame[];
  readonly logs: string[];
  readonly calls: string[];
  route: "local" | "code" | undefined;
}

async function inWorld(use: (world: World) => Promise<void>, answer: (url: string) => Response = () => Response.json({ models: [] })): Promise<void> {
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
    const logs: string[] = [];
    const calls: string[] = [];
    const fetch: FetchFn = async (url) => {
      calls.push(url);
      return answer(url);
    };
    const world = { told, answers, logs, calls, route: "local" } as Omit<World, "desk"> as World;
    const desk = new OwnModelDesk({
      storage: state.storage,
      keys,
      log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields)}`),
      offered: () => (world.route === undefined ? ["openai"] : ["openai", "chatgpt"]),
      linkRoute: () => world.route,
      fetch,
      now: () => NOW,
      broadcast: (sent) => told.push(sent),
      sendTo: (_socket, sent) => answers.push(sent),
      rekey: () => undefined,
      say: () => undefined,
    });
    (world as { desk: OwnModelDesk }).desk = desk;
    await use(world);
  });
}

const socket = {} as WebSocket;
const give = {
  type: "model_link_give",
  opId: "op-1",
  provider: "chatgpt",
  clientId: "oaiapp_1",
  accessToken: ACCESS,
  refreshToken: "refresh-token-one",
  idToken: ID_TOKEN,
  scope: PLAN_SCOPE,
} as const;

describe("ChatGPT on the Model desk", () => {
  it("tells the route only where ChatGPT is offered", async () => {
    await inWorld(async (world) => {
      expect(world.desk.frame().linkRoute).toBe("local");
      world.route = undefined;
      const frame = world.desk.frame();
      expect(frame.linkRoute).toBeUndefined();
      expect(frame.offered).toEqual(["openai"]);
    });
  });

  it("keeps a sign-in handed over as the connection that answers, with the account and plan on its row and no tail, and never a token in a frame or log", async () => {
    await inWorld(async (world) => {
      await world.desk.linkGive(socket, give);
      expect(world.answers).toEqual([{ type: "model_link", opId: "op-1", provider: "chatgpt", step: "done" }]);
      const settings = world.told.at(-1) as ModelSettingsFrame;
      expect(settings).toMatchObject({ use: "key", provider: "chatgpt", model: CHATGPT_MODEL, linkRoute: "local" });
      expect(settings.tail).toBeUndefined();
      expect(settings.connections?.find((row) => row.provider === "chatgpt")).toEqual({
        provider: "chatgpt",
        name: "ChatGPT",
        model: CHATGPT_MODEL,
        state: "ok",
        line: "Connected",
        lastOk: NOW,
        answering: true,
        account: "j•••@example.com",
        plan: "Pro",
      });
      const everything = JSON.stringify([world.told, world.answers, world.logs]);
      expect(everything).not.toContain("refresh-token-one");
      expect(everything).not.toContain(ACCESS);
      expect(everything).not.toContain("jack@example.com");
      const own = world.desk.current();
      expect(own?.provider).toBe("chatgpt");
      expect(own?.link?.url).toBe("https://api.openai.com/v1/responses");
      expect(await own?.link?.token(false)).toBe(ACCESS);
    });
  }, 10_000);

  it("refuses a sign-in the deployment's route does not take, and one without plan use, with a reason the device can show", async () => {
    await inWorld(async (world) => {
      world.route = "code";
      await world.desk.linkGive(socket, give);
      world.route = "local";
      await world.desk.linkGive(socket, { ...give, opId: "op-2", scope: "openid profile email" });
      await world.desk.linkStart(socket, { type: "model_link_start", opId: "op-3", provider: "chatgpt" });
      expect(world.answers).toEqual([
        { type: "model_link", opId: "op-1", provider: "chatgpt", step: "failed", reason: "unavailable" },
        { type: "model_link", opId: "op-2", provider: "chatgpt", step: "failed", reason: "no_plan_use" },
        { type: "model_link", opId: "op-3", provider: "chatgpt", step: "failed", reason: "unavailable" },
      ]);
      expect(world.desk.current()).toBeUndefined();
    });
  });

  it("refuses a sign-in by device code with unavailable while the route is closed, and starts none", async () => {
    await inWorld(async (world) => {
      world.route = "code";
      await world.desk.linkStart(socket, { type: "model_link_start", opId: "op-9", provider: "chatgpt" });
      expect(world.answers).toEqual([{ type: "model_link", opId: "op-9", provider: "chatgpt", step: "failed", reason: "unavailable" }]);
      expect(world.calls).toEqual([]);
    });
  });

  it("answers a switch to ChatGPT with no sign-in as not_linked, and reads the row as signed out once ChatGPT ended it", async () => {
    await inWorld(
      async (world) => {
        await world.desk.set(socket, { type: "model_set", opId: "op-0", version: 0, use: "key", provider: "chatgpt", model: CHATGPT_MODEL });
        expect(world.answers.at(-1)).toEqual({ type: "model_result", opId: "op-0", outcome: "refused", code: "not_linked" });
        await world.desk.linkGive(socket, give);
        const own = world.desk.current();
        // An hour and more later the token is refreshed, and ChatGPT says the refresh token was reused: Sylo is signed out.
        await expect(own?.link?.token(true)).rejects.toMatchObject({ problem: "signed_out" });
        own?.onOutcome?.({ provider: "chatgpt", problem: "signed_out", fellBack: true, ok: false });
        const settings = world.told.at(-1) as ModelSettingsFrame;
        expect(settings.problem).toMatchObject({ kind: "signed_out", fellBack: true });
        expect(settings.connections?.find((row) => row.provider === "chatgpt")).toMatchObject({ state: "signed_out", line: "Signed out", answering: true });
      },
      (url) => (url.endsWith("/models") ? Response.json({ models: [] }) : new Response(JSON.stringify({ error: "refresh_token_reused" }), { status: 400 })),
    );
  }, 10_000);

  it("tells a plan limit's reset time when ChatGPT said one, and never guesses one", async () => {
    await inWorld(async (world) => {
      await world.desk.linkGive(socket, give);
      const own = world.desk.current();
      own?.link?.noteLimit(NOW + 3_600_000);
      own?.onOutcome?.({ provider: "chatgpt", problem: "plan_limit", fellBack: false, ok: false });
      const limited = world.told.at(-1) as ModelSettingsFrame;
      expect(limited.problem).toMatchObject({ kind: "plan_limit", resetAt: NOW + 3_600_000 });
      expect(limited.connections?.find((row) => row.provider === "chatgpt")).toMatchObject({ state: "plan_limit", resetAt: NOW + 3_600_000 });
      own?.link?.noteLimit(undefined);
      const unsaid = world.desk.frame();
      expect(unsaid.problem?.resetAt).toBeUndefined();
    });
  }, 10_000);

  it("removes the sign-in with the connection", async () => {
    await inWorld(async (world) => {
      await world.desk.linkGive(socket, give);
      const version = world.desk.frame().version;
      await world.desk.set(socket, { type: "model_set", opId: "op-9", version, use: "sylo", forget: "chatgpt" });
      expect(world.answers.at(-1)).toEqual({ type: "model_result", opId: "op-9", outcome: "done" });
      const after = world.desk.frame();
      expect(after.connections?.map((row) => row.provider)).toEqual(["sylo"]);
      await world.desk.set(socket, { type: "model_set", opId: "op-10", version: after.version, use: "key", provider: "chatgpt", model: CHATGPT_MODEL });
      expect(world.answers.at(-1)).toMatchObject({ outcome: "refused", code: "not_linked" });
    });
  }, 10_000);
});
