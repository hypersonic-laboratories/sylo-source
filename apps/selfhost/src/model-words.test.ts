import { describe, expect, it } from "vitest";
import { FALLBACK_CALLS, ModelWords, type ModelWordsInput, REPEAT_MS } from "./model-words.ts";

const CARRIED = { MODEL_ID: "vendor/image-turns", BACKGROUND_MODEL_ID: "vendor/image-background", BACKGROUND_FALLBACK_MODEL_ID: "vendor/image-fallback" };
const NAMED: ModelWordsInput = { models: { MODEL_ID: "vendor/no-such-model", BACKGROUND_MODEL_ID: "vendor/quiet-model" }, carried: CARRIED };

/** A `model.call` line as the edge writes it (apps/edge/src/turn-host.ts, `logModelCall`): the event first, then the call's fields. */
function line(fields: Readonly<Record<string, unknown>>): string {
  return JSON.stringify({
    event: "model.call",
    purpose: "turn",
    outcome: "done",
    stop_reason: "stop",
    status: 200,
    attempts: 1,
    duration_ms: 900,
    upstream: "Some Provider",
    input_tokens: 4221,
    output_tokens: 266,
    cost_micro_usd: 375,
    answered_by: "primary",
    ...fields,
  });
}

const refused = (status: number, purpose = "turn") =>
  line({ purpose, outcome: "error", stop_reason: "error", error_code: "http", status, answered_by: "none" });
const answered = (purpose = "turn") => line({ purpose });
const byFallback = () => line({ purpose: "background", answered_by: "fallback", schema_dropped: true });
/** A turn the provider refused payment for on the server's key: its first route got a 402, and its second, on the same key, another. */
const noCredit = (fields: Readonly<Record<string, unknown>> = {}) =>
  line({
    outcome: "error",
    stop_reason: "error",
    error_code: "http",
    status: 402,
    answered_by: "none",
    fell_back: true,
    model: "vendor/image-fallback",
    credit_refused: true,
    ...fields,
  });

/** A reader on a clock the test moves. */
function reader(input: ModelWordsInput = NAMED) {
  let now = 1_000_000;
  const words = new ModelWords(input, () => now);
  return {
    read: (text: string) => words.read(text),
    pass: (ms: number) => {
      now += ms;
    },
  };
}

