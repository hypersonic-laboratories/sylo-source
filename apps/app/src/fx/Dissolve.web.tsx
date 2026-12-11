/**
 * Dissolve (web twin): the browser has the blur the phones don't, so the words go soft, lift a little towards the trailing side and fade,
 * on the compositor (filter, transform and opacity only). Same props and timing as the native dust; Reduce Motion fades in place.
 */
import { useEffect, useImperativeHandle, useRef, useState } from "react";
import { View } from "react-native";

import { cssEase, duration, ms } from "../design/motion";
import type { Style } from "../design/styles";
import type { DissolveProps } from "./Dissolve.types";
import { DUST_MS } from "./dust";

export function Dissolve({ children, onDone, reduced = false, style, ref }: DissolveProps) {
  const [play, setPlay] = useState(false);
  useImperativeHandle(ref, () => ({ play: () => setPlay(true) }));
  const done = useRef(onDone);
  done.current = onDone;
  const length = reduced ? duration.fast : DUST_MS;
  useEffect(() => {
    if (!play) return;
    const t = setTimeout(() => done.current?.(), ms(length));
    return () => clearTimeout(t);
  }, [play, length]);
  const gone = (reduced ? { opacity: 0 } : { opacity: 0, filter: "blur(8px)", transform: [{ translateX: 10 }, { translateY: -12 }, { scale: 1.02 }] }) as Style;
  const motion = {
    transitionProperty: "opacity, filter, transform",
    transitionDuration: ms(length),
    transitionTimingFunction: cssEase.out,
  } as unknown as Style;
  return <View style={[style, motion, play ? gone : null]}>{children}</View>;
}
