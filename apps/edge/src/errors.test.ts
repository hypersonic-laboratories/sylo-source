// Error reporting in the Worker: what an event carries, where it may go, and the Worker's own entry point. The events are read at the transport,
// as GlitchTip would receive them. Your Sylo's are in errors-sylo.test.ts.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { REPORTED_FROM, REPORTED_FROM_TEXT } from "@sylo/diagnostics/error-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acceptsGlitchTipHost, ERROR_CHECK_PATH, ErrorReports, type ErrorsEnv, PRODUCTION_GLITCHTIP_HOST, plantedError, type SendFn } from "./errors.ts";
import worker, { type EdgeEnv } from "./main.ts";
import type { Sylo } from "./sylo.ts";

const DSN = `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`;
const CANARY = "canary-3f1d9b7e-error-check";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A send that records each envelope and answers as GlitchTip does. */
function recorder(): { readonly send: SendFn; readonly envelopes: string[]; readonly urls: string[] } {
  const envelopes: string[] = [];
  const urls: string[] = [];
  const send: SendFn = async (url, init) => {
    urls.push(url);
    envelopes.push(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body instanceof Uint8Array ? init.body : undefined));
    return new Response("{}", { status: 200 });
  };
  return { send, envelopes, urls };
}

/** The event item of an envelope: its third line, after the envelope's header and the item's. */
function eventOf(envelope: string | undefined): Record<string, unknown> {
  const line = envelope?.split("\n")[2];
  const value: unknown = line === undefined ? undefined : JSON.parse(line);
  if (typeof value !== "object" || value === null) {
    throw new Error("the envelope holds no event");
  }
  return { ...value };
}

/** A namespace that fails as an outage would, with the person's id and token in its error's message. */
function brokenNamespace(token: string): DurableObjectNamespace<Sylo> {
  const plain = env.SYLO;
  const broken: DurableObjectNamespace<Sylo> = {
    newUniqueId: (options) => plain.newUniqueId(options),
    idFromName: (name) => {
      throw new Error(`no object for ${name} (${token})`);
    },
    idFromString: (id) => plain.idFromString(id),
    get: (id, options) => plain.get(id, options),
    getByName: (name, options) => plain.getByName(name, options),
    jurisdiction: () => broken,
  };
  return broken;
}

function reports(overrides: Partial<ErrorsEnv>, send: SendFn): ErrorReports {
  return new ErrorReports({ SYLO_ENV: "staging", SYLO_RELEASE: "abc1234", ...overrides }, { waitUntil: () => undefined, send });
}

describe("the host lock", () => {
  const generated = "https://testkey@example-1a2b.up.railway.app/7";

  it("keeps production to exactly our GlitchTip's host", () => {
    expect(reports({ SYLO_ENV: "production", GLITCHTIP_DSN: DSN }, recorder().send).state).toBe("on");
    expect(reports({ SYLO_ENV: "production", GLITCHTIP_DSN: generated }, recorder().send).state).toBe("refused");
    expect(acceptsGlitchTipHost(undefined, "example-1a2b.up.railway.app")).toBe(false);
  });

  it("sends nothing from a standalone server, to our tracker or anywhere else, with our DSN set", async () => {
    const { send, envelopes } = recorder();
    for (const dsn of [DSN, generated]) {
      const standalone = reports({ SYLO_ENV: "standalone", GLITCHTIP_DSN: dsn }, send);
      expect(standalone.state).toBe("refused");
      expect(standalone.report(new Error("x"), "turn")).toBeUndefined();
      expect(await standalone.flush()).toBe(true);
    }
    expect(reports({ SYLO_ENV: "standalone" }, send).state).toBe("off");
    expect(acceptsGlitchTipHost("standalone", PRODUCTION_GLITCHTIP_HOST)).toBe(false);
    expect(envelopes).toEqual([]);
  });

  it("lets staging take the address Railway generates, and no deployment it doesn't know", () => {
    expect(reports({ SYLO_ENV: "staging", GLITCHTIP_DSN: generated }, recorder().send).state).toBe("on");
    expect(reports({ SYLO_ENV: "preview", GLITCHTIP_DSN: generated }, recorder().send).state).toBe("refused");
  });

  it.for([
    "up.railway.app",
    "a.example.up.railway.app",
    "example.up.railway.app.example.com",
    "glitchtip-up.railway.app",
    "-example.up.railway.app",
    "evil.example.com",
    "o0.ingest.sentry.io",
  ])("refuses %s, even on staging", (host) => {
    expect(acceptsGlitchTipHost("staging", host)).toBe(false);
    expect(reports({ SYLO_ENV: "staging", GLITCHTIP_DSN: `https://testkey@${host}/7` }, recorder().send).state).toBe("refused");
  });
});

