// Recovery words whose wrap the backend didn't store go to our error tracker and the app's own log, so a save that fails shows there and not
// only as a line on the person's screen. The event carries the failure's code alone (`put_ark_wrap:404:no_bundle`), never the words.
import { reportError } from "../errors/reporting.ts";

/** A failed save, as an error with no message whose `code` is the request's outcome, which the event's `error_code` tag carries. */
export class WordsSaveError extends Error {
  readonly code: string;

  constructor(code: string) {
    super();
    this.name = "WordsSaveError";
    this.code = code;
  }
}

/** Sends a content-free event for a failed save: where it was caught and the failure's code. */
export function reportSaveFailure(code: string): void {
  reportError(new WordsSaveError(code), "recovery.save");
}
