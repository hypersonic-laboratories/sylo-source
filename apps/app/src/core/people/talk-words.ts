// What a phone says of its account's talk keys (./talk-keys.ts) when the person can do something about them: written on this device, never from text a
// server sent. Everything else a look comes to mends itself, and nothing is said of it.
import { t } from "@lingui/core/macro";
import type { TalkLook } from "./talk-keys.ts";

/** The sentence, and whether "Remove and lock out" is what ends it. */
export interface TalkTrouble {
  readonly line: string;
  readonly locksOut: boolean;
}

export function talkTrouble(look: TalkLook | undefined): TalkTrouble | undefined {
  switch (look?.state) {
    case "lock_out":
      // the current epoch isn't the person's, and only someone who holds the account's root key lists one (crypto objects spec, rule 371)
      return { line: t`Someone else may have your account's keys. Lock out your other devices to get new ones.`, locksOut: true };
    case "clock":
      return { line: t`This phone's date or time is wrong. Set it right to chat with people.`, locksOut: false };
    case "update":
      return { line: t`Update Sylo to chat with people.`, locksOut: false };
    case "waiting":
      // the backend's count of what an account's chain may name (backend API spec, rule 30)
      return look.why === "quota_exceeded" ? { line: t`Your account has no room for chats with people right now.`, locksOut: false } : undefined;
    default:
      return undefined;
  }
}
