// Whether the person's ChatGPT plan can be reached, on the Model desk (client protocol, rules 940 to 945), in workerd with a real crypto core and a stand-in
// for ChatGPT's two hosts that answers in the shapes they have: the Codex backend's `/models` list and its one-line `{"detail": ...}` refusals, and the page
// Cloudflare puts in front of chatgpt.com. No ChatGPT account is real. What this holds: a connection reads Connected because a models list and one tiny call
// went through and not because a token exists; the model a call runs is one the plan serves, found from its list and not kept in our code; a plan that stopped
// serving a model is told once and moved; a 403 that says nothing of the plan never tells the person their plan lacks something; and a failure is looked at
// once, not once a message.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { ModelSettingsFrame } from "@sylo/protocol/client/model";
import { describe, expect, it } from "vitest";
import type { FetchFn } from "./model/request.ts";
import { fallbackLine, OwnModelDesk, swapLine } from "./own-model.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const NOW = 1_790_000_000_000;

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
const ID_TOKEN = jwt({ email: "jack@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "acct-reach-1" } });

const MODELS_URL = "https://chatgpt.com/backend-api/codex/models?client_version=0.159.0";
const RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";

/** A model entry as the Codex backend's list has it (the fields a client reads; the rest of its entry is not read). */
function entry(slug: string, display: string, priority: number, visibility = "list"): object {
  return { slug, display_name: display, visibility, supported_in_api: true, priority, shell_type: "shell_command", supported_reasoning_levels: [] };
}

const PLUS_LIST = { models: [entry("gpt-6-astra", "GPT-6 Astra", 0), entry("gpt-6.1-sol", "GPT-6.1 Sol", 1), entry("gpt-6-luna", "GPT-6 Luna", 3)] };
const LUNA_ONLY = { models: [entry("gpt-6-luna", "GPT-6 Luna", 3)] };
const CLOUDFLARE_PAGE = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Enable JavaScript and cookies to continue</body></html>";

interface Sent {
  readonly method: string;
  readonly url: string;
  readonly account: string | null;
  readonly body: Record<string, unknown> | undefined;
}

interface World {
  readonly desk: OwnModelDesk;
  readonly told: ServerFrame[];
  readonly answers: ServerFrame[];
  readonly logs: string[];
  readonly said: string[];
  readonly sent: Sent[];
  now: number;
  /** What ChatGPT's hosts answer: replaced by a test to change the plan. */
  models: () => Response;
  responses: () => Response;
  /** While set, ChatGPT's list or reply waits on it: a test holds a call in flight. */
  holdModels?: Promise<void>;
  holdResponses?: Promise<void>;
  /** How many times the sign-in's token was exchanged or refreshed. */
  exchanges: number;
}

/** ChatGPT's two hosts, as far as a call reaches them: the sign-in's, which approves at once, and the plan's list and replies, which a test sets. */
function standIn(world: World): FetchFn {
  const approving: Record<string, () => Response> = {
    "/deviceauth/usercode": () => Response.json({ device_auth_id: "dev-auth-1", user_code: "B4KQ-7PXM2", interval: "1" }),
    "/deviceauth/token": () => Response.json({ authorization_code: "auth-code", code_verifier: "verifier" }),
    "/oauth/token": () => {
      world.exchanges += 1;
      return Response.json({ access_token: ACCESS, refresh_token: `refresh-token-${world.exchanges}`, id_token: ID_TOKEN, expires_in: 3600 });
    },
    "/revoke": () => new Response("{}"),
  };
  return async (url, init) => {
    const known = Object.keys(approving).find((path) => url.endsWith(path));
    if (known !== undefined) {
      return (approving[known] as () => Response)();
    }
    world.sent.push({
      method: init.method ?? "GET",
      url,
      account: new Headers(init.headers).get("chatgpt-account-id"),
      body: typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined,
    });
    if (url === MODELS_URL) {
      await world.holdModels;
      return world.models();
    }
    if (url === RESPONSES_URL) {
      await world.holdResponses;
      return world.responses();
    }
    return new Response("{}", { status: 404 });
  };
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
    const world = {
      told: [],
      answers: [],
      logs: [],
      said: [],
      sent: [],
      now: NOW,
      exchanges: 0,
      models: () => Response.json(PLUS_LIST),
      responses: () => new Response("event: response.created\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } }),
    } as unknown as World;
    const fetch = standIn(world);
    const desk = new OwnModelDesk({
      storage: state.storage,
      keys,
      log: (event, fields) => world.logs.push(`${event} ${JSON.stringify(fields)}`),
      offered: () => ["openai", "chatgpt"],
      linkRoute: () => "code",
      codeSignInOpen: () => true,
      fetch,
      now: () => world.now,
      broadcast: (sent) => world.told.push(sent),
      sendTo: (_socket, sent) => world.answers.push(sent),
      rekey: () => undefined,
      say: (text) => world.said.push(text),
    });
    (world as { desk: OwnModelDesk }).desk = desk;
    await use(world);
  });
}

const socket = {} as WebSocket;

/** Signs in by a device code, which the stand-in approves at once, and waits for the device to be told. */
async function signIn(world: World, opId = "op-1"): Promise<ServerFrame | undefined> {
  await world.desk.linkStart(socket, { type: "model_link_start", opId, provider: "chatgpt" });
  for (let waited = 0; waited < 100; waited += 1) {
    const last = world.answers.filter((frame) => (frame as { opId?: string }).opId === opId).at(-1) as { step?: string } | undefined;
    if (last?.step === "done" || last?.step === "failed") {
      return last as ServerFrame;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return undefined;
}

function chatgptRow(world: World) {
  return (world.desk.frame() as ModelSettingsFrame).connections?.find((row) => row.provider === "chatgpt");
}

async function settled(world: World, words: string): Promise<void> {
  for (let waited = 0; waited < 100 && !world.logs.some((line) => line.includes(words)); waited += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("connecting a ChatGPT plan", () => {
  it("reads Connected only after the plan's models were listed and one tiny call on the model it serves went through", async () => {
    await inWorld(async (world) => {
      expect(await signIn(world)).toMatchObject({ step: "done" });
      expect(world.sent.map((one) => `${one.method} ${one.url}`)).toEqual([`GET ${MODELS_URL}`, `POST ${RESPONSES_URL}`]);
      expect(world.sent.every((one) => one.account === "acct-reach-1")).toBe(true);
      expect(world.sent[1]?.body).toMatchObject({ model: "gpt-6.1-sol", stream: true, store: false });
      expect(chatgptRow(world)).toMatchObject({ state: "ok", line: "Connected", model: "gpt-6.1-sol", plan: "Plus" });
      expect(world.logs.find((line) => line.includes('"outcome":"probe"'))).toContain('"ok":true');
    });
  }, 15_000);

  it("keeps the model the plan serves when the plan does not serve the one Sylo would have guessed, and calls that one", async () => {
    await inWorld(async (world) => {
      world.models = () => Response.json(LUNA_ONLY);
      expect(await signIn(world)).toMatchObject({ step: "done" });
      expect(world.sent[1]?.body).toMatchObject({ model: "gpt-6-luna" });
      expect(chatgptRow(world)).toMatchObject({ state: "ok", model: "gpt-6-luna" });
      expect(world.desk.current()?.model).toBe("gpt-6-luna");
    });
  }, 15_000);

  it("does not read Connected when the call is turned away at ChatGPT's front door, and does not blame the plan for it", async () => {
    await inWorld(async (world) => {
      world.responses = () => new Response(CLOUDFLARE_PAGE, { status: 403, headers: { "content-type": "text/html" } });
      expect(await signIn(world)).toMatchObject({ step: "done" });
      const row = chatgptRow(world);
      expect(row?.state).toBe("disconnected");
      expect(row?.line).not.toBe("Connected");
      expect(row?.line).not.toMatch(/plan/i);
      const probe = world.logs.find((line) => line.includes('"outcome":"probe"'));
      expect(probe).toContain('"ok":false');
      expect(probe).toContain('"status":403');
      expect(probe).toContain('"kind":"down"');
    });
  }, 15_000);

  it("ends the sign-in as the plan's refusal only when ChatGPT says so in its own code, and keeps nothing", async () => {
    await inWorld(async (world) => {
      world.responses = () => new Response(JSON.stringify({ error: { code: "subscription_sharing_user_not_eligible" } }), { status: 403 });
      expect(await signIn(world)).toMatchObject({ step: "failed", reason: "not_eligible" });
      expect(world.desk.current()).toBeUndefined();
      expect(chatgptRow(world)).toBeUndefined();
    });
  }, 15_000);

  it("keeps the sign-in, with the plan's trouble on its row, when a 403 only words it that way: a guess does not cost a working sign-in", async () => {
    await inWorld(async (world) => {
      world.responses = () => new Response(JSON.stringify({ detail: "Your plan does not include Codex." }), { status: 403 });
      expect(await signIn(world)).toMatchObject({ step: "done" });
      expect(chatgptRow(world)).toMatchObject({ state: "not_eligible", line: "Plan doesn’t include this" });
      expect(world.desk.current()?.provider).toBe("chatgpt");
    });
  }, 15_000);

  it("ends the sign-in when ChatGPT will not take its token for a reply even refreshed, and does not say Connected", async () => {
    await inWorld(async (world) => {
      world.responses = () => new Response('{"detail":"Could not parse your authentication token."}', { status: 401 });
      expect(await signIn(world)).toMatchObject({ step: "failed", reason: "bad_sign_in" });
      expect(world.desk.current()).toBeUndefined();
      expect(world.exchanges).toBe(2);
    });
  }, 15_000);

  it("hears a cancel that comes while the sign-in is being checked: nothing is connected for a sign-in the person stopped", async () => {
    await inWorld(async (world) => {
      let release: () => void = () => undefined;
      world.holdResponses = new Promise<void>((resolve) => {
        release = resolve;
      });
      await world.desk.linkStart(socket, { type: "model_link_start", opId: "op-c", provider: "chatgpt" });
      for (let waited = 0; waited < 100 && !world.sent.some((one) => one.method === "GET"); waited += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(world.sent.some((one) => one.method === "GET")).toBe(true);
      world.desk.linkCancel(socket, { type: "model_link_cancel", opId: "op-c" });
      release();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const told = world.answers.filter((frame) => (frame as { opId?: string }).opId === "op-c") as { step: string; reason?: string }[];
      expect(told.map((one) => one.step)).toEqual(["code", "failed"]);
      expect(told.at(-1)).toMatchObject({ reason: "cancelled" });
      expect(world.desk.current()).toBeUndefined();
      expect(chatgptRow(world)).toBeUndefined();
    });
  }, 15_000);

  it("is not made to fail by a models list that cannot be read: the call decides", async () => {
    await inWorld(async (world) => {
      world.models = () => new Response(CLOUDFLARE_PAGE, { status: 403 });
      expect(await signIn(world)).toMatchObject({ step: "done" });
      expect(chatgptRow(world)).toMatchObject({ state: "ok", model: "gpt-6.1-sol" });
      expect(world.logs.find((line) => line.includes('"outcome":"plan_list"'))).toContain('"status":403');
    });
  }, 15_000);

  it("never puts a token or the account in a frame, a log line or what Sylo says", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      const everything = JSON.stringify([world.told, world.answers, world.logs, world.said]);
      for (const secret of ["refresh-token-1", ACCESS, "acct-reach-1", "jack@example.com"]) {
        expect(everything).not.toContain(secret);
      }
    });
  }, 15_000);
});

describe("the model a call runs on a ChatGPT plan", () => {
  it("is the connection's while the plan serves it, with no word said", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      const link = world.desk.current()?.link;
      expect(await link?.served("gpt-6.1-sol", false)).toBe("gpt-6.1-sol");
      expect(world.said).toEqual([]);
    });
  }, 15_000);

  it("is replaced by one the plan serves when it stopped serving the connection's, and the person is told once", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      world.models = () => Response.json(LUNA_ONLY);
      world.now += 11 * 60_000;
      const link = world.desk.current()?.link;
      expect(await link?.served("gpt-6.1-sol", false)).toBe("gpt-6-luna");
      expect(world.said).toEqual([swapLine("GPT-6.1 Sol", "GPT-6 Luna")]);
      expect(world.said[0]).toBe("Your ChatGPT plan can’t use GPT-6.1 Sol. Using GPT-6 Luna instead.");
      expect(world.desk.current()?.model).toBe("gpt-6-luna");
      expect(chatgptRow(world)).toMatchObject({ model: "gpt-6-luna" });
      // The next message starts there: nothing more is said, and no second look is needed.
      expect(await world.desk.current()?.link?.served("gpt-6-luna", false)).toBe("gpt-6-luna");
      expect(world.said).toHaveLength(1);
    });
  }, 15_000);

  it("is the plan's best one when the connection holds the id the app calls the best on the plan, and moves nothing", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      const link = world.desk.current()?.link;
      expect(await link?.served("auto", false)).toBe("gpt-6.1-sol");
      expect(world.said).toEqual([]);
    });
  }, 15_000);

  it("does not rotate the person's tokens because the list answers 401: it is unavailable, and the call decides", async () => {
    await inWorld(async (world) => {
      world.models = () => new Response('{"detail":"nope"}', { status: 401 });
      expect(await signIn(world)).toMatchObject({ step: "done" });
      expect(world.exchanges).toBe(1);
      expect(chatgptRow(world)).toMatchObject({ state: "ok", model: "gpt-6.1-sol" });
    });
  }, 15_000);

  it("is the plan's model for a background call without moving the connection or saying a word", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      world.models = () => Response.json(LUNA_ONLY);
      world.now += 11 * 60_000;
      expect(await world.desk.current()?.link?.served("gpt-6.1-sol", true)).toBe("gpt-6-luna");
      expect(world.said).toEqual([]);
      expect(world.desk.current()?.model).toBe("gpt-6.1-sol");
    });
  }, 15_000);

  it("drops the answer of a list asked before the sign-in was removed", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      world.now += 11 * 60_000;
      let release: () => void = () => undefined;
      world.holdModels = new Promise<void>((resolve) => {
        release = resolve;
      });
      world.models = () => Response.json(LUNA_ONLY);
      const link = world.desk.current()?.link;
      const asked = link?.served("gpt-6.1-sol", false);
      await new Promise((resolve) => setTimeout(resolve, 100));
      world.desk.forget();
      release();
      // Nothing is moved on an answer for a sign-in that is gone, and nothing is said.
      expect(await asked).toBe("gpt-6.1-sol");
      expect(world.said).toEqual([]);
    });
  }, 15_000);

  it("stands as it is when the plan's list cannot be had, and asks again only after a minute", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      world.models = () => new Response(CLOUDFLARE_PAGE, { status: 403 });
      world.now += 11 * 60_000;
      const link = world.desk.current()?.link;
      const before = world.sent.length;
      expect(await link?.served("gpt-5.5", false)).toBe("gpt-5.5");
      expect(await link?.served("gpt-5.5", false)).toBe("gpt-5.5");
      expect(world.sent.length - before).toBe(1);
      expect(world.said).toEqual([]);
    });
  }, 15_000);
});

