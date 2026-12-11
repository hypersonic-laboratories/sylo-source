import { useShell } from "@/nav/accessory/store";

import { whenChatIsUp } from "./chat-up";

/** Asks Chat's composer to take focus once Chat is on screen, cold or not (a signed-in build's starters and the sample's hand-offs alike). */
export function focusComposerOnChat() {
  whenChatIsUp(useShell, () => useShell.setState((s) => ({ composerFocus: s.composerFocus + 1 })));
}
