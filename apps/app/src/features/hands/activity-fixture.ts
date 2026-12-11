/**
 * A busy stretch of Remote on this Mac, as its log reads: 32 quiet reads of Claude Code from open Remote screens around the steps that
 * matter (a send, starts the person was asked about, one refused call, and titles long enough for a narrow panel to cut), newest first. The activity model's guard (activity.test.ts) and the dev Mac's
 * `?activity=reads` (devBridge.ts) share it, so what the test proves is what the panel draws.
 */
import type { ActivityEntry } from "@/core/desktop/hands-commands";

type Step = Pick<ActivityEntry, "op" | "outcome" | "label"> & { code?: string };

const READS: readonly Step[] = [
  { op: "code_sessions", outcome: "allowed", label: "List your Claude Code sessions" },
  { op: "code_folders", outcome: "allowed", label: "List the folders you can start a Claude Code session in" },
  { op: "code_models", outcome: "allowed", label: "Ask Claude Code which models it offers" },
  { op: "code_session_read", outcome: "allowed", label: "Read one of your Claude Code sessions" },
  { op: "code_events", outcome: "allowed", label: "Read what Claude Code did" },
  { op: "code_session_follow", outcome: "allowed", label: "Follow one of your Claude Code sessions" },
];

const STEPS: readonly Step[] = [
  { op: "code_session_send", outcome: "allowed", label: "Say something to one of your Claude Code sessions" },
  { op: "code_start", outcome: "you_allowed", label: "Start Claude Code in sylo-cloud" },
  { op: "code_exec", outcome: "not_allowed", code: "not_allowed", label: "Run a program on this Mac" },
  // long titles, which a narrow panel cuts at a word
  { op: "code_session_attach", outcome: "allowed", label: "Hand a picture or file to one of your Claude Code sessions" },
  { op: "code_session_fork", outcome: "you_allowed", label: "Carry one of your Claude Code sessions on as a new run in sylo-cloud" },
  { op: "code_run", outcome: "you_allowed", label: "Start Claude Code in sylo-cloud, to steer from your phone" },
];

/** 32 allowed reads around two sends (allowed by Remote), three starts the person was asked about and one refused call, newest first. */
export function readsLog(now: number): ActivityEntry[] {
  const order: Step[] = [];
  for (let i = 0; i < 12; i++) order.push(READS[i % READS.length] as Step);
  order.push(STEPS[0] as Step);
  for (let i = 0; i < 4; i++) order.push(READS[i % READS.length] as Step);
  order.push(STEPS[1] as Step);
  for (let i = 0; i < 4; i++) order.push(READS[(i + 2) % READS.length] as Step);
  order.push(STEPS[2] as Step);
  for (let i = 0; i < 6; i++) order.push(READS[i % READS.length] as Step);
  order.push(STEPS[3] as Step, STEPS[4] as Step);
  for (let i = 0; i < 3; i++) order.push(READS[i] as Step);
  order.push(STEPS[5] as Step);
  for (let i = 0; i < 3; i++) order.push(READS[i + 3] as Step);
  // oldest first, ten seconds apart, ending a minute ago
  const oldest = now - 60_000 - (order.length - 1) * 10_000;
  return order
    .map(
      (step, i): ActivityEntry => ({
        seq: i + 1,
        at: oldest + i * 10_000,
        target: step.op === "code_start" ? "~/Developer/sylo-cloud" : "",
        op: step.op,
        outcome: step.outcome,
        code: step.code,
        ms: 40,
        label: step.label,
      }),
    )
    .reverse();
}
