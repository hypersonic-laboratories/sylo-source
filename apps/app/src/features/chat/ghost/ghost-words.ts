/** What a ghost chat says, in one place so the copy lint and the translations read it once. */
import { t } from "@lingui/core/macro";

export const GHOST_WORDS = {
  title: () => t`Temporary chat`,
  introLine: () => t`Your Sylo won't keep this chat.`,
  personalized: () => t`Personalized`,
  unpersonalized: () => t`Unpersonalized`,
  settings: () => t`Temporary chat settings`,
  personalizedHint: () => t`Your Sylo can use your memory and notes`,
  unpersonalizedHint: () => t`Your Sylo ignores your memory and notes`,
  done: () => t`Done`,
  change: () => t`Change how personal this chat is`,
  line: () => t`Not saved. Gone when you switch chats or quit Sylo.`,
  failed: () => t`Couldn't answer just now.`,
  gone: () => t`That reply is gone.`,
  again: () => t`Send again`,
  noFiles: () => t`Pictures and files aren't in a temporary chat.`,
  make: () => t`Temporary chat`,
  makeHint: () => t`Opens a chat that is not saved. It can only be chosen before the first message.`,
};
