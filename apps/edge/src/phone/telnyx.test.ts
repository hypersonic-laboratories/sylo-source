// The phone line against the fake Telnyx, in workerd: each command's request in the reference's shape, and the two privacy switches held on
// every request. The fake watches privacy on its own (`violations`), so a request that turned recording or retention on fails here even if
// the line's own check let it through.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_API_KEY, FAKE_ORIGIN, FakeTelnyx } from "./fake-telnyx.ts";
import { type AssistantStartInput, assistantStartBody, privacyProblem, TelnyxError, TelnyxLine, TelnyxPrivacyError } from "./telnyx.ts";

let fake: FakeTelnyx;
let line: TelnyxLine;

beforeEach(async () => {
  fake = await FakeTelnyx.create();
  line = new TelnyxLine(FAKE_API_KEY, fake.fetch);
});

afterEach(() => {
  expect(fake.violations, "a request to Telnyx turned recording or retention on").toEqual([]);
});

const START: Omit<AssistantStartInput, "voicemail"> = {
  assistantId: "assistant-fake-0001",
  edgeOrigin: FAKE_ORIGIN,
  greeting: "Hi, this is Sylo, an AI calling for Carla. This call is recorded and transcribed.",
  voice: "Telnyx.KokoroTTS.af_heart",
  variables: { sylo_call: "c".repeat(22), sylo_token: "v1.token", sylo_k: "k".repeat(43) },
  timeLimitSecs: 945,
  clientState: "c3RhdGU=",
  commandId: "start-1",
};

async function dialed(): Promise<string> {
  const { callControlId } = await line.dial("fake-connection", {
    to: "+15555550123",
    from: "+15555550100",
    clientState: "c3RhdGU=",
    timeLimitSecs: 945,
    timeoutSecs: 30,
    commandId: "dial-1",
  });
  return callControlId;
}

