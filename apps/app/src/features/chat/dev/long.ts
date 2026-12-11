/** Dev states for a very long conversation (/chat?state=long-history…): the pretend Sylo is in ./long-history.ts. */
import { LONG_DEV_STATES, standInLong } from "./long-history";
import type { DevStates, LabRoute } from "./types";

// `?size=`, `?delay=`, `?keep=` and `?same=` ride the page's address on the web; a phone takes the defaults
const params = () => {
  const search = (globalThis as { location?: { search?: string } }).location?.search ?? "";
  const query = new URLSearchParams(search);
  return {
    size: query.get("size") ?? undefined,
    delay: query.get("delay") ?? undefined,
    keep: query.get("keep") ?? undefined,
    pace: query.get("pace") ?? undefined,
    tps: query.get("tps") ?? undefined,
    same: query.get("same") ?? undefined,
  };
};

export const DEV: DevStates = Object.fromEntries(LONG_DEV_STATES.map((name) => [name, () => standInLong(name, params())]));

export const LAB: LabRoute[] = [
  { href: "/chat?state=long-history", label: "long chat · 3,200 messages in the main chat, a side chat as long, mixed shapes" },
  { href: "/chat?state=long-history-side", label: "long chat · the same, opened on the side chat" },
  { href: "/chat?state=long-history-keep", label: "long chat · the same, with only 200 rows kept drawn far from its ends (the app keeps 1,500)" },
  { href: "/chat?state=long-history-paced", label: "long chat · a new device's first sync, its frames arriving in pieces" },
  { href: "/chat?state=long-history-relaunch", label: "long chat · a launch after one before: the kept chat at once, then only what is newer" },
  {
    href: "/chat?state=long-history-lump",
    label: "long chat · a reply after a stall: a word, three seconds, then 300 words at once; the same as whole messages",
  },
  { href: "/chat?state=long-history-stress", label: "long chat · stress: 2,000 messages at once, a fast reply with a table and code, bursts, scrolling" },
  { href: "/chat?state=long-history-open", label: "long chat · a link to message 1400 is followed 4 s after it opens" },
];
