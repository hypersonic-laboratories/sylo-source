/** What Uncensored mode says in the app: the click-through (the words counsel read), the Settings row and the new chat's choice. Getters, so each reads the language when a screen draws it. */
import { t } from "@lingui/core/macro";

export const UNCENSORED_WORDS = {
  get title() {
    return t`Uncensored mode`;
  },
  get advanced() {
    return t`Advanced`;
  },
  get sheetTitle() {
    return t`Uncensored mode`;
  },
  get intro() {
    return t`Uncensored answers without the usual limits. It can be explicit, wrong or harmful.`;
  },
  get adults() {
    return t`It is for adults only.`;
  },
  get responsible() {
    return t`You are responsible for what you ask, what it writes, and what you do with it, including what your Sylo does there, even if it misreads you.`;
  },
  get minors() {
    return t`Sexual content involving minors is banned. We report it where the law requires and close the account for good.`;
  },
  get staff() {
    return t`Our staff don’t read your chats, so we can’t check or undo anything for you.`;
  },
  /** The checkbox's words, in the pieces the links split them at. */
  get agreeLead() {
    return t`I’m 18 or older. I accept the `;
  },
  get terms() {
    return t`Terms of Use`;
  },
  get agreeMiddle() {
    return t`, including the sections on `;
  },
  get section() {
    return t`Uncensored mode`;
  },
  get agreeTail() {
    return t`, limits of liability, claims others bring, and disputes.`;
  },
  /** What a screen reader says of the checkbox, whole. */
  get agreeSpoken() {
    return t`I’m 18 or older. I accept the Terms of Use, including the sections on Uncensored mode, limits of liability, claims others bring, and disputes.`;
  },
  get continue() {
    return t`Continue`;
  },
  get notNow() {
    return t`Not now`;
  },
  get settingLine() {
    return t`For adults. Fewer limits on what your Sylo says.`;
  },
  get startChat() {
    return t`Uncensored chat`;
  },
  get startChatHint() {
    return t`Makes this new chat an Uncensored chat. It can only be chosen before the first message.`;
  },
  get settingNeedsTerms() {
    return t`Turning it on asks you to accept the Terms first.`;
  },
  get couldNot() {
    return t`That didn’t save. Try again in a moment.`;
  },
  /** The header toggle's name. */
  get toggle() {
    return t`Uncensored mode`;
  },
  get chatLabel() {
    return t`Uncensored`;
  },
  get chatChoice() {
    return t`Uncensored chat`;
  },
  /** A started chat's locked toggle, pressed or read by a screen reader: the choice was set when the chat started. */
  get lockedOn() {
    return t`Set for this chat: it stays Uncensored.`;
  },
  get lockedOff() {
    return t`Set for this chat. A new side chat can be Uncensored.`;
  },
};
