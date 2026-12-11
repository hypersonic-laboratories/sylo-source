/**
 * Dev states for the guided start in the conversation (`/chat?onboarding=<state>`, features/chat/onboarding/dev.ts), and their lab entries.
 * They play the server's part with the specification's words, for looking at the screens: the real words come from the edge.
 */
import type { LabRoute } from "./types";

export const LAB: LabRoute[] = [
  { href: "/chat?onboarding=opening", label: "guided start · the opening live: three messages a beat apart, then the Connect card (Not now, Connect)" },
  { href: "/chat?onboarding=asked", label: "guided start · the Connect card asked (history), its taps" },
  {
    href: "/chat?onboarding=skipped",
    label: "guided start · email skipped: the Connect card offers its tap again (no mailbox), the Import card with its taps",
  },
  { href: "/chat?onboarding=connected", label: "guided start · email connected (the sample account), the Import card with its taps" },
  { href: "/chat?onboarding=imported", label: "guided start · both done: connected, brought in" },
  { href: "/chat?onboarding=finished", label: "guided start · both skipped" },
  { href: "/chat?onboarding=none", label: "guided start · both cards with no marker: the primary taps alone" },
  { href: "/chat?onboarding=companion", label: "guided start · a companion: connect from the phone" },
  { href: "/chat?onboarding=companion-skipped", label: "guided start · a companion, email skipped: the card says to connect from the phone" },
  { href: "/chat?onboarding=place", label: "guided start · the place step: Enable location, Type it in, and the notifications card" },
  { href: "/chat?onboarding=companion-place", label: "guided start · a companion at the place step: tell your Sylo from the phone's app, Not now" },
  { href: "/chat?onboarding=refused", label: "guided start · Not now refused once: the taps come back" },
  { href: "/chat?onboarding=slow", label: "guided start · Not now never answered: the card stays spent" },
];