describe("error reports", () => {
  it("send nothing, and make no client, where no DSN is bound", async () => {
    const { send, envelopes } = recorder();
    const off = reports({}, send);
    expect(off.state).toBe("off");
    expect(off.report(new Error("x"), "turn")).toBeUndefined();
    expect(await off.flush()).toBe(true);
    expect(envelopes).toEqual([]);
  });

  it.for([
    "https://testkey@o0.ingest.sentry.io/7",
    `http://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}.example.com/7`,
    `https://${PRODUCTION_GLITCHTIP_HOST}/7`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}:8443/7`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/api/7`,
    `https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7?tunnel=https://example.com`,
    "not a url",
  ])("refuse a DSN that isn't our GlitchTip's: %s", async (dsn) => {
    const { send, envelopes } = recorder();
    const refused = reports({ GLITCHTIP_DSN: dsn }, send);
    expect(refused.state).toBe("refused");
    expect(refused.report(new Error("x"), "turn")).toBeUndefined();
    expect(envelopes).toEqual([]);
  });

  it("send one content-free event to our GlitchTip, with its id, the release, the environment, the tags and the frames", async () => {
    const { send, envelopes, urls } = recorder();
    const on = reports({ GLITCHTIP_DSN: DSN }, send);
    expect(on.state).toBe("on");
    const error = Object.assign(plantedError(CANARY), { code: "store.write_failed" });
    const eventId = on.report(error, "command", "web read");
    expect(eventId).toMatch(/^[0-9a-f]{32}$/);
    expect(await on.flush()).toBe(true);
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0] ?? "").origin).toBe(`https://${PRODUCTION_GLITCHTIP_HOST}`);
    expect(new URL(urls[0] ?? "").pathname).toBe("/api/7/envelope/");
    expect(envelopes[0]).not.toContain(CANARY);
    const event = eventOf(envelopes[0]);
    expect(event).toMatchObject({
      event_id: eventId,
      release: "abc1234",
      environment: "staging",
      tags: { component: "edge", site: "command", action: "web.read", error_code: "store.write_failed" },
      exception: { values: [{ type: "Error" }, { type: "Error", mechanism: { type: "generic", handled: true } }] },
    });
    expect(Object.keys(event).sort()).toEqual(["contexts", "environment", "event_id", "exception", "level", "platform", "release", "sdk", "tags", "timestamp"]);
    expect(JSON.stringify(event)).toContain('"function":"plantedError"');
  });

  it("show a value that isn't an Error, which has no frames, with the frames of where it was reported, marked as theirs", async () => {
    const { send, envelopes } = recorder();
    const on = reports({ GLITCHTIP_DSN: DSN }, send);
    function reportingSite(): void {
      on.report({ text: CANARY }, "command");
    }
    reportingSite();
    expect(await on.flush()).toBe(true);
    expect(envelopes[0]).not.toContain(CANARY);
    const values = (eventOf(envelopes[0]).exception as { values: { type: string; stacktrace?: { frames: { function?: string }[] } }[] }).values;
    expect(values.map((value) => value.type)).toEqual([REPORTED_FROM, "NonError"]);
    expect(values[0]).toMatchObject({ value: REPORTED_FROM_TEXT });
    expect(values[0]?.stacktrace?.frames.map((frame) => frame.function)).toContain("reportingSite");
    expect(values[1]).toEqual({ type: "NonError", mechanism: { type: "generic", handled: true } });
  });

  it("report an error an entry point lets escape as unhandled, and throw it on", async () => {
    const { send, envelopes } = recorder();
    const on = reports({ GLITCHTIP_DSN: DSN }, send);
    expect(() =>
      on.run("sylo.close", () => {
        throw plantedError(CANARY);
      }),
    ).toThrow(CANARY);
    await expect(on.runAsync("sylo.alarm", () => Promise.reject(plantedError(CANARY)))).rejects.toThrow(CANARY);
    expect(on.run("sylo.fetch", () => 7)).toBe(7);
    await on.flush();
    expect(envelopes).toHaveLength(2);
    expect(envelopes.join("\n")).not.toContain(CANARY);
    expect(envelopes.map((envelope) => eventOf(envelope).tags)).toEqual([
      { component: "edge", site: "sylo.close" },
      { component: "edge", site: "sylo.alarm" },
    ]);
    expect(eventOf(envelopes[0])).toMatchObject({ exception: { values: [{}, { mechanism: { handled: false } }] } });
  });

  it("report the runtime's reset of the object as a warning under its own code, wherever the next storage call threw it", async () => {
    const { send, envelopes } = recorder();
    const on = reports({ GLITCHTIP_DSN: DSN }, send);
    // As workerd throws from storage once the object is reset (GlitchTip #17: the greeting's marker read in the alarm's drive).
    const reset = Object.assign(new Error("Durable Object reset because its code was updated."), { durableObjectReset: true });
    await expect(on.runAsync("sylo.alarm", () => Promise.reject(reset))).rejects.toBe(reset);
    on.report(new Error("a store failed", { cause: reset }), "turn");
    on.report(plantedError(CANARY), "turn");
    await on.flush();
    const events = envelopes.map((envelope) => eventOf(envelope));
    expect(events.map((event) => [event.level, (event.tags as Record<string, unknown>).error_code])).toEqual([
      ["warning", "object_reset"],
      ["warning", "object_reset"],
      ["error", undefined],
    ]);
    expect(events[0]).toMatchObject({ tags: { site: "sylo.alarm" }, exception: { values: [{ mechanism: { handled: false } }] } });
  });

  it("wait until an escaping error's event is sent before throwing it on, since the invocation may end with the throw", async () => {
    const delivered: string[] = [];
    const slowSend: SendFn = async (_url, init) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      delivered.push(typeof init.body === "string" ? init.body : "");
      return new Response("{}", { status: 200 });
    };
    const on = reports({ GLITCHTIP_DSN: DSN }, slowSend);
    await expect(on.runAsync("sylo.start", () => Promise.reject(plantedError(CANARY)))).rejects.toThrow(CANARY);
    expect(delivered).toHaveLength(1);
  });
});

