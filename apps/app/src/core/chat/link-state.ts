// The one word for whether the phone reaches its Sylo. The connection knows (./connection.ts: the edge's health check, the platform's network
// events, the open socket's own liveness, the attempts), the chat's snapshot carries what it said, and this turns that into the five states every
// screen reads: the bar over the thread, the foot of a message on its way, the hedgehog's Offline. Nothing else decides it, so they never disagree.
import type { ConnectionStatus } from "./connection.ts";

/**
 * - `online`: the socket is open and the link is up.
 * - `connecting`: not open, but nothing is wrong yet: the first attempts, a restart's quick reconnect, the app just back in front.
 * - `offline`: the phone has no path to the edge (no network, or the edge's health check goes unanswered). Said at once; clears at once.
 * - `unreachable`: the network is there and the edge answers, but your Sylo has not come to the socket after several attempts.
 * - `blocked`: the connection can't open until the person acts (signed out, the app needs updating). Those have their own words elsewhere.
 */
export type LinkState = "online" | "connecting" | "offline" | "unreachable" | "blocked";

export interface LinkFacts {
  readonly isOpen: boolean;
  readonly status: ConnectionStatus;
  /** The connection's word that the phone can't reach its Sylo, whatever it is doing. */
  readonly isLinkDown?: true;
}

/** A restart's quick reconnect (one retry, then connecting again) is not yet an outage: these are the attempts after which it is one. */
const RETRIES_BEFORE_UNREACHABLE = 2;
const CONNECTS_BEFORE_UNREACHABLE = 3;

export function linkStateOf(facts: LinkFacts): LinkState {
  const status = facts.status;
  if (status.kind === "no_credentials" || status.kind === "wrong_protocol") {
    return "blocked";
  }
  if (facts.isLinkDown === true) {
    return status.kind === "stopped" ? "connecting" : "offline";
  }
  if (facts.isOpen) {
    return "online";
  }
  switch (status.kind) {
    case "retrying":
      return status.attempt >= RETRIES_BEFORE_UNREACHABLE ? "unreachable" : "connecting";
    case "connecting":
      return status.attempt >= CONNECTS_BEFORE_UNREACHABLE ? "unreachable" : "connecting";
    default:
      return "connecting";
  }
}

/** Whether the phone can't get a message to its Sylo right now, for want of a connection: what the bar says and a message waits on. */
export function isAway(state: LinkState): state is "offline" | "unreachable" {
  return state === "offline" || state === "unreachable";
}