describe("what the server says of its model settings", () => {
  it("says a key OpenRouter refuses (401), naming OPENROUTER_API_KEY and how to set it", () => {
    const said = reader().read(refused(401));
    expect(said).toMatch(/^Warning: OpenRouter refused the key in OPENROUTER_API_KEY \(HTTP 401/);
    expect(said).toContain("docker rm, then docker run");
    expect(said).toContain("Calls refused since the server started: 1.");
    // The same for any purpose: every call on the server's key is made with it.
    expect(reader().read(refused(401, "background"))).toMatch(/OPENROUTER_API_KEY/);
  });

  it("says each finding the first time, then not again for an hour, then once more with the count since the start", () => {
    const words = reader();
    expect(words.read(refused(401))).toContain("Calls refused since the server started: 1.");
    for (let call = 0; call < 20; call += 1) {
      words.pass(60_000);
      expect(words.read(refused(401))).toBeUndefined();
    }
    words.pass(REPEAT_MS - 20 * 60_000 - 1);
    expect(words.read(refused(401))).toBeUndefined();
    words.pass(1);
    expect(words.read(refused(401))).toContain("Calls refused since the server started: 23.");
    expect(words.read(refused(401))).toBeUndefined();
    // A restart, which a changed setting needs, starts afresh and says it at once.
    expect(reader().read(refused(401))).toContain("since the server started: 1.");
  });

  it("bounds each finding on its own: one said does not hold back another", () => {
    const words = reader();
    expect(words.read(refused(401))).toBeDefined();
    expect(words.read(noCredit())).toMatch(/for want of credit/);
    expect(words.read(refused(400))).toMatch(/SYLO_MODEL/);
    expect(words.read(refused(400, "background"))).toMatch(/SYLO_BACKGROUND_MODEL/);
  });

  it("says a payment refused on the server's key (402), naming OPENROUTER_API_KEY, each case OpenRouter gives it for, and what to do", () => {
    const words = reader();
    expect(words.read(noCredit())).toBe(
      "Warning: OpenRouter refused calls made with the key in OPENROUTER_API_KEY for want of credit (HTTP 402, which it gives when the account's credit " +
        "has run out, the key's own credit limit is used up, or the credit left can't cover what a call might cost). Add credit to the account on " +
        "OpenRouter, or raise the key's limit there. Calls refused since the server started: 1.",
    );
    // A background call has no second route; a turn whose second route then answered was still refused once.
    expect(reader().read(noCredit({ purpose: "background", fell_back: undefined, model: undefined }))).toMatch(/for want of credit/);
    expect(reader().read(noCredit({ outcome: "done", status: 200, answered_by: "fallback" }))).toMatch(/for want of credit/);
  });

  it("reads the edge's own mark for a refused payment, never a 402 alone, which may be no provider's", () => {
    const words = reader();
    expect(words.read(refused(402))).toBeUndefined();
    expect(words.read(refused(402, "background"))).toBeUndefined();
    expect(words.read(noCredit())).toContain("Calls refused since the server started: 1.");
  });

  it("bounds the refused payment as the others: said once, silent for an hour, then said with its count", () => {
    const words = reader();
    expect(words.read(noCredit())).toBeDefined();
    words.pass(REPEAT_MS - 1);
    expect(words.read(noCredit())).toBeUndefined();
    words.pass(1);
    expect(words.read(noCredit())).toContain("Calls refused since the server started: 3.");
    expect(words.read(noCredit())).toBeUndefined();
  });

  it("says a model OpenRouter refuses with 400 as what that status covers, an unknown id among other faults, naming SYLO_MODEL and the id", () => {
    const words = reader();
    const said = words.read(refused(400));
    expect(said).toBe(
      "Warning: OpenRouter refused the calls to SYLO_MODEL (vendor/no-such-model), and it has answered none since the server started. The last answer " +
        "was HTTP 400 (bad request), which OpenRouter gives for a model id it does not know, among other faults in a request: check the id on " +
        "OpenRouter's list of models. Calls refused: 1.",
    );
    expect(said).not.toMatch(/does not exist|is not a model|misspel/);
  });

  it("says a 404 as no such model or no endpoint taking calls with zero data retention", () => {
    const said = reader().read(refused(404));
    expect(said).toContain("SYLO_MODEL (vendor/no-such-model)");
    expect(said).toContain(
      "HTTP 404 (not found), which OpenRouter gives when it has no such model, or no endpoint of it that takes these calls with zero data",
    );
  });

  it("calls no model unknown once it has answered since the start: a later 400 is some other fault", () => {
    const words = reader();
    expect(words.read(answered())).toBeUndefined();
    expect(words.read(refused(400))).toBeUndefined();
    expect(words.read(refused(404))).toBeUndefined();
  });

  it("says nothing of a turn model the person didn't name: SYLO_MODEL is the only setting the words could point to", () => {
    const words = reader({ models: { BACKGROUND_MODEL_ID: "vendor/quiet-model" }, carried: CARRIED });
    expect(words.read(refused(400))).toBeUndefined();
    expect(words.read(refused(404))).toBeUndefined();
  });

  it("reads a turn that moved to its second route as neither an answer nor a refusal of the named model", () => {
    const words = reader();
    expect(words.read(line({ fell_back: true, model: "vendor/image-fallback", answered_by: "fallback" }))).toBeUndefined();
    // The named model has still answered nothing: its own refusal is said.
    expect(words.read(refused(400))).toMatch(/SYLO_MODEL/);
    // The second route's own 400 says nothing of the named model.
    expect(reader().read(line({ outcome: "error", status: 400, fell_back: true, model: "vendor/image-fallback" }))).toBeUndefined();
  });

  it("says nothing for a status that is no setting's: rate limits, a provider down, credit, moderation, a passing error", () => {
    const words = reader();
    for (const status of [402, 403, 408, 429, 500, 502, 503]) {
      expect(words.read(refused(status)), String(status)).toBeUndefined();
      expect(words.read(refused(status, "background")), String(status)).toBeUndefined();
    }
  });

  it("reads a call the person stopped as no refusal, whatever answer came before the stop", () => {
    const words = reader();
    expect(words.read(line({ outcome: "aborted", status: 400, answered_by: "none" }))).toBeUndefined();
    expect(words.read(line({ purpose: "background", outcome: "aborted", status: 404, answered_by: "none" }))).toBeUndefined();
  });

  it("says a background model that only its fallback answers, on the third such call, naming both models", () => {
    const words = reader();
    for (let call = 1; call < FALLBACK_CALLS; call += 1) {
      expect(words.read(byFallback())).toBeUndefined();
    }
    const said = words.read(byFallback());
    expect(said).toBe(
      "Warning: SYLO_BACKGROUND_MODEL (vendor/quiet-model) has answered no background call since the server started; the image's fallback " +
        "(vendor/image-fallback) answered the 3 that asked it first. OpenRouter may have no endpoint of it that takes these calls with zero data " +
        "retention: check its providers on OpenRouter's list of models, or leave SYLO_BACKGROUND_MODEL unset for the image's model.",
    );
    expect(words.read(byFallback())).toBeUndefined();
    words.pass(REPEAT_MS);
    expect(words.read(byFallback())).toContain("answered the 5 that asked it first");
  });

  it("says nothing of the fallback once the named background model has answered, nor of a background model the person didn't name", () => {
    const words = reader();
    expect(words.read(answered("background"))).toBeUndefined();
    for (let call = 0; call < 2 * FALLBACK_CALLS; call += 1) {
      expect(words.read(byFallback())).toBeUndefined();
    }
    expect(words.read(refused(400, "background"))).toBeUndefined();
    const image = reader({ models: { MODEL_ID: "vendor/no-such-model" }, carried: CARRIED });
    for (let call = 0; call < 2 * FALLBACK_CALLS; call += 1) {
      expect(image.read(byFallback())).toBeUndefined();
    }
    expect(image.read(refused(400, "background"))).toBeUndefined();
  });

  it("says a background model OpenRouter refuses, naming SYLO_BACKGROUND_MODEL", () => {
    expect(reader().read(refused(400, "background"))).toMatch(
      /^Warning: OpenRouter refused the background calls to SYLO_BACKGROUND_MODEL \(vendor\/quiet-model\), and it has answered none/,
    );
  });

  it("leaves a call on a key the person gave in the app alone: its trouble is told in their chat, and is no server setting's", () => {
    const words = reader();
    const own = { own_provider: "openrouter", own_problem: "refused", own_fell_back: false };
    expect(words.read(line({ ...own, outcome: "error", status: 401 }))).toBeUndefined();
    expect(words.read(line({ ...own, own_problem: "no_money", outcome: "error", status: 402, credit_refused: true }))).toBeUndefined();
    expect(words.read(line({ ...own, outcome: "error", status: 400 }))).toBeUndefined();
    // Nor does its answer count as the named model's.
    expect(words.read(line({ ...own }))).toBeUndefined();
    expect(words.read(refused(400))).toMatch(/SYLO_MODEL/);
  });

  it("reads only the edge's model calls, whole: other events, other lines, and fields of another type say nothing", () => {
    const words = reader();
    for (const text of [
      "",
      "workerd/server/server.c++:4321: info: console warning",
      '{"event":"turn.end","outcome":"failed","status":401}',
      '{"event":"model.call","outcome":"error","status":"401"}',
      '{"event":"model.call","outcome":"error","status":401',
      "[1, 2, 3]",
      "null",
      `${refused(401)} trailing`,
      line({ purpose: "uncensored", outcome: "error", status: 400 }),
    ]) {
      expect(words.read(text), text).toBeUndefined();
    }
  });

  it("never says the key, any part of it, a message's words or an address, even from a line whose fields echo them", () => {
    // A key in the shape of one, made here so no secret scanner takes the source for a real one.
    const key = `sk-or-v1-${Array.from({ length: 64 }, (_, at) => ((at * 7 + 3) % 16).toString(16)).join("")}`;
    const words = "please book a table for two at eight";
    const address = "person@example.com";
    const echoing = {
      outcome: "error",
      status: 401,
      error_code: "http",
      upstream: key,
      message: `Incorrect API key provided: ${key}. You said: ${words}`,
      error: { message: key, metadata: { raw: `${words} ${address}` } },
      model: key,
    };
    const said = [
      reader().read(line(echoing)),
      reader().read(line({ ...echoing, status: 402, credit_refused: true, fell_back: true })),
      reader().read(line({ ...echoing, status: 400 })),
      reader().read(line({ ...echoing, status: 404 })),
      reader().read(line({ ...echoing, purpose: "background", status: 400 })),
    ];
    const read = reader();
    for (let call = 0; call < FALLBACK_CALLS; call += 1) {
      said.push(read.read(line({ purpose: "background", answered_by: "fallback", upstream: key, model: `${words} ${address}` })));
    }
    const text = said.filter((entry) => entry !== undefined).join("\n");
    expect(said.filter((entry) => entry !== undefined)).toHaveLength(6);
    for (let at = 0; at + 6 <= key.length; at += 1) {
      expect(text).not.toContain(key.slice(at, at + 6));
    }
    expect(text).not.toContain(key.slice(-4));
    expect(text).not.toContain("table");
    expect(text).not.toContain(address);
    expect(text).not.toContain("@");
  });
});
