import type { ReactNode, Ref } from "react";

import type { ViewStyleProp } from "../design/styles";

export type DissolveProps = {
  /** The words (or anything drawn) that go. */
  children: ReactNode;
  /** Get ready to play (a hold has begun): the snapshot is taken now, so `play` starts at once. */
  prepare?: boolean;
  /** Once they have gone (`DUST_MS` after `play()`, or the plain fade's end). */
  onDone?: () => void;
  /** Seeds the dust, so the same words always come apart the same way (`dustSeed(text)`). */
  seed?: number;
  /** Reduce Motion: no dust and no travel, the children fade where they are. */
  reduced?: boolean;
  style?: ViewStyleProp;
  /** `play()`: the children come apart, once, and stay gone. Called from the act itself, so no render stands between it and the dust. */
  ref?: Ref<DissolveHandle>;
};

export type DissolveHandle = { play: () => void };