describe("when a call on the plan fails", () => {
  it("looks at the plan once, says the door that turned it away in the log, and never says it twice in the chat", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      world.responses = () => new Response(CLOUDFLARE_PAGE, { status: 403 });
      const own = world.desk.current();
      const before = world.sent.length;
      own?.onOutcome?.({ provider: "chatgpt", problem: "down", fellBack: true, ok: false, status: 403 });
      own?.onOutcome?.({ provider: "chatgpt", problem: "down", fellBack: true, ok: false, status: 403 });
      own?.onOutcome?.({ provider: "chatgpt", problem: "down", fellBack: true, ok: false, status: 403 });
      await settled(world, '"when":"after_failure"');
      // One look: a list and a call, however many messages failed.
      expect(world.sent.length - before).toBe(2);
      expect(world.said).toEqual([fallbackLine("chatgpt", "down", "gpt-6.1-sol")]);
      expect(world.logs.filter((line) => line.includes('"outcome":"problem"'))).toHaveLength(1);
      expect(world.logs.find((line) => line.includes('"outcome":"problem"'))).toContain('"status":403');
      const probe = world.logs.find((line) => line.includes('"when":"after_failure"'));
      expect(probe).toContain('"status":403');
      expect(chatgptRow(world)).toMatchObject({ state: "disconnected" });
    });
  }, 15_000);

  it("does not look again until five minutes have passed", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      const own = world.desk.current();
      own?.onOutcome?.({ provider: "chatgpt", problem: "down", fellBack: true, ok: false });
      await settled(world, '"when":"after_failure"');
      const after = world.sent.length;
      // A new episode inside the gap: no second look.
      own?.onOutcome?.({ provider: "chatgpt", ok: true, fellBack: false });
      own?.onOutcome?.({ provider: "chatgpt", problem: "down", fellBack: true, ok: false });
      expect(world.sent.length).toBe(after);
      world.now += 5 * 60_000 + 1;
      own?.onOutcome?.({ provider: "chatgpt", ok: true, fellBack: false });
      own?.onOutcome?.({ provider: "chatgpt", problem: "down", fellBack: true, ok: false });
      await settled(world, "NEVER");
      expect(world.sent.length).toBeGreaterThan(after);
    });
  }, 15_000);

  it("says which model the plan can't use, and falls back to Sylo's with that said once", async () => {
    await inWorld(async (world) => {
      await signIn(world);
      world.responses = () =>
        new Response(JSON.stringify({ detail: "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account." }), { status: 400 });
      const own = world.desk.current();
      own?.onOutcome?.({ provider: "chatgpt", problem: "bad_model", fellBack: true, ok: false, status: 400 });
      own?.onOutcome?.({ provider: "chatgpt", problem: "bad_model", fellBack: true, ok: false, status: 400 });
      expect(world.said).toEqual(["Having trouble reaching ChatGPT (plan can’t use gpt-6.1-sol). Falling back to Sylo for now."]);
    });
  }, 15_000);

  it("keeps every other provider's line as it was", () => {
    expect(fallbackLine("openai", "bad_model", "gpt-5")).toBe("Having trouble reaching OpenAI (model not available). Falling back to Sylo for now.");
    expect(fallbackLine("chatgpt", "not_eligible")).toBe("Having trouble reaching ChatGPT (plan doesn’t include this). Falling back to Sylo for now.");
  });
});

describe("which model answers", () => {
  it("is said as a fact: the plan's model and plan while it answers, Sylo's default when Sylo's does", async () => {
    await inWorld(async (world) => {
      expect(world.desk.answeredBy()).toEqual({ provider: "sylo", model: "default", line: "Sylo’s default model" });
      await signIn(world);
      expect(world.desk.answeredBy()).toEqual({ provider: "chatgpt", model: "gpt-6.1-sol", line: "ChatGPT’s GPT-6.1 Sol via your Plus plan" });
      // Theirs failed and Sylo's answers in its place: the fact follows.
      world.desk.current()?.onOutcome?.({ provider: "chatgpt", problem: "down", fellBack: true, ok: false });
      expect(world.desk.answeredBy().line).toBe("Sylo’s default model");
    });
  }, 15_000);
});
