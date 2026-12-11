// The arrow's lift on a send, ended by the clock: a send that changes nothing (words held, a failed chip) must not leave the arrow away.
// `lift()` starts it (a second press starts it over); `lifted` is true until it is over in the current mode (see ./slot-look.ts).
import { useEffect, useRef, useState } from "react";

import type { Mode } from "./composer-rules";
import { liftLeft } from "./slot-look";

export function useLift(mode: Mode, reduced: boolean) {
  const [lifted, setLifted] = useState(false);
  // each press counts, so a press during a lift runs the effect again and restarts the clock
  const [presses, setPresses] = useState(0);
  const pressedAt = useRef(0);

  const lift = () => {
    // Reduce Motion keeps the arrow drawn (nothing flies), so there is no lift to end
    if (reduced) return;
    pressedAt.current = Date.now();
    setLifted(true);
    setPresses((n) => n + 1);
  };

  useEffect(() => {
    if (!lifted) return;
    // the mode may change while the lift runs (the words are gone, then stop, then new words): what is left of it is worked out again each time
    const t = setTimeout(() => setLifted(false), liftLeft(mode, Date.now() - pressedAt.current));
    return () => clearTimeout(t);
  }, [lifted, mode, presses]);

  return { lifted, lift };
}
