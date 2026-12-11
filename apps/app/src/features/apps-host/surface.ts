/**
 * Where an app may run, one rule for every host (the views are ./AppHost.tsx, for iOS and Android, and ./AppHost.web.tsx).
 *
 * The rule follows the engine the view is made of, not the kind of device. WebRTC reaches a host over UDP past every policy and every network switch a script or a
 * proxy can set, and it carries a whole connection: a data channel to an address the app chooses (a DTLS and SCTP session needs no server of ours), and a name in
 * the STUN lookup that can hold anything the app has. So an engine may run any app only when it can turn WebRTC off:
 * - `ios`: WebKit has a preference for it (`peerConnectionEnabled`, set by the react-native-webview patch together with a block-all content rule list), so
 *   `RTCPeerConnection` does not exist in any realm and no load leaves; any app may run.
 * - `android`: System WebView has no switch for WebRTC and no setting for how it uses the network, and a script cannot be made to run before the first one a new
 *   frame can have, so the UDP channel stays open (measured: `RTCPeerConnection` exists in a fresh realm). The patch still refuses every URL load and every TCP
 *   connection (`blockNetwork`), and that is defence in depth here, not the boundary.
 * - `web` (and the desktop app, which runs the web build): a browser has none of these switches either.
 * Where the engine cannot close the channel, the only thing between an app and the person's data is that a person at Sylo read its code. The Hub entry says so with one
 * member, `reviewed`, the day that was done (hub spec rule 17). An app without it (one made on the person's own Sylo, an entry no one has read) is not run there, and
 * the host says where it opens. The host never takes that day on its own: it reads it from the verified bundle it is given (./bundle.ts), which holds the code the day
 * vouches for, so a day cannot be lent to other code. Revisit when Android has an engine that can switch WebRTC off.
 */

import { t } from "@lingui/core/macro";
import { RELEASE } from "@/release";

/** The engine a view is made of: WebKit (iOS), System WebView (Android) or a browser (the web, and the desktop app). */
export type Surface = "ios" | "android" | "web";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** Whether `reviewed` is a day: the one flag every host reads, from a verified bundle's review (./bundle.ts). */
export const isReviewed = (reviewed: unknown): boolean => typeof reviewed === "string" && DAY.test(reviewed);

/** Where a bundle's bytes came from: the Hub's signed index, the person's own Sylo (the pod's registry), or the dev probe. */
export type Provenance = "hub" | "pod" | "dev";

/**
 * Whether an app with this `reviewed` and provenance runs in a view of this surface: any app on WebKit; elsewhere one a person at Sylo read, or a bundle of the person's own pod
 * while the pod-bundles build flag is on (their own Sylo made or fetched it and they were shown what it may use before it loaded). A Hub app no one read never runs there.
 */
export const mayRun = (surface: Surface, reviewed: unknown, provenance?: Provenance, podOn: boolean = RELEASE.podBundles): boolean =>
  surface === "ios" || isReviewed(reviewed) || (provenance === "pod" && podOn);

/** What a host shows in place of an app it will not run: one plain line. */
export const opensOnIphone = (): string => t`This app opens in the Sylo app on iPhone for now.`;

/** What a host shows when its engine could not hold the network shut for a view it made (a WebView without the proxy override, a WebKit that no longer turns WebRTC off). */
export const cantOpenHere = (): string => t`This app can't open on this device for now.`;

/**
 * The description of the error event the patched react-native-webview sends (`onError`, code -1) when a view that asked for `blockNetwork` will not load a page: Android
 * without the proxy override, iOS when WebKit did not turn WebRTC off. The patch (patches/react-native-webview@13.16.1.patch) says the same word on both platforms.
 */
export const BLOCK_NETWORK_REFUSED = "im.sylo.block-network-unavailable";

/** Whether a WebView error event is that refusal and not an ordinary load error. */
export const isBlockNetworkRefusal = (event: { code?: unknown; description?: unknown }): boolean =>
  event.code === -1 && event.description === BLOCK_NETWORK_REFUSED;