describe("the phone line", () => {
  it("dials with premium machine detection, the routing tag and the time limit, and never sends record", async () => {
    const id = await dialed();
    expect(id).toBe("v3:fake-call-1");
    const [sent] = fake.sent;
    expect(sent?.method).toBe("POST");
    expect(sent?.path).toBe("/calls");
    expect(sent?.body).toEqual({
      connection_id: "fake-connection",
      to: "+15555550123",
      from: "+15555550100",
      timeout_secs: 30,
      time_limit_secs: 945,
      answering_machine_detection: "premium",
      client_state: "c3RhdGU=",
      command_id: "dial-1",
    });
    expect(Object.keys(sent?.body as object).filter((key) => key.startsWith("record"))).toEqual([]);
  });

  it("starts the assistant with the call's overrides: our model route and its fallback, the voice, the variables, retention and recording off", async () => {
    const id = await dialed();
    expect(await line.startAssistant(id, { ...START, voicemail: { leave: "Hi, this is Sylo, an AI calling for Carla about a booking. Thank you." } })).toEqual({
      conversationId: "conversation-fake",
    });
    const sent = fake.sent.at(-1);
    expect(sent?.path).toBe(`/calls/${encodeURIComponent(id)}/actions/ai_assistant_start`);
    const body = sent?.body as { assistant: Record<string, unknown> } & Record<string, unknown>;
    expect(body.greeting).toBe(START.greeting);
    expect(body.client_state).toBe("c3RhdGU=");
    expect(body.command_id).toBe("start-1");
    expect(body.assistant).toMatchObject({
      id: "assistant-fake-0001",
      external_llm: {
        model: "sylo-call",
        base_url: "https://edge.example.com/phone/llm/v1",
        llm_api_key_ref: "sylo-call-llm",
        authentication_method: "token",
        forward_metadata: true,
      },
      fallback_config: { external_llm: { base_url: "https://edge.example.com/phone/llm-fallback/v1", forward_metadata: true } },
      voice_settings: { voice: "Telnyx.KokoroTTS.af_heart" },
      dynamic_variables: START.variables,
      privacy_settings: { data_retention: false },
      telephony_settings: {
        time_limit_secs: 945,
        recording_settings: { enabled: false },
        voicemail_detection: { on_voicemail_detected: { action: "leave_message_and_stop_assistant", voicemail_message: { type: "message" } } },
      },
    });
  });

  it("stops at a voicemail without a message when the person chose none", () => {
    const body = assistantStartBody({ ...START, voicemail: {} }) as { assistant: { telephony_settings: Record<string, unknown> } };
    expect(body.assistant.telephony_settings.voicemail_detection).toEqual({ on_voicemail_detected: { action: "stop_assistant" } });
  });

  it("adds messages with trigger_response, streams both tracks as µ-law, reads the call's status and hangs up once", async () => {
    const id = await dialed();
    await line.addMessages(id, [{ role: "developer", content: "The person answered." }], {
      triggerResponse: true,
      clientState: "c3RhdGU=",
      commandId: "add-1",
    });
    expect(fake.sent.at(-1)?.body).toEqual({
      messages: [{ role: "developer", content: "The person answered." }],
      trigger_response: true,
      client_state: "c3RhdGU=",
      command_id: "add-1",
    });
    await line.startStreaming(id, "wss://edge.example.com/phone/media/call/secret", { clientState: "c3RhdGU=", commandId: "stream-1" });
    expect(fake.sent.at(-1)?.body).toEqual({
      stream_url: "wss://edge.example.com/phone/media/call/secret",
      stream_track: "both_tracks",
      stream_codec: "PCMU",
      client_state: "c3RhdGU=",
      command_id: "stream-1",
    });
    expect(await line.callStatus(id)).toEqual({ alive: true, durationSeconds: 42, clientState: "c3RhdGU=" });
    await line.hangup(id, { clientState: "c3RhdGU=", commandId: "hangup-1" });
    expect((await line.callStatus(id)).alive).toBe(false);
    // A second hangup finds the call gone (90018), which is what it asked for.
    await expect(line.hangup(id, { clientState: "c3RhdGU=", commandId: "hangup-2" })).resolves.toBeUndefined();
  });

  it("looks a number up for its line type and caller name", async () => {
    fake.lookups.set("+15555550123", { lineType: "fixed line", callerName: "BRIGHT DENTAL" });
    expect(await line.lookup("+15555550123")).toEqual({ valid: true, countryCode: "US", lineType: "fixed line", callerName: "BRIGHT DENTAL" });
    const sent = fake.sent.at(-1);
    expect(sent?.path).toBe("/number_lookup/%2B15555550123");
    expect(sent?.query.getAll("type")).toEqual(["carrier", "caller-name"]);
  });

  it("reads what ops needs: the calls up on the app with their tags, the app's active numbers, an Integration Secret by name", async () => {
    await dialed();
    const second = await line.dial("fake-connection", {
      to: "+15555550124",
      from: "+15555550100",
      clientState: "",
      timeLimitSecs: 945,
      timeoutSecs: 30,
      commandId: "dial-2",
    });
    expect(await line.activeCalls("fake-connection")).toEqual({ total: 2, clientStates: ["c3RhdGU=", undefined] });
    expect(fake.sent.at(-1)?.path).toBe("/connections/fake-connection/active_calls");
    await line.hangup(second.callControlId, { clientState: "", commandId: "hangup-2" });
    expect((await line.activeCalls("fake-connection")).total).toBe(1);

    fake.numbers.push(
      { phone_number: "+14152000100", connection_id: "fake-connection", status: "active" },
      { phone_number: "+14152000101", connection_id: "fake-connection", status: "purchase-pending" },
      { phone_number: "+16042000100", connection_id: "another-app", status: "active" },
    );
    expect(await line.numbers("fake-connection")).toEqual(["+14152000100"]);
    expect(fake.sent.at(-1)?.query.get("filter[connection_id]")).toBe("fake-connection");

    expect(await line.hasIntegrationSecret("sylo-call-llm")).toBe(false);
    fake.integrationSecrets.push("another", "sylo-call-llm");
    expect(await line.hasIntegrationSecret("sylo-call-llm")).toBe(true);
  });

  it("makes an Ultra clone, finds it while it is made, and deletes it, a second delete counting as done", async () => {
    const clone = await line.createVoiceClone({ audio: new Uint8Array(1000), contentType: "audio/wav", name: "sylo-clone-1", gender: "female" });
    expect(clone.status).toBe("pending");
    expect(clone.voice).toBe(`Telnyx.Ultra.${clone.id}`);
    expect(fake.sent.at(-1)?.body).toEqual({
      audio_file: { file: 1000, type: "audio/wav" },
      name: "sylo-clone-1",
      gender: "female",
      language: "en",
      provider: "telnyx",
      model_id: "Ultra",
    });
    const held = fake.clones.get(clone.id);
    if (held !== undefined) {
      held.status = "active";
    }
    expect((await line.voiceClone(clone.id, "sylo-clone-1"))?.status).toBe("active");
    // By its whole name alone: the list's filter answers one whose name holds it, too.
    expect(await line.voiceClonesNamed("sylo-clone-1")).toEqual([clone.id]);
    expect(await line.voiceClonesNamed("sylo-clone")).toEqual([]);
    await line.deleteVoiceClone(clone.id);
    expect(await line.voiceClone(clone.id, "sylo-clone-1")).toBeUndefined();
    await expect(line.deleteVoiceClone(clone.id)).resolves.toBeUndefined();
  });

  it("throws Telnyx's status and code on a refusal, without its text", async () => {
    fake.refuseNext(422, "90034");
    const error = await line
      .dial("fake-connection", { to: "+15555550123", from: "+15555550100", clientState: "c3RhdGU=", timeLimitSecs: 945, timeoutSecs: 30, commandId: "d" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TelnyxError);
    expect(error).toMatchObject({ status: 422, code: "90034" });
    expect(String((error as Error).message)).not.toContain("the fake refused");
  });
});

describe("the line's privacy check", () => {
  const Private = { privacy_settings: { data_retention: false }, telephony_settings: { recording_settings: { enabled: false } } };

  it("refuses, before anything is sent, an assistant that would retain or record, or that leaves either unset", async () => {
    const cases = [
      { name: "x", privacy_settings: { data_retention: true }, telephony_settings: { recording_settings: { enabled: false } } },
      { name: "x", privacy_settings: { data_retention: false }, telephony_settings: { recording_settings: { enabled: true } } },
      { name: "x", privacy_settings: { data_retention: false }, telephony_settings: {} },
      { name: "x", telephony_settings: { recording_settings: { enabled: false } } },
      { name: "x", ...Private, observability_settings: { status: "enabled", host: "https://observe.example.com" } },
    ];
    for (const definition of cases) {
      await expect(line.createAssistant(definition)).rejects.toBeInstanceOf(TelnyxPrivacyError);
      await expect(line.updateAssistant("assistant-fake-0001", definition)).rejects.toBeInstanceOf(TelnyxPrivacyError);
    }
    expect(fake.sent).toEqual([]);
  });

  it("refuses a recording field on a dial, a recording command, and a call's assistant without both off", () => {
    expect(privacyProblem("POST", "/calls", { to: "+15555550123", record: "record-from-answer" })).toContain("recording field");
    expect(privacyProblem("POST", "/calls", { to: "+15555550123", record_channels: "dual" })).toContain("recording field");
    expect(privacyProblem("POST", "/calls/abc/actions/record_start", {})).toBe("a recording command");
    expect(privacyProblem("POST", "/calls", { to: "+15555550123", assistant: { id: "a" } })).toContain("data_retention");
    expect(privacyProblem("POST", "/calls/abc/actions/ai_assistant_start", { assistant: { id: "a", privacy_settings: { data_retention: false } } })).toContain(
      "recording_settings",
    );
    expect(privacyProblem("POST", "/calls/abc/actions/ai_assistant_start", { assistant: { id: "a", ...Private } })).toBeUndefined();
    expect(privacyProblem("POST", "/calls/abc/actions/ai_assistant_start", assistantStartBody({ ...START, voicemail: {} }))).toBeUndefined();
  });

  it("is backed by the fake's own watch, which flags a body that turns recording or retention on", async () => {
    const watch = await FakeTelnyx.create();
    const send = (path: string, body: unknown) =>
      watch.fetch(`https://api.telnyx.com/v2${path}`, { method: "POST", headers: { authorization: `Bearer ${FAKE_API_KEY}` }, body: JSON.stringify(body) });
    await send("/calls", { to: "+15555550123", record: "record-from-answer" });
    await send("/ai/assistants", { name: "x", privacy_settings: { data_retention: true }, telephony_settings: { recording_settings: { enabled: false } } });
    await send("/calls/v3:x/actions/ai_assistant_start", { assistant: { id: "a", privacy_settings: { data_retention: false } } });
    await send("/calls/v3:x/actions/record_start", {});
    expect(watch.violations).toHaveLength(4);
  });
});
