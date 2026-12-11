/**
 * Copying a number that may need the Vault's check first. A browser refuses a clipboard write that comes too long after the person's tap, and a check
 * (Touch ID, Windows Hello) takes that long: the write is then refused and the button says "Tap to copy". The number is already checked, so it is kept
 * for that line's few seconds and the next tap writes it with nothing awaited before the write, which is the tap a browser wants. A write that landed
 * keeps nothing, and neither does a number that is on the screen (it is still there for the next tap).
 */
import type { CopyPhase } from "@/core/platform/copy-feedback";

export interface CheckedCopy {
  /**
   * Writes the number: `shown` if it is on the screen, else the one a refused write kept, else what `check` brings (null when the check did not pass).
   * With a number in hand `write` is called before this function awaits anything. True only when the write landed.
   */
  copy(shown: string | null, check: () => Promise<string | null>): Promise<boolean>;
  /** Forgets a kept number: the screen is gone. */
  drop(): void;
  /** The copy button's phase changed: a kept number lives only while "Tap to copy" is showing. */
  phase(phase: CopyPhase): void;
  /** The app's state changed: a kept number is forgotten as soon as the app leaves the foreground. */
  appState(state: string): void;
}

export function createCheckedCopy(write: (text: string) => Promise<boolean>): CheckedCopy {
  let kept: string | null = null;
  return {
    async copy(shown, check) {
      const secret = shown ?? kept ?? (await check());
      if (!secret) {
        return false;
      }
      kept = null;
      const copied = await write(secret);
      kept = copied || shown ? null : secret;
      return copied;
    },
    drop() {
      kept = null;
    },
    phase(phase) {
      if (phase !== "refused") kept = null;
    },
    appState(state) {
      if (state !== "active") kept = null;
    },
  };
}
