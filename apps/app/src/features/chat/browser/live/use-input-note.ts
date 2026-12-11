import { useEffect, useState } from "react";

import type { ViewState } from "../../../../core/browser/views";

import { INPUT_NOTE_MS, inputWords } from "./waiting";

/**
 * The words for the person's last input when it did not land (`inputWords`), for `INPUT_NOTE_MS` after Chrome's answer (or its silence), and none after it or once a later
 * input lands. Each answer is its own event (`input.n`), so a second input that fails the same way says it again.
 */
export function useInputNote(input: ViewState["input"]): string | undefined {
  const [shown, setShown] = useState<number | undefined>(undefined);
  const n = input?.n;
  const words = inputWords(input);
  useEffect(() => {
    if (n === undefined || words === undefined) {
      setShown(undefined);
      return undefined;
    }
    setShown(n);
    const timer = setTimeout(() => setShown(undefined), INPUT_NOTE_MS);
    return () => clearTimeout(timer);
  }, [n, words]);
  return shown !== undefined && shown === n ? words : undefined;
}
