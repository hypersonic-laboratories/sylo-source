import { t } from "@lingui/core/macro";
// Copying a message's words, and what the person is told. "Copied" is said only over a write the device took; a refusal (a web page writes the clipboard only
// in answer to a tap) says so, and offers "Tap to copy", which writes again inside that new tap. The ports are the screen's (MessageMenu), so this runs in a test.
import { tapToCopyWord } from "../../core/platform/copy-feedback.ts";

/** The note under the chat: its words, and the words a "Tap to copy" on it would write (null when it offers none). */
export interface ChatNote {
  readonly words: string;
  readonly again: string | null;
}

export interface CopyMessagePorts {
  /** `writeDeviceClipboard`. */
  write(text: string): Promise<boolean>;
  /** VoiceOver and TalkBack. */
  announce(words: string): void;
  /** The note under the chat. */
  say(note: ChatNote): void;
  /** The web has no haptic or announcement, so it shows "Copied"; a phone's own system says it. */
  isWeb: boolean;
}

export const COULDNT_COPY_YET = (): string => t`Couldn’t copy yet`;
export const COULDNT_COPY = (): string => t`Couldn’t copy. Use Select instead.`;

/**
 * Writes `words` to the clipboard from the tap that asked (nothing awaited before it) and tells the person what happened. `again` is the second try, from the
 * "Tap to copy" they were offered: a refusal then is final, and says where else to go.
 */
export async function copyMessageWords(words: string, ports: CopyMessagePorts, again = false): Promise<boolean> {
  const landed = await ports.write(words).then(
    (done) => done === true,
    () => false,
  );
  if (landed) {
    ports.announce(t`Copied`);
    if (ports.isWeb) ports.say({ words: t`Copied`, again: null });
    return true;
  }
  ports.announce(again ? COULDNT_COPY() : tapToCopyWord());
  ports.say(again ? { words: COULDNT_COPY(), again: null } : { words: COULDNT_COPY_YET(), again: words });
  return false;
}
