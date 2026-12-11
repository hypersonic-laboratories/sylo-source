import { useEffect, useMemo, useState } from "react";
import { announce } from "./announce.ts";
import { type Copier, type CopyPhase, createCopier, tapToCopyWord } from "./copy-feedback.ts";
// biome-ignore lint/correctness/useImportExtensions: no extension, so Metro takes device-clipboard.web.ts on the web and device-clipboard.ts on a phone
import { writeDeviceClipboard } from "./device-clipboard";

/**
 * A Copy button's state: `phase` for its label (`copyLabel(phase, "Copy")`), and `copy(text)`, which writes to the device clipboard from the tap itself and
 * says "Copied" only when the write landed.
 *
 *   const { phase, copy } = useCopy();
 *   <Button label={copyLabel(phase, "Copy")} swap={copyRoom("Copy")} onPress={() => void copy(value)} />
 *
 * What happened is also said to a screen reader ("Copied", or "Tap to copy" over a refusal), here, so no Copy button has to remember to and none says it
 * twice. The label's change is drawn by ui/SwapWords (`<SwapWords words={copyLabel(phase, "Copy")} room={copyRoom("Copy")} … />`, or Button's `swap`).
 *
 * `write` is the one thing a caller may swap, for a write with more to it than the text (the Vault's secret copy: marked sensitive, cleared later). It must
 * answer like `writeDeviceClipboard` and be the same function on every render: it is read once.
 *
 * `quiet`: the screen says a write that landed in words of its own (a toast, "Code copied. Clears in 1 minute.", a live region that reads the new word),
 * so "Copied" is not said a second time here. A refusal is still said.
 */
export function useCopy(
  write: (text: string) => Promise<boolean> = writeDeviceClipboard,
  { quiet = false }: { quiet?: boolean } = {},
): { readonly phase: CopyPhase; readonly copy: Copier["copy"] } {
  const [phase, setPhase] = useState<CopyPhase>("idle");
  const copier = useMemo(
    () =>
      createCopier({
        write,
        show: setPhase,
        say: (words) => {
          if (!quiet || words === tapToCopyWord()) {
            announce(words);
          }
        },
        later: (run, ms) => {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
      }),
    [],
  );
  useEffect(() => () => copier.stop(), [copier]);
  return { phase, copy: copier.copy };
}
