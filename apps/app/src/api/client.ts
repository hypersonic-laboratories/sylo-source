/**
 * The prototype's API client, retired: it spoke to the old app backend, which this app never calls. Sign-in and
 * the chat go through src/core (session/SessionBridge.tsx). What has no endpoint here yet (feedback, reports,
 * account deletion, a list of conversations) fails as unavailable at once, and its screen says it couldn't be done.
 */
import { t } from "@lingui/core/macro";
import type { ApiConfig, ApiConversation, ApiErrorCode, ApiMessage, ApiUser, FeedbackBody, LiveEvent } from "./types";

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  constructor(code: ApiErrorCode, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "ApiError";
  }
}

type Options = { method?: string; body?: unknown; auth?: boolean; signal?: AbortSignal };

function unavailable(): ApiError {
  return new ApiError("unavailable", t`This isn’t available yet.`, 0);
}

export async function request<T>(_path: string, _options: Options = {}): Promise<T> {
  throw unavailable();
}

export const api = {
  config: () => request<ApiConfig>("/v1/config", { auth: false }),
  authFirebase: (idToken: string) => request<{ token: string; user: ApiUser }>("/v1/auth/firebase", { method: "POST", body: { idToken }, auth: false }),
  logout: () => request<void>("/v1/auth/logout", { method: "POST" }),
  me: () => request<ApiUser>("/v1/me"),
  updateMe: (patch: { name?: string; species?: string }) => request<ApiUser>("/v1/me", { method: "PATCH", body: patch }),
  deleteMe: () => request<void>("/v1/me", { method: "DELETE" }),
  conversations: () => request<{ conversations: ApiConversation[] }>("/v1/conversations").then((r) => r.conversations),
  createConversation: () => request<ApiConversation>("/v1/conversations", { method: "POST" }),
  messages: (id: string) => request<{ messages: ApiMessage[] }>(`/v1/conversations/${encodeURIComponent(id)}/messages`).then((r) => r.messages),
  cancel: (id: string) => request<void>(`/v1/conversations/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
  deleteConversation: (id: string) => request<void>(`/v1/conversations/${encodeURIComponent(id)}`, { method: "DELETE" }),
  feedback: (body: FeedbackBody) => request<void>("/v1/feedback", { method: "POST", body }),
};

export async function* streamTurn(_conversationId: string, _clientMessageId: string, _text: string, _signal: AbortSignal): AsyncGenerator<LiveEvent> {
  yield* [];
  throw unavailable();
}
