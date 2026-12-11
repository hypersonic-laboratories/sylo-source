// What a task says of the app it is making (client protocol, rule 172, capability `run_app`): the app's address, and the server's own words for a task that ended with none.
import type { RunApp } from "@sylo/protocol/client/frames";

/** The record id a registry id has in an app's address (`a-<id>`, apps spec rule 1), as a member; none for an id the wire cannot carry. */
export function runAppId(id: string): { readonly id?: string } {
  const record = `a-${id}`;
  return /^a-[a-z0-9][a-z0-9._-]{0,21}$/u.test(record) ? { id: record } : {};
}

/** Why a task that was making an app ended with none, in the server's words: a draft that never passed, nothing drafted, or a stop. */
export function appFailure(app: RunApp, outcome: "done" | "failed" | "stopped"): string {
  if (outcome === "stopped") {
    return "It was stopped before the app was installed";
  }
  if (outcome === "failed") {
    return "The task failed before the app was installed";
  }
  return app.id === undefined ? "No app was made" : "The draft never passed its check, so it was not installed";
}
