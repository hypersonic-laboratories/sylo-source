// A name and look send that could not be made is told to the error tracker (core/errors/profile-report.ts, once per kind of failure). The report is
// loaded when there is one to make rather than imported, so the tracker's SDK is not carried by every module that reads the onboarding store or
// the send (the walk test loads the send on its own launch, where that SDK cannot load).
import { loadProfileReport } from "./profile-sync";

/** Reports a failed send. It never throws or rejects: the report is the one thing that must not end the send's retry. */
export function reportSendFailure(error: unknown): void {
  try {
    loadProfileReport()
      .then((m) => m.reportProfileFailure(error))
      .catch(() => undefined);
  } catch {
    // no report is made; the send is made again as it would have been
  }
}
