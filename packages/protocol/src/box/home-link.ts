// The person's own Chrome reaching a Sylo that lives on their computer (the client protocol, rules 998 and 999): what the extension says inside
// its home channel, and what each way a channel ends asks of it. On a home account the edge's answer to the extension's connection is a relay's
// (`sylo`), not a Sylo's own (`sylo.host.chrome`); the extension then opens a home channel as a companion does, proves it with its session key
// under its hands grant, and inside it sends the `hello` that carries the grant, then the `box_admit` that names it, with no proof and no
// welcome before it: the channel's proof is the proof. After `box_admitted`, the link's frames go as they go to the edge in the cloud.
//
// This file only spells frames and reads words: the channel's handshake, its proof and its sealing are the crypto core's, and nothing here
// holds a key, a grant's bytes beyond the frame it builds, or logs anything.

/** What the edge answers a Chrome's connection that a Sylo in the cloud takes as its box, and what a relay answers instead (rule 998). */
export const CLOUD_LINK_PROTOCOL = "sylo.host.chrome";
export const RELAY_LINK_PROTOCOL = "sylo";

/** Where a Chrome's connection reached, from the subprotocol the edge answered it with: a Sylo in the cloud, a relay, or neither. */
export function linkReached(protocol: string): "cloud" | "relay" | undefined {
  if (protocol === CLOUD_LINK_PROTOCOL) {
    return "cloud";
  }
  return protocol === RELAY_LINK_PROTOCOL ? "relay" : undefined;
}

/**
 * What the extension does once a Sylo answered on its connection, given where its own pinned chain says the Sylo lives (rule 998, as rule 946
 * has a device do): a Sylo in the cloud while the chain names a home is refused (`home_only`), never driven by; a relay while it names none
 * sends it to read newer heads first.
 */
export function linkWhere(reached: "cloud" | "relay", pinnedHome: boolean): "go" | "home_only" | "read_heads" {
  if (reached === "cloud") {
    return pinnedHome ? "home_only" : "go";
  }
  return pinnedHome ? "go" : "read_heads";
}

/** The reason a channel ends with when the Chrome's hands grant is over (rule 999). */
export const GRANT_ENDED = "grant_ended";

/**
 * What a channel's end asks of the Chrome (rules 949 and 999): `forget` its link, as on `box_end`, for `grant_ended`; `read_heads` for
 * `refused`, opening a new channel only once its chain changed; `now`, a new channel at once with the newest ticket, for `restarting` and
 * `home_restarted`; anything else, a reason it doesn't know among them, `later`, as after a failed connection.
 */
export function afterChannelEnd(reason: string): "forget" | "read_heads" | "now" | "later" {
  switch (reason) {
    case GRANT_ENDED:
      return "forget";
    case "refused":
      return "read_heads";
    case "restarting":
    case "home_restarted":
      return "now";
    default:
      return "later";
  }
}

/** The inner `hello` that opens the Chrome's channel: its grant, the hands intent's bytes in base64url, and nothing of a session (rule 998). */
export function channelHello(input: { readonly grant: string; readonly minor: number; readonly client: string }): string {
  return JSON.stringify({ v: 1, type: "hello", minor: input.minor, afterSeq: 0, client: input.client, grant: input.grant });
}

/**
 * The `box_admit` that follows the `hello` inside the channel (rule 998): `hostId`, the hands grant's id in base64url, the worker's `start`,
 * and what the extension would say of itself to an edge whose welcome read it all (`machine`, `views`, `windows`, `calls`); never a secret,
 * a grant or a proof, which the computer refuses there.
 */
export function channelAdmit(input: {
  readonly hostId: string;
  readonly start: string;
  readonly machine?: string | undefined;
  readonly views?: readonly string[] | undefined;
  readonly windows?: readonly string[] | undefined;
  readonly calls?: true | undefined;
}): string {
  return JSON.stringify({
    v: 1,
    type: "box_admit",
    hostId: input.hostId,
    start: input.start,
    ...(input.machine === undefined ? {} : { machine: input.machine }),
    ...(input.views === undefined ? {} : { views: input.views }),
    ...(input.windows === undefined ? {} : { windows: input.windows }),
    ...(input.calls === true ? { calls: true } : {}),
  });
}
