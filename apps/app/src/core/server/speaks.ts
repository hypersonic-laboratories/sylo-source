// Whether this app and a server speak to each other: one line of words for each way a check of the server can end short of "this is it", so the
// screens say one thing for one cause. What a proof states is the core's; this file only sorts the outcome it gave.
import { API_MAJOR } from "@sylo/protocol/api/routes";
import type { ProvenServer } from "./core.ts";
import type { GateOutcome } from "./gate.ts";

/** Why a server can't be used from here, as the screens word it. */
export type ServerProblem =
  /** Nothing answered at the address, or it redirected. */
  | "unreachable"
  /** The server answered that it is taking too many requests (429): it says nothing of whose server it is, and is asked again later. */
  | "busy"
  /** Something answered, but not as a Sylo server: no proof, or one the core refused for what it is. */
  | "not_a_server"
  /** The server needs something this app doesn't have: a critical extension it doesn't know, or a newer backend API. */
  | "newer_app"
  /** The server's backend API is older than this app speaks. */
  | "newer_server"
  /** The server checks under another environment than this build. */
  | "other_apps"
  /** The pinned key signed for another origin: the server says it is elsewhere now. */
  | "moved"
  /** Another key answered at the address: the stop screen. */
  | "changed"
  /** This device's crypto core can't check a server. */
  | "no_core";

/** The problem an outcome is, or undefined for a proof that passed and a server this app speaks to. */
export function problemOf(outcome: GateOutcome): ServerProblem | undefined {
  if (outcome.ok) {
    return apiProblem(outcome.server);
  }
  switch (outcome.code) {
    case "unreachable":
      return "unreachable";
    case "busy":
      return "busy";
    case "invalid_address":
      return "not_a_server";
    case "unknown_critical_extension":
      return "newer_app";
    case "wrong_env":
      return "other_apps";
    case "wrong_origin":
      return "moved";
    case "server_changed":
      return "changed";
    case "no_core":
      return "no_core";
    case "addresses_moved":
      return apiProblem(outcome.server);
    default:
      // a body that is no proof, a bad signature, an unknown key, a nonce or a use not asked for: the same words, never a new fingerprint
      return "not_a_server";
  }
}

/** A server whose backend API's major is another than this app's: newer needs a newer app, older needs updating. */
export function apiProblem(server: Pick<ProvenServer, "apiVersion">): "newer_app" | "newer_server" | undefined {
  const major = Number(server.apiVersion.split(".")[0]);
  if (!Number.isInteger(major)) {
    return "newer_server";
  }
  if (major > API_MAJOR) {
    return "newer_app";
  }
  return major < API_MAJOR ? "newer_server" : undefined;
}
