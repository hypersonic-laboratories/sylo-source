import type { Scenario } from "@/mock/events";

import type { PlayOptions } from "../store";

/** What a dev state can do (headless verification: /chat?state=<name> or ?autoplay=<name>). */
export type DevContext = {
  name: string;
  pace: number;
  /** Put a message of yours in the transcript (no scenario plays). */
  user: (text: string) => void;
  /** A finished exchange, all at once (its prompt as your message, then the whole turn). */
  seed: (s: Scenario) => string;
  /** Play a scenario live (or seek/freeze into it). */
  play: (s: Scenario, o?: PlayOptions) => string;
  /** Send a message as if typed (it routes like yours). */
  send: (text: string) => void;
};

export type DevStates = Record<string, (ctx: DevContext) => void>;
export type LabRoute = { href: string; label: string };
