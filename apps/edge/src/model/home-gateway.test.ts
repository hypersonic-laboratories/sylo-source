// The metered layer at home (the home spec, rules 25 to 29): a chat call made as in the cloud reaches the gateway by role with the row's
// members alone, booked under the guard's category, and a refusal reads to the chat layer as a provider's busy or down; a person's own model,
// at its provider's fixed address, goes out as it is and never through the gateway.
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatBody, HOME_GATEWAY_ORIGIN, HOME_MODEL_ENV, type HomeGateway, HomeGatewayRefused, homeChatSend } from "./home-gateway.ts";
import { chatUrl } from "./providers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

type Call = Parameters<HomeGateway["call"]>[0];

function gateway(answer: (call: Call) => Promise<Response>): { readonly gateway: HomeGateway; readonly calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    gateway: {
      call: (call) => {
        calls.push(call);
        return answer(call);
      },
    },
  };
}

const CHAT = `${HOME_MODEL_ENV.MODEL_BASE_URL}/chat/completions`;

function body(model: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model,
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    stream_options: { include_usage: true },
    provider: { zdr: true, data_collection: "deny" },
    reasoning: { effort: "none" },
    max_tokens: 100,
    ...extra,
  });
}

describe("a home's chat call", () => {
  it("goes to the gateway by the role its model id stands for, with the row's members and nothing the gateway sets itself", async () => {
    const { gateway: through, calls } = gateway(async () => new Response("data: [DONE]\n\n", { status: 200 }));
    const guard = { allows: () => true, record: () => undefined, category: "tasks" as const };
    const send = homeChatSend(through, guard, "press-judge");
    expect(HOME_GATEWAY_ORIGIN.endsWith(".invalid")).toBe(true);
    expect((await send(CHAT, { method: "POST", body: body(HOME_MODEL_ENV.BACKGROUND_MODEL_ID, { reasoning: { effort: "low" } }) })).status).toBe(200);
    expect((await send(CHAT, { method: "POST", body: body(HOME_MODEL_ENV.MODEL_ID, { tools: [{ type: "function" }], tool_choice: "auto" }) })).status).toBe(
      200,
    );
    expect((await send(CHAT, { method: "POST", body: body(HOME_MODEL_ENV.SKILL_ROUTER_MODEL_ID, { tools: [{ type: "function" }] }) })).status).toBe(200);
    expect(calls.map((call) => [call.role, call.category, call.feature])).toEqual([
      ["background", "tasks", "press-judge"],
      ["turn", "tasks", "press-judge"],
      ["router", "tasks", "press-judge"],
    ]);
    const sent = calls.map((call) => JSON.parse(new TextDecoder().decode(call.body)) as Record<string, unknown>);
    expect(sent[0]).toEqual({ messages: [{ role: "user", content: "hi" }], max_tokens: 100, reasoning: { effort: "low" } });
    // A reasoning effort the row doesn't list is left out, and the router's row takes no tools.
    expect(sent[1]).toEqual({ messages: [{ role: "user", content: "hi" }], max_tokens: 100, tools: [{ type: "function" }], tool_choice: "auto" });
    expect(sent[2]).toEqual({ messages: [{ role: "user", content: "hi" }], max_tokens: 100 });
    for (const each of sent) {
      expect(Object.keys(each).filter((name) => ["model", "provider", "stream", "stream_options", "user"].includes(name))).toEqual([]);
    }
  });

  it("sends a call asked to think longer than the row's most at high, and leaves out an effort the row doesn't know", () => {
    const shaped = (effort: string) => chatBody({ messages: [], reasoning: { effort } }, "turn");
    expect(shaped("max")).toEqual({ messages: [], reasoning: { effort: "high" } });
    expect(shaped("xhigh")).toEqual({ messages: [], reasoning: { effort: "high" } });
    expect(shaped("high")).toEqual({ messages: [], reasoning: { effort: "high" } });
    expect(shaped("none")).toEqual({ messages: [] });
  });

  it("answers a refusal as the provider's busy for the account's limits and its down for the rest, and a model id no home names as refused", async () => {
    const codes = ["limit_reached", "no_sparks", "gateway_busy", "authority_refused", "provider_failed"];
    let at = 0;
    const { gateway: through } = gateway(() => Promise.reject(new HomeGatewayRefused(codes[at++] ?? "provider_failed")));
    const send = homeChatSend(through, undefined);
    const statuses: number[] = [];
    for (const _ of codes) {
      statuses.push((await send(CHAT, { method: "POST", body: body(HOME_MODEL_ENV.MODEL_ID) })).status);
    }
    expect(statuses).toEqual([429, 429, 429, 503, 503]);
    expect((await send(CHAT, { method: "POST", body: body("openai/gpt-x") })).status).toBe(400);
  });

  it("sends a person's own model to its provider's fixed address as it is, never to the gateway", async () => {
    const { gateway: through, calls } = gateway(async () => new Response(null, { status: 500 }));
    const direct = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("data: [DONE]\n\n", { status: 200 }));
    const send = homeChatSend(through, undefined);
    const own = chatUrl("openai");
    const wire = JSON.stringify({ model: "gpt-x", messages: [] });
    expect((await send(own, { method: "POST", body: wire })).status).toBe(200);
    expect(calls).toEqual([]);
    expect(direct).toHaveBeenCalledTimes(1);
    expect(direct.mock.calls[0]?.[0]).toBe(own);
    expect(direct.mock.calls[0]?.[1]).toMatchObject({ body: wire });
  });
});
