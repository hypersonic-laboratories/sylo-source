import { expect } from "vitest";

/**
 * The outcome a signed routine card gives the turn that asked (commands spec, rule 48), whatever the clock says: the line says when the routine
 * next runs (`today at 5:56 AM`, `Friday 7 November at 7:45 AM`) in the routine's zone, and which day that is depends on the day the test runs.
 * `lead` is how it opens after `signed: `.
 */
export function signedLine(routine: string, lead = "The person signed the routine on their device."): unknown {
  const escaped = `signed: ${lead} Routine ${routine} `.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return expect.stringMatching(
    new RegExp(`^${escaped}next runs (today|tomorrow|[A-Z][a-z]+ \\d{1,2} [A-Z][a-z]+) at \\d{1,2}:\\d\\d [AP]M \\([A-Za-z_/+-]+\\)\\.$`),
  );
}
