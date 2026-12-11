// The key-release Worker's lines for Workers Logs: an event name and primitive fields (a route, a status, a code, a count), never an intent, a key object, a
// receipt, a head or an account (key release spec, rule 26).

export type LogEvent =
  | "binding"
  /** One try at, or a change of, the Locked folder's password: the outcome and the count of wrong tries, never a key, a verifier or an account. */
  | "keyrelease.lock_pw"
  /** The backend did not take a receipt it was handed (a failure, a timeout, a pause): the release is not answered, and the next request hands the receipt over again. */
  | "keyrelease.release_unlogged"
  /** The backend refused a receipt (a 4xx that asking again does not change: `receipt_refused`, a full log): the person's releases stop until someone acts. For an alert. */
  | "keyrelease.release_refused";

export type LogFields = Readonly<Record<string, string | number | boolean | undefined>>;

export function logEvent(event: LogEvent, fields: LogFields): void {
  const line = JSON.stringify({ event, ...fields });
  if (event === "keyrelease.release_refused") {
    // biome-ignore lint/suspicious/noConsole: Workers Logs collect console output, and the error level is what an alert on a refusal filters.
    console.error(line);
  } else {
    // biome-ignore lint/suspicious/noConsole: Workers Logs collect console output, and this is the Worker's content-free line.
    console.log(line);
  }
}
