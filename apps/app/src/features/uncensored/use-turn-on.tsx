/**
 * Turning Uncensored on from wherever the person chooses it (Settings, a new chat): when the acceptance is not current the click-through opens first, Continue records it
 * and the switch follows; a current one only switches. `sheet` is what the caller draws beside its own screen, and `turnOn` resolves true once the mode is on.
 */
import { useCallback, useRef, useState } from "react";
import { ClickThrough } from "./ClickThrough";
import { useUncensored } from "./use-uncensored";

export function useTurnOn(): { readonly turnOn: () => Promise<boolean>; readonly sheet: React.ReactNode } {
  const u = useUncensored();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(false);
  const waiting = useRef<((on: boolean) => void) | undefined>(undefined);
  const finish = useCallback((on: boolean) => {
    setOpen(false);
    setBusy(false);
    setProblem(false);
    waiting.current?.(on);
    waiting.current = undefined;
  }, []);
  const turnOn = useCallback(async (): Promise<boolean> => {
    if (!u.offered) return false;
    if (u.on) return true;
    if (u.current) return (await u.setOn(true)).ok;
    return new Promise<boolean>((resolve) => {
      waiting.current = resolve;
      setOpen(true);
    });
  }, [u]);
  const onContinue = useCallback(async () => {
    setBusy(true);
    setProblem(false);
    const accepted = await u.accept();
    const switched = accepted.ok ? await u.setOn(true) : accepted;
    if (switched.ok) {
      finish(true);
      return;
    }
    setBusy(false);
    setProblem(true);
  }, [u, finish]);
  const sheet = open ? <ClickThrough onContinue={() => void onContinue()} onLater={() => finish(false)} busy={busy} problem={problem} /> : null;
  return { turnOn, sheet };
}
