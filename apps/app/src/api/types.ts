/** The API contract's shapes. The stream's events are the app's own (mock/events.ts). */
import type { ChatEvent, StepKind, StepState } from "@/mock/events";
import type { Species } from "@/presence/store";

export type ApiUser = {
  id: string;
  phoneHint: string;
  /** null until the person names their Sylo. */
  name: string | null;
  species: Species;
  createdAt: string;
};

export type ApiConfig = {
  firebase: null | { apiKey: string; projectId: string; authDomain: string; appId?: string };
  legal: { privacy: string; terms: string };
  limits: { turnsPerDay: number };
};

export type ApiConversation = { id: string; title: string; createdAt: string; updatedAt: string };

export type ApiStep = { id: string; label: string; kind: StepKind; state: StepState; sites?: { domain: string }[] };

export type ApiMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  steps?: ApiStep[];
  createdAt: string;
  /** An assistant message: when the server began and ended the turn (ISO; absent on old rows and while it runs). */
  startedAt?: string;
  completedAt?: string;
  /** An assistant message that did not finish: how it ended. */
  status?: "completed" | "failed" | "cancelled" | "running" | string;
};

/** Why a reply was reported (POST /v1/feedback `reason`, kind 'report'). */
export type ReportReason = "offensive" | "harmful" | "inaccurate" | "other";

export type FeedbackBody = {
  kind: "feedback" | "report";
  topic?: string;
  /** A report of a reply: why. */
  reason?: ReportReason;
  /** Optional on a report of a reply (the person's note); a feedback and an issue report always carry words. */
  text?: string;
  conversationId?: string;
  messageId?: string;
};

/** The server also says `turn.cancelled` when Stop lands; every event carries `seq` and `at`. */
export type LiveEvent = (
  | ChatEvent
  | { type: "turn.cancelled"; turnId: string }
  /** The server's safety pass replaced what was streamed: `text` is the WHOLE reply now (no `text.delta` follows). */
  | { type: "text.replaced"; turnId: string; text: string; reason?: string }
) & { seq?: number; at?: string /** On the server's own `turn.started`: the stored assistant message this turn writes. */; messageId?: string };

export type ApiErrorCode = "unauthorized" | "daily_limit" | "network" | "server" | "bad_request" | "not_found" | (string & {});
