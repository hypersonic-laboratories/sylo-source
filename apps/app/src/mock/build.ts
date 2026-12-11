/**
 * Scenario builders: the small kit every mock scenario is written with (the MockPod,
 * simplified): timed events, seeded so screenshots repeat.
 *
 *   const ledger = steps(1400, [{ id: 'tap', label: 'Searching flights on tap.pt', kind: 'browser', ms: 4200 }]);
 *   const text = stream(ledger.end + 300, 'I found **4 flights**…', 7);
 *   events: [ev(0, { type: 'turn.started', trigger: 'message' }), ...ledger.events, ...text.events]
 *
 * `steps()` lays out a ledger (each step holds >= 2.4 s so the header status line can honour the
 * 2 s minimum life); `stream()` turns prose into text.delta chunks.
 */
import type { ScenarioEvent, SiteRef, StepKind, TimedEvent } from "./events";

/** Seeded LCG (seeded, not random). */
export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export type StepSpec = {
  id: string;
  label: string;
  kind: StepKind;
  site?: SiteRef;
  /** A Mac step's app (`notes`, `calendar`…). */
  app?: string;
  /** Sub-actions, ticked under the step at an even pace. */
  actions?: string[];
  /** How long the step runs (ms). */
  ms: number;
};

/** Lay steps end to end from `start`. Returns the events and the time the last step finishes. */
export function steps(start: number, specs: StepSpec[]): { events: TimedEvent[]; end: number } {
  const events: TimedEvent[] = [];
  let t = start;
  for (const s of specs) {
    events.push({ at: t, event: { type: "step.started", stepId: s.id, label: s.label, kind: s.kind, site: s.site, ...(s.app ? { app: s.app } : null) } });
    const n = s.actions?.length ?? 0;
    // why: actions land evenly inside the step, the last one a beat before the check draws
    s.actions?.forEach((action, i) => {
      events.push({ at: t + Math.round(((i + 1) * s.ms) / (n + 1)), event: { type: "step.progress", stepId: s.id, action } });
    });
    t += s.ms;
    events.push({ at: t, event: { type: "step.finished", stepId: s.id, state: "done" } });
    t += 180; // a breath between steps, so each check reads before the next row appears
  }
  return { events, end: t };
}

/**
 * Prose -> text.delta chunks of 1–3 words (whitespace stays attached to the word after it, as model
 * tokens do), one every ~50 ms with seeded jitter: ~35 words/s, a realistic fast stream.
 */
export function stream(start: number, text: string, seed = 7, every = 52): { events: TimedEvent[]; end: number } {
  const rand = seeded(seed);
  const words = text.match(/\s*\S+/g) ?? [];
  const events: TimedEvent[] = [];
  let t = start;
  let i = 0;
  while (i < words.length) {
    const take = 1 + Math.floor(rand() * 3);
    const chunk = words.slice(i, i + take).join("");
    events.push({ at: Math.round(t), event: { type: "text.delta", text: i === 0 ? chunk.trimStart() : chunk } });
    i += take;
    t += every * (0.7 + rand() * 0.6);
  }
  // trailing whitespace/newlines inside the source are kept by the regex; nothing is lost
  events.push({ at: Math.round(t), event: { type: "text.completed" } });
  return { events, end: t };
}

export const ev = (at: number, event: ScenarioEvent): TimedEvent => ({ at, event });
