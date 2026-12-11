// What a Copy button says, whatever the button. Every write to the device clipboard in the app goes through `writeDeviceClipboard` (device-clipboard), which says
// whether the text landed; this is the one place that turns that answer into words: "Copied" only over a write that really succeeded, "Tap to copy" over one the
// device refused (a web page writes the clipboard only in answer to the person's own tap), and the button as it was otherwise. The write is the first thing the
// copy does, so it starts inside the tap that asked for it. A second tap on "Tap to copy" is a new tap and writes again.
import { t } from "@lingui/core/macro";

export type CopyPhase = "idle" | "copied" | "refused";

/** The two words, so no screen words them its own way. */
export const copiedWord = (): string => t`Copied`;
export const tapToCopyWord = (): string => t`Tap to copy`;

/** How long each word stays: "Copied" is a confirmation, "Tap to copy" waits for a tap. */
export const COPY_PHASE_MS: Readonly<Record<Exclude<CopyPhase, "idle">, number>> = { copied: 2000, refused: 10_000 };

/** Every word a Copy button whose resting word is `idle` may show: ui/SwapWords holds the widest one's width, so the button never twitches. */
export function copyRoom(idle: string): readonly string[] {
  return [idle, copiedWord(), tapToCopyWord()];
}

/** The label for a button whose resting word is `idle` ("Copy", "Copy command"). */
export function copyLabel(phase: CopyPhase, idle: string): string {
  if (phase === "copied") {
    return copiedWord();
  }
  return phase === "refused" ? tapToCopyWord() : idle;
}

/**
 * The accessible name of a Copy button, which follows the word it shows: "Copy the code" at rest, "Copied the code" after a write that landed, "Tap to copy the code"
 * while the device's refusal waits for a tap. A screen reader reads the name, not the drawn word, so a name that stayed "Copy the code" under a button that says
 * "Tap to copy" told it nothing. `subject` is what is copied, as the name's last words ("number", "the example.com code").
 */
export function copyName(phase: CopyPhase, subject: string): string {
  if (phase === "copied") {
    return t`Copied ${subject}`;
  }
  return phase === "refused" ? t`Tap to copy ${subject}` : t`Copy ${subject}`;
}

export interface CopierPorts {
  /** `writeDeviceClipboard`: true only when the text landed. */
  write(text: string): Promise<boolean>;
  /** The phase to show now. */
  show(phase: CopyPhase): void;
  /**
   * Says words to a screen reader (`announce`): "Copied" over a write that landed, "Tap to copy" over a refused one, here, once, whatever the screen.
   * A button that changes only its word is a change nothing speaks, so no screen has to remember to say it (and none says it twice).
   */
  say?(words: string): void;
  /** `setTimeout`, replaceable in a test; returns the way to cancel. */
  later(run: () => void, ms: number): () => void;
}

export interface Copier {
  /** Writes `text` (starting in this very call, so inside the tap) and shows what happened; resolves true only when it landed. */
  copy(text: string): Promise<boolean>;
  /** The screen is gone: a write still under way shows nothing, and no timer is left. */
  stop(): void;
}

export function createCopier(ports: CopierPorts): Copier {
  let latest = 0;
  let cancel: (() => void) | undefined;
  return {
    async copy(text) {
      const mine = ++latest;
      const written = await ports.write(text).then(
        (done) => done === true,
        () => false,
      );
      if (mine !== latest) {
        return written;
      }
      cancel?.();
      const phase: CopyPhase = written ? "copied" : "refused";
      ports.show(phase);
      ports.say?.(written ? copiedWord() : tapToCopyWord());
      cancel = ports.later(() => ports.show("idle"), COPY_PHASE_MS[phase]);
      return written;
    },
    stop() {
      latest += 1;
      cancel?.();
    },
  };
}
