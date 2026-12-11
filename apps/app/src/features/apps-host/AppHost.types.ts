import type { StyleProp, ViewStyle } from "react-native";

import type { BridgeHandler } from "./bridge";
import type { VerifiedBundle } from "./bundle";

export type AppHostProps = {
  /**
   * The app: a verified bundle (./bundle.ts), the code with the review that vouches for that code, made by the verified Hub reader or the dev probe and by nothing else. There is
   * no separate `html` or `reviewed`, so a review cannot be paired with other code. iOS runs any app it holds (WebKit can turn WebRTC off); Android and the web run only a
   * reviewed one and show one plain line otherwise; the bundle also holds the app's manifest (the tables and capabilities its calls may use), so no other entry's can be paired with it; a value this build did not make (a cast, an `any`) is refused at run time on every host. A new bundle loads a new document.
   */
  app: VerifiedBundle;
  /** What each allowed call does; a call with no handler is answered "unavailable". */
  handlers: Readonly<Record<string, BridgeHandler>>;
  /** What VoiceOver and TalkBack call the app. */
  title: string;
  /**
   * The app tried something its frame's policy refused (a navigation, say; the directive's name), told once per load. The frame the policy stops is left blank,
   * so a screen that holds an app uses this to say so and offer to reload it (a new bundle, or a key on the host, loads it afresh).
   */
  onBlocked?: (directive: string) => void;
  /** A new value draws the app again from its start (its data changed from outside). */
  reloadKey?: number;
  style?: StyleProp<ViewStyle>;
};
