/**
 * Dev states for the receipts under a reply (/chat?state=noted…): the designed capsule on what a signed-in person's Sylo noted,
 * changed or forgot, on a pretend session (../noted/dev-receipts.ts says what each shows). The sample chat's own receipt is
 * `remember` (app/(app)/chat).
 */
import { RECEIPTS_DEV_STATES, standInReceipts } from "../noted/dev-receipts";
import type { DevStates, LabRoute } from "./types";

export const DEV: DevStates = Object.fromEntries(RECEIPTS_DEV_STATES.map((name) => [name, () => standInReceipts(name)]));

export const LAB: LabRoute[] = [
  { href: "/chat?state=noted", label: "noted · your Sylo remembered something about someone (Remove)" },
  { href: "/chat?state=noted-changed", label: "noted · it corrected a note about someone (Undo)" },
  { href: "/chat?state=noted-forgot", label: "noted · it forgot a note (Put back); its subject's page went with it" },
  { href: "/chat?state=noted-forgot-shared", label: "noted · it forgot a note whose subject another note still names" },
  { href: "/chat?state=noted-filed", label: "noted · it filed a note under someone (Undo)" },
  { href: "/chat?state=noted-refiled", label: "noted · it moved a note from one subject to another (Undo)" },
  { href: "/chat?state=noted-five", label: "noted · five changes in one reply, one long" },
  { href: "/chat?state=noted-sensitive", label: "noted · it remembered a sensitive fact (hidden, Show)" },
  { href: "/chat?state=noted-alone", label: "noted · a turn that wrote nothing" },
  { href: "/chat?state=noted-slow", label: "noted · slow answers" },
  { href: "/chat?state=noted-silent", label: "noted · never answered" },
  { href: "/chat?state=noted-refuses", label: "noted · turned down for now" },
  { href: "/chat?state=noted-moved", label: "noted · the note changed meanwhile" },
  { href: "/chat?state=noted-offline", label: "noted · the connection drops" },
  { href: "/chat?state=noted-quiet", label: "noted · not told when it remembers: only what it changed and forgot shows" },
];
