// Our Telnyx assistant, defined as code. There is one per environment, made and kept by `pnpm call:provision`; each call starts it with its
// own overrides (`assistantStartBody` in telnyx.ts). It runs the line's side of a call: speech-to-text, the voice, phone-menu tones, the hang-up
// and voicemail detection. Every turn's words come from your Sylo through our custom model route, never from a model of Telnyx's.
//
// What it must never do is keep anything: retention off and recording off are set here and checked again on what Telnyx answers, so a
// provisioning run that Telnyx silently stored differently fails loudly instead of leaving a recording assistant behind.

import { LINE_TIME_LIMIT_SECONDS } from "@sylo/call/meter";
import { externalLlm, PRIVATE_ASSISTANT, type TelnyxLine } from "./telnyx.ts";

/** The assistant's name in Telnyx's portal. */
export const ASSISTANT_NAME = "Sylo calls";

/** The voice an assistant has before a call names one: each call sets the person's chosen voice (your Sylo's twelve, `CALL_VOICES`). */
export const DEFAULT_VOICE = "Telnyx.KokoroTTS.af_heart";

/** The variables every turn's metadata carries, empty until a call sets them. */
const VARIABLES = Object.freeze({ sylo_call: "", sylo_token: "", sylo_k: "" });

export interface AssistantInput {
  /** This edge's https origin, which the custom model route hangs off. */
  readonly edgeOrigin: string;
  readonly voice?: string;
}

/**
 * The assistant's full definition. Telnyx's own instructions are never used (our route ignores the system message it sends), so they only say
 * so; the greeting is empty because each call sets its fixed opening. Turn-taking is Deepgram Flux with eager end of turn, run on Telnyx's own
 * servers; the tools are the line's three that our answers may call (hang up, keypad tones, say nothing this turn).
 */
export function assistantDefinition(input: AssistantInput): Record<string, unknown> {
  return {
    name: ASSISTANT_NAME,
    description: "Phone calls placed by Sylo. Every turn is answered by the edge's custom model route.",
    instructions: "Every turn is answered by the custom model.",
    greeting: "",
    enabled_features: ["telephony"],
    external_llm: externalLlm(input.edgeOrigin, false),
    fallback_config: { external_llm: externalLlm(input.edgeOrigin, true) },
    voice_settings: { voice: input.voice ?? DEFAULT_VOICE },
    transcription: { model: "deepgram/flux", language: "en", settings: { eot_threshold: 0.8, eager_eot_threshold: 0.6, eot_timeout_ms: 3000 } },
    tools: [
      { type: "hangup", hangup: { description: "Hang up the call." } },
      { type: "send_dtmf", send_dtmf: {} },
      { type: "skip_turn", skip_turn: { description: "Say nothing this turn." } },
    ],
    interruption_settings: { enable: true },
    dynamic_variables: { ...VARIABLES },
    privacy_settings: { ...PRIVATE_ASSISTANT.privacy_settings },
    observability_settings: { status: "disabled" },
    telephony_settings: {
      time_limit_secs: LINE_TIME_LIMIT_SECONDS,
      voicemail_detection: { on_voicemail_detected: { action: "stop_assistant" } },
      recording_settings: { ...PRIVATE_ASSISTANT.recording_settings },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Why an assistant as Telnyx stored it doesn't keep both switches off, or undefined when it does. */
export function storedPrivacyProblem(stored: Record<string, unknown>): string | undefined {
  const privacy = stored.privacy_settings;
  if (!isRecord(privacy) || privacy.data_retention !== false) {
    return "Telnyx kept the assistant with retention on";
  }
  const telephony = stored.telephony_settings;
  const recording = isRecord(telephony) ? telephony.recording_settings : undefined;
  if (!isRecord(recording) || recording.enabled !== false) {
    return "Telnyx kept the assistant with recording on";
  }
  return undefined;
}

export type ProvisionResult = { readonly ok: true; readonly id: string; readonly made: boolean } | { readonly ok: false; readonly problem: string };

/**
 * Makes our assistant, or puts the definition over the one named, then reads it back from Telnyx and checks both switches as stored. A
 * failed check leaves the assistant in place but answers the problem, so the operator never takes its id into a deployment.
 */
export async function provisionAssistant(line: TelnyxLine, input: AssistantInput & { readonly existing?: string }): Promise<ProvisionResult> {
  const definition = assistantDefinition(input);
  const made = input.existing === undefined;
  const answered = made ? await line.createAssistant(definition) : await line.updateAssistant(input.existing ?? "", definition);
  const id = typeof answered.id === "string" && answered.id !== "" ? answered.id : input.existing;
  if (id === undefined) {
    return { ok: false, problem: "Telnyx answered no assistant id" };
  }
  const problem = storedPrivacyProblem(await line.getAssistant(id));
  return problem === undefined ? { ok: true, id, made } : { ok: false, problem };
}

/** Why an assistant as Telnyx stored it isn't ours for this edge, or undefined when it is: both switches off, and our model route and bearer. */
export function storedAssistantProblem(stored: Record<string, unknown>, edgeOrigin: string): string | undefined {
  const privacy = storedPrivacyProblem(stored);
  if (privacy !== undefined) {
    return privacy;
  }
  const llm = isRecord(stored.external_llm) ? stored.external_llm : {};
  const expected = externalLlm(edgeOrigin, false);
  if (llm.base_url !== expected.base_url || llm.llm_api_key_ref !== expected.llm_api_key_ref) {
    return "the assistant's custom model isn't this edge's route with the Integration Secret";
  }
  const observability = isRecord(stored.observability_settings) ? stored.observability_settings : {};
  return observability.status === "disabled" || stored.observability_settings === undefined
    ? undefined
    : "the assistant sends its conversations to an observability host";
}

/** Reads an assistant back from Telnyx, changing nothing, and checks it is ours for this edge (`pnpm call:provision --verify`). */
export async function verifyAssistant(line: TelnyxLine, id: string, edgeOrigin: string): Promise<ProvisionResult> {
  const problem = storedAssistantProblem(await line.getAssistant(id), edgeOrigin);
  return problem === undefined ? { ok: true, id, made: false } : { ok: false, problem };
}
