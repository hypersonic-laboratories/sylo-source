/**
 * The Remote journal switch ("Journal, add a line", client protocol rule 1076): whether a coding session on the person's computers is added to their Journal when
 * it ends. It is kept on the account by your Sylo, which enforces it (and tells each computer), so every device shows the same and a device that is off never
 * sends a word. This device's own copy (./settings.ts, `journalWrite`) follows the account's.
 *
 *   useRemoteJournalSync()   mounted once, in the sidebar's Remote section
 *   setRemoteJournal(chat, false)
 */
import { useEffect } from "react";

import type { ChatStore } from "@/core/chat/store";
import { usePrefsView } from "@/core/chat/use-chat";
import { useSession } from "@/session/session";

import { setSwitch, useCodeSettings } from "./settings";

/** What a device does about the switch, given what the account holds (`held`), what this device shows including its own unsent change (`shown`) and its own copy. */
export function journalStep(held: boolean | undefined | "unknown", shown: boolean | undefined, local: boolean): { push?: boolean; adopt?: boolean } {
  if (held === "unknown") {
    return {};
  }
  if (shown !== undefined) {
    return shown === local ? {} : { adopt: shown };
  }
  return { push: local };
}

/** The person's change of the switch: this device's copy and the account's. */
export function setRemoteJournal(chat: ChatStore | undefined, on: boolean): void {
  setSwitch("journalWrite", on);
  if (chat !== undefined && !chat.getSnapshot().isCompanion && chat.takesRemoteJournal) {
    chat.setPrefs({ remoteJournal: on });
  }
}

/**
 * Keeps this device's copy and the account's the same. An account that has no word yet takes this device's (on, until the person turns it off), which is what
 * lets their Sylo write the Journal at all: it writes nothing for a session while it does not know the switch. One that has a word is followed.
 */
export function useRemoteJournalSync(): void {
  const chat = useSession((s) => s.chat);
  const { shown, held } = usePrefsView(chat);
  const local = useCodeSettings((s) => s.journalWrite);
  const able = chat !== undefined && chat.getSnapshot().isCompanion !== true && chat.takesRemoteJournal;
  const step = able ? journalStep(held === undefined ? "unknown" : held.remoteJournal, shown?.remoteJournal, local) : {};
  useEffect(() => {
    if (step.push !== undefined) {
      chat?.setPrefs({ remoteJournal: step.push });
    } else if (step.adopt !== undefined) {
      setSwitch("journalWrite", step.adopt);
    }
  }, [chat, step.push, step.adopt]);
}
