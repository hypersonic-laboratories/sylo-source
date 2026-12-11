/** Stored messages (GET /v1/conversations/:id/messages) as the chat store's items. */
import type { ApiMessage } from "@/api";

import type { AssistantItem, ChatItem, LedgerStep } from "./store";

function phaseFor(status: ApiMessage["status"]): AssistantItem["phase"] {
  switch (status) {
    case "failed":
      return "failed";
    case "cancelled":
      return "stopped";
    default:
      return "done";
  }
}

export function itemsFromMessages(messages: readonly ApiMessage[]): ChatItem[] {
  return messages.map((m): ChatItem => {
    const at = Date.parse(m.createdAt) || Date.now();
    if (m.role === "user") return { kind: "user", id: m.id, text: m.text, at };
    const steps: LedgerStep[] = (m.steps ?? []).map((s) => ({
      id: s.id,
      label: s.label,
      kind: s.kind,
      site: s.sites?.[0],
      // a step still "running" in a stored message never finished: it reads as stopped, never as done
      state: s.state === "running" ? "declined" : s.state,
      actions: [],
      startedAt: at,
      finishedAt: at,
    }));
    const phase = phaseFor(m.status);
    // the server's own clock, so "Worked 12s" reads the same live and after a reload; a turn it never
    // timed shows no duration rather than a wrong one
    const began = m.startedAt ? Date.parse(m.startedAt) : NaN;
    const ended = m.completedAt ? Date.parse(m.completedAt) : NaN;
    const workedMs = Number.isFinite(began) && Number.isFinite(ended) && ended >= began ? ended - began : null;
    return {
      kind: "assistant",
      id: m.id,
      serverId: m.id,
      trigger: "message",
      startedAt: at,
      firstEventAt: at,
      steps,
      text: m.text,
      textAt: 0,
      textDone: true,
      phase,
      completedAt: at,
      workedMs,
      failure: phase === "failed" ? "general" : undefined,
    };
  });
}
