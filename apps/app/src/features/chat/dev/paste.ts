/** Dev states for the paste check (/chat?paste=…): the strip over the composer, the import bubble and its undo (../paste/dev-paste.ts says what each shows). */
import { PASTE_DEV_STATES, standInPaste } from "../paste/dev-paste";
import type { DevStates, LabRoute } from "./types";

export const DEV: DevStates = Object.fromEntries(PASTE_DEV_STATES.map((name) => [`paste-${name}`, () => standInPaste(name)]));

export const LAB: LabRoute[] = [
  { href: "/chat?paste=ask", label: "paste · five facts from another app: the strip asks before they come in" },
  { href: "/chat?paste=import", label: "paste · fourteen facts: brought in, the bubble, and Not facts? Send it as a message" },
  { href: "/chat?paste=card", label: "paste · after an Import card: five facts come in without asking" },
  { href: "/chat?paste=message", label: "paste · an ordinary message is unaffected" },
  { href: "/chat?paste=list", label: "paste · a shopping list goes as the message it is" },
  {
    href: "/chat?paste=source-found",
    label: "paste · fourteen facts sent whole: Pasted, Reading…, 14 facts (source-pasting|reading|nothing|cut|failed|busy|off|large for the rest)",
  },
  { href: "/chat?paste=source-prose", label: "paste · a paragraph from another app after an Import card is imported, not sent as a message" },
  { href: "/chat?paste=other", label: "paste · an import another device made: the bubble, no undo here" },
];
