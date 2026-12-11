import type { Scenario } from "../events";

/** Which message starts which card scenario (mock routing by words), and how to build it. */
export type CardRoute = { test: (text: string) => boolean; build: (text: string) => Scenario };
