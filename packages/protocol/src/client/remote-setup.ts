// Setting Remote up on a person's computer from their device (client protocol, rules 1052 and 1053, minor 236): `remote_setup` asks one linked host to look at how
// Sylo stands in the person's own Claude Code, to set it up, to take it out, or to open the program's own sign-in on that computer, and `remote_setup_result` says
// how the computer stands. The host does the work (the device-host spec, rules 106, 107, 111 and 114); the server only carries the ask and the answer.

/** The minor that added `remote_setup` and `remote_setup_result` (rules 1052 and 1053). */
export const REMOTE_SETUP_MINOR = 236;

export const REMOTE_SETUP_CLIENT_TYPES = ["remote_setup"] as const;
export const REMOTE_SETUP_SERVER_TYPES = ["remote_setup_result"] as const;

/** What a device asks a host to do (rule 1052). */
export const remoteSetupActs = ["look", "enable", "disable", "sign_in"] as const;
export type RemoteSetupAct = (typeof remoteSetupActs)[number];

/**
 * How a computer stands (rule 1053), the host's own states of the device-host spec's rules 106 and 107, `ready` last. `signed_out` is the host's word for
 * "Claude Code says it cannot run here yet": from device host 1.50 an account, an API key, a token, a gateway or a cloud provider all count as running, so the
 * word means none of them is there, and it is named for what it was first so no frame changes. `unclear` is sent by hosts before 1.50 only.
 */
export const remoteSetupStates = [
  "not_found",
  "signed_out",
  "not_set_up",
  "unclear",
  "no_server",
  "stale",
  "not_connecting",
  "failed",
  "temporary",
  "ready",
] as const;
export type RemoteSetupState = (typeof remoteSetupStates)[number];

/** The one thing a person can do about a state that is not `ready` (rule 1053): install the program, sign in to it, or set up again. */
export const remoteSetupFixes = ["get_claude", "sign_in", "set_up"] as const;
export type RemoteSetupFix = (typeof remoteSetupFixes)[number];

/** The fix of each state, as the device-host spec's rule 107 gives it. `ready` has none. */
export function remoteSetupFixOf(state: RemoteSetupState): RemoteSetupFix | undefined {
  switch (state) {
    case "ready":
      return undefined;
    case "not_found":
      return "get_claude";
    case "signed_out":
    case "unclear":
      return "sign_in";
    default:
      return "set_up";
  }
}
