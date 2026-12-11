/** Dev states for the attachments (/chat?state=attach-…): the pretend session and what it shows are in ../attachments/dev-attach.ts. */
import { ATTACH_DEV_STATES, standInAttach } from "../attachments/dev-attach";
import type { DevStates, LabRoute } from "./types";

export const DEV: DevStates = Object.fromEntries(ATTACH_DEV_STATES.map((name) => [`attach-${name}`, () => standInAttach(name)]));

export const LAB: LabRoute[] = [
  {
    href: "/chat?state=attach-bubbles",
    label: "attachments · a conversation with pictures and files, one gone: thumbnails, grid, cards, the viewer and the reader",
  },
  { href: "/chat?state=attach-chips", label: "attachments · four chips staged: Ready, Failed with Retry, uploading at 40%, Queued" },
  { href: "/chat?state=attach-send", label: "attachments · two pictures and words staged, sent from the composer" },
  { href: "/chat?state=attach-then", label: "attachments · words sent behind pictures still going up, then all in the order written" },
  {
    href: "/chat?state=attach-waiting",
    label: "attachments · a file that never finishes: its message and the words behind it on their way, the composer free",
  },
];