describe("the live check's route", () => {
  const token = "check-test-token-000000000000000000";
  const tokens = JSON.stringify({ [token]: "dev-check" });

  function check(deployment: Partial<EdgeEnv>, init: RequestInit = {}): Promise<Response> {
    const request = new Request(`https://edge.example.com${ERROR_CHECK_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ canary: CANARY }),
      ...init,
    });
    return worker.fetch(request, { ...env, DEV_TOKENS: tokens, ...deployment }, createExecutionContext());
  }

  it("is refused where the dev routes don't exist, and without a token", async () => {
    expect((await check({ SYLO_ENV: "production" })).status).toBe(404);
    expect((await check({}, { headers: {} })).status).toBe(401);
    expect((await check({}, { headers: { authorization: "Bearer not-a-dev-token" } })).status).toBe(401);
    expect((await check({}, { method: "GET", body: null })).status).toBe(405);
    expect((await check({}, { body: JSON.stringify({ canary: "has spaces in it" }) })).status).toBe(400);
  });

  it("says reporting is off, and sends nothing, where no DSN is bound", async () => {
    const response = await check({});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reporting: "off", eventId: null, sent: false });
  });
});

describe("the Worker's entry point", () => {
  it("reports an error it throws without the request, the token or the error's text, and throws it on", async () => {
    const sent: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      expect(new URL(url).hostname).toBe(PRODUCTION_GLITCHTIP_HOST);
      sent.push(typeof init?.body === "string" ? init.body : "");
      return new Response("{}", { status: 200 });
    });
    const token = `${CANARY}-token-0000000000`;
    const deployment: EdgeEnv = {
      ...env,
      SYLO_ENV: "local",
      DEV_TOKENS: JSON.stringify({ [token]: `${CANARY}-user` }),
      GLITCHTIP_DSN: DSN,
      SYLO: brokenNamespace(token),
    };
    const request = new Request(`https://edge.example.com/connect?q=${CANARY}`, {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `sylo, sylo.bearer.${token}`, cookie: `c=${CANARY}` },
    });
    const ctx = createExecutionContext();
    await expect(worker.fetch(request, deployment, ctx)).rejects.toThrow(CANARY);
    await waitOnExecutionContext(ctx);
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain(CANARY);
    expect(eventOf(sent[0])).toMatchObject({ tags: { component: "edge", site: "worker.fetch" }, environment: "local" });
  });
});
