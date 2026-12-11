// The phone check's failures that aren't the person's go to our error tracker, so a project left without billing or a blocked key shows there
// rather than only as a line on the person's screen.
import type { ErrorSite } from "../errors/options.ts";
import { reportError } from "../errors/reporting.ts";
import type { PhoneCall, PhoneFailure } from "./phone-check.ts";

const SITES: Readonly<Record<PhoneCall, ErrorSite>> = {
  site_key: "auth.phone.site_key",
  send: "auth.phone.send",
  confirm: "auth.phone.confirm",
};

/** Google's failed answer, as an error with no message whose `code` is Google's, which the event's `error_code` tag carries. */
export class PhoneCheckError extends Error {
  readonly code: string | undefined;

  constructor(code: string | undefined) {
    super();
    this.name = "PhoneCheckError";
    this.code = code;
  }
}

/** Sends a content-free event for the failure: the call, Google's code and the HTTP status. */
export function reportPhoneFailure(failure: PhoneFailure): void {
  reportError(new PhoneCheckError(failure.code), SITES[failure.call], { httpStatus: failure.status });
}
