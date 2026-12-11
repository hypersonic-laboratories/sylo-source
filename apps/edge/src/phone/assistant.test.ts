// Our assistant as code, against the fake Telnyx: made and updated with retention and recording off, read back and checked as stored, and
// refused when Telnyx kept it otherwise.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assistantDefinition, provisionAssistant, storedPrivacyProblem, verifyAssistant } from "./assistant.ts";
import { FAKE_API_KEY, FAKE_ORIGIN, FakeTelnyx } from "./fake-telnyx.ts";
import { privacyProblem, TelnyxLine } from "./telnyx.ts";

let fake: FakeTelnyx;
let line: TelnyxLine;

beforeEach(async () => {
  fake = await FakeTelnyx.create();
  line = new TelnyxLine(FAKE_API_KEY, fake.fetch);
});

afterEach(() => {
  expect(fake.violations).toEqual([]);
});

describe("the assistant", () => {
  it("is defined with our model route, the line's three tools, Flux, the time limit, and both switches off", () => {
    const definition = assistantDefinition({ edgeOrigin: FAKE_ORIGIN });
    expect(privacyProblem("POST", "/ai/assistants", definition)).toBeUndefined();
    expect(definition).toMatchObject({
      external_llm: { model: "sylo-call", base_url: "https://edge.example.com/phone/llm/v1", forward_metadata: true },
      fallback_config: { external_llm: { base_url: "https://edge.example.com/phone/llm-fallback/v1" } },
      transcription: { model: "deepgram/flux" },
      privacy_settings: { data_retention: false },
      observability_settings: { status: "disabled" },
      telephony_settings: { time_limit_secs: 945, recording_settings: { enabled: false } },
      dynamic_variables: { sylo_call: "", sylo_token: "", sylo_k: "" },
    });
    expect((definition.tools as { type: string }[]).map((tool) => tool.type)).toEqual(["hangup", "send_dtmf", "skip_turn"]);
  });

  it("is made, then updated in place, and checked as Telnyx stored it each time", async () => {
    const made = await provisionAssistant(line, { edgeOrigin: FAKE_ORIGIN });
    expect(made).toMatchObject({ ok: true, made: true });
    const id = made.ok ? made.id : "";
    expect(fake.sent.map((sent) => `${sent.method} ${sent.path}`)).toEqual(["POST /ai/assistants", `GET /ai/assistants/${id}`]);
    const updated = await provisionAssistant(line, { edgeOrigin: FAKE_ORIGIN, existing: id, voice: "Telnyx.Ultra.example" });
    expect(updated).toEqual({ ok: true, id, made: false });
    expect(fake.assistants.get(id)).toMatchObject({ voice_settings: { voice: "Telnyx.Ultra.example" } });
  });

  it("fails when Telnyx kept retention or recording on, whatever was sent", async () => {
    fake.storedOverride = { privacy_settings: { data_retention: true } };
    expect(await provisionAssistant(line, { edgeOrigin: FAKE_ORIGIN })).toEqual({ ok: false, problem: "Telnyx kept the assistant with retention on" });
    fake.storedOverride = { telephony_settings: {} };
    expect(await provisionAssistant(line, { edgeOrigin: FAKE_ORIGIN })).toEqual({ ok: false, problem: "Telnyx kept the assistant with recording on" });
    expect(storedPrivacyProblem({})).toBeDefined();
  });

  it("is verified as stored without changing it: both switches off, this edge's model route and the Integration Secret", async () => {
    const made = await provisionAssistant(line, { edgeOrigin: FAKE_ORIGIN });
    const id = made.ok ? made.id : "";
    const before = fake.sent.length;
    expect(await verifyAssistant(line, id, FAKE_ORIGIN)).toEqual({ ok: true, id, made: false });
    expect(fake.sent.slice(before).map((sent) => sent.method)).toEqual(["GET"]);
    expect(await verifyAssistant(line, id, "https://edge.staging.example.com")).toMatchObject({ ok: false });
    fake.assistants.set(id, { ...fake.assistants.get(id), privacy_settings: { data_retention: true } });
    expect(await verifyAssistant(line, id, FAKE_ORIGIN)).toEqual({ ok: false, problem: "Telnyx kept the assistant with retention on" });
  });
});
