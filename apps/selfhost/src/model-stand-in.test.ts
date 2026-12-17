import { describe, expect, it } from "vitest";
import { answer, HOST, isTurn, judged, REPLY } from "./model-stand-in.ts";

// A made-up bearer, of the shape the trial gives the server.
const BEARER = "sk-or-v1-stand-in-trial";
const PRIVATE = { zdr: true, data_collection: "deny" };

describe("the stand-in model's judgement of a call", () => {
  it("counts the key only as the whole bearer, and the routing only as the two fields that keep nothing", () => {
    const body = { model: "vendor/model", stream: true, provider: PRIVATE };
    expect(judged("POST", "/api/v1/chat/completions", `Bearer ${BEARER}`, body, BEARER)).toEqual({
      method: "POST",
      path: "/api/v1/chat/completions",
      model: "vendor/model",
      stream: true,
      key: true,
      privacy: true,
    });
    expect(judged("POST", "/x", `Bearer ${BEARER}x`, body, BEARER).key).toBe(false);
    expect(judged("POST", "/x", BEARER, body, BEARER).key).toBe(false);
    expect(judged("POST", "/x", undefined, body, "").key).toBe(false);
    expect(judged("POST", "/x", `Bearer ${BEARER}`, { provider: { zdr: true } }, BEARER).privacy).toBe(false);
    expect(judged("POST", "/x", `Bearer ${BEARER}`, { provider: { zdr: "true", data_collection: "deny" } }, BEARER).privacy).toBe(false);
    expect(judged("POST", "/x", `Bearer ${BEARER}`, { provider: { zdr: true, data_collection: "allow" } }, BEARER).privacy).toBe(false);
    expect(judged("POST", "/x", `Bearer ${BEARER}`, undefined, BEARER)).toMatchObject({ model: undefined, stream: false, privacy: false });
    expect(isTurn(judged("POST", "/api/v1/chat/completions", undefined, body, BEARER))).toBe(true);
    expect(isTurn(judged("POST", "/api/v1/chat/completions", undefined, { stream: false }, BEARER))).toBe(false);
    expect(isTurn(judged("POST", "/api/v1/embeddings", undefined, body, BEARER))).toBe(false);
  });
});

describe("the stand-in model's answers", () => {
  it("streams the reply in the provider's event form: the words, a stop, the usage with a cost, then the end", () => {
    const streamed = answer("POST", "/api/v1/chat/completions", { model: "vendor/model", stream: true });
    expect(streamed.type).toBe("text/event-stream");
    const events = streamed.text.split("\n\n").filter((event) => event !== "");
    expect(events.every((event) => event.startsWith("data: "))).toBe(true);
    expect(events.at(-1)).toBe("data: [DONE]");
    const chunks = events.slice(0, -1).map((event) => JSON.parse(event.slice("data: ".length)));
    expect(chunks.map((chunk) => chunk.choices[0].delta.content).join("")).toBe(REPLY);
    expect(chunks.map((chunk) => chunk.choices[0].finish_reason)).toEqual([null, "stop", "stop"]);
    expect(chunks.at(-1).usage.cost).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.model === "vendor/model" && chunk.object === "chat.completion.chunk")).toBe(true);
  });

  it("answers a call that isn't streamed whole, embeddings with a unit vector per input of the length asked, and nothing else", () => {
    const whole = JSON.parse(answer("POST", "/api/v1/chat/completions", { model: "vendor/model" }).text);
    expect(whole.choices[0].message).toEqual({ role: "assistant", content: REPLY });
    const vectors = JSON.parse(answer("POST", "/api/v1/embeddings", { input: ["a", "b"], dimensions: 4 }).text);
    expect(vectors.data.map((entry: { embedding: number[] }) => entry.embedding)).toEqual([
      [1, 0, 0, 0],
      [1, 0, 0, 0],
    ]);
    expect(JSON.parse(answer("GET", "/api/v1/models", undefined).text)).toEqual({ data: [] });
    expect(answer("POST", "/api/v1/images", {}).status).toBe(404);
    expect(answer("GET", "/api/v1/chat/completions", undefined).status).toBe(404);
  });

  it("makes a certificate only for a host name, never for anything a command line or a config file would read otherwise", () => {
    expect(HOST.test("openrouter.ai")).toBe(true);
    // biome-ignore lint/security/noSecrets: names a certificate must not take, which only look random to the check.
    for (const host of ["", "localhost", "-x.example", "a b.example", "x.example/path", "x.example\nsubjectAltName=DNS:other", "X.EXAMPLE"]) {
      expect(HOST.test(host), host).toBe(false);
    }
  });
});
