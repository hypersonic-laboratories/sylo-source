// The name and look send (auth/profile.ts, state/onboarding.ts) never rejects: a send that could not be made is kept and made again at the next
// session change. That retry is quiet to the person, so a real fault in the send (a look it cannot read, a store that is not there) would otherwise
// show nowhere. This reports it to our error tracker, once per kind of failure per launch, since the same fault repeats on every retry.
import { reportError } from "./reporting.ts";

/** The most kinds one launch keeps, so a fault that is never the same twice cannot grow this or flood the tracker. */
const MOST_KINDS = 8;

const reported = new Set<string>();

/** What makes two failures the same fault: the error's class and the first frame it was thrown from (never its message, which can carry content). */
function kindOf(error: unknown): string {
  if (!(error instanceof Error)) {
    return typeof error;
  }
  const frame = error.stack?.split("\n").find((line) => /^\s+at /.test(line));
  return `${error.name}|${frame?.trim() ?? ""}`;
}

/** Sends a content-free event for a name and look send that failed, the first time its kind is seen in this launch; later ones of that kind say nothing. */
export function reportProfileFailure(error: unknown): void {
  const kind = kindOf(error);
  if (reported.has(kind) || reported.size >= MOST_KINDS) {
    return;
  }
  reported.add(kind);
  try {
    reportError(error, "profile.send");
  } catch {
    // the send is quiet whatever happens to its report: this runs where a throw would end the send's retry (or its timer) too
  }
}
