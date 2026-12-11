/**
 * A layer that opens and closes with motion (the ≡ menu, the Keyboard shortcuts dialog): it stays
 * mounted through its exit, then goes. Opening and closing are things a person does (a click, a
 * key), so both run from event handlers, never from an effect.
 *
 *   const menu = useLayer(EXIT_MS);
 *   menu.open();  menu.close();          // close: `state` turns 'closing', then `shown` goes false
 *   {menu.shown ? <div data-state={menu.state}>…</div> : null}
 *
 * Reduce Motion: there's no exit to wait for, so it goes at once.
 */
import { useEffect, useRef, useState } from "react";

export type Layer = { shown: boolean; state: "open" | "closing"; open: () => void; close: () => void };

export function useLayer(exitMs: number, reduced: boolean): Layer {
  const [shown, setShown] = useState(false);
  const [state, setState] = useState<"open" | "closing">("open");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const open = () => {
    clearTimeout(timer.current);
    setState("open");
    setShown(true);
  };
  const close = () => {
    clearTimeout(timer.current);
    if (reduced) {
      setShown(false);
      return;
    }
    setState("closing");
    timer.current = setTimeout(() => setShown(false), exitMs);
  };
  return { shown, state, open, close };
}
