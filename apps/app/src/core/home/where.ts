// Where the person's Sylo lives, as this device reads it from its own verified chain, never from the server's word (client protocol, rule 946;
// crypto objects spec, rule 284), and what that makes of the server's `welcome`. While the device's pinned last head names a home, only a
// relay's `welcome` naming that same computer leads anywhere, to a channel: a `welcome` with an activation key and no `home` is a Sylo
// answering in the clear where the person's chain says it lives on their computer, and is refused, with no fallback of any kind. While the
// pinned head names no home, a relay's `welcome` sends the device to read newer heads before anything else.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { WelcomeHome } from "@sylo/protocol/client/home";

/**
 * What a `welcome` leads to: the Sylo in the cloud speaking on this connection (`direct`); a channel to the computer the chain names
 * (`channel`); or a refusal, after which the device sends nothing but `ping`, reads newer heads once and connects again later:
 * `home_only` (a Sylo in the clear, or a server naming no home, while the chain names one), `other_home` (a relay naming another computer
 * than the chain's), `not_pinned` (a relay while the chain names no home).
 */
export type WelcomeVerdict =
  | { readonly kind: "direct" }
  | { readonly kind: "channel"; readonly home: WelcomeHome }
  | { readonly kind: "refused"; readonly reason: "home_only" | "other_home" | "not_pinned" };

/** The members of a `welcome` this judges. */
export interface WelcomeShape {
  readonly activationKey?: string;
  readonly home?: WelcomeHome;
}

/** What `welcome` leads to on a device whose pinned last head names `pinnedHome` as the home (null: the Sylo is in the cloud). */
export function judgeWelcome(pinnedHome: Uint8Array | null, welcome: WelcomeShape): WelcomeVerdict {
  if (pinnedHome === null) {
    return welcome.home === undefined ? { kind: "direct" } : { kind: "refused", reason: "not_pinned" };
  }
  if (welcome.home === undefined) {
    return { kind: "refused", reason: "home_only" };
  }
  return welcome.home.device === encodeBase64url(pinnedHome) ? { kind: "channel", home: welcome.home } : { kind: "refused", reason: "other_home" };
}
