/**
 * Dev states for the weather Sylo looks up (/chat?state=<name>, ?autoplay=<name>), and their lab
 * entries.
 *
 *   weather          Lisbon this week, on its own ("What's the weather in Lisbon this week?")
 *   weather-trip     inside the trip errand ("What do I need to sort out before the Lisbon trip?"):
 *                    the trip's days, an early look
 *   weather-ask      the trip's forecast asked on its own
 *   weather-today    Toronto today: one day
 *   autoplay-weather asked, the forecast read, the reply, the card arriving
 */
import { CARD_SCENARIOS } from "@/mock/cards";
import { WEATHER_PROMPT } from "@/mock/cards/weather";
import { LONG_PROMPT, scenarios } from "@/mock/scenarios";

import type { DevStates, LabRoute } from "./types";

export const DEV: DevStates = {
  weather: (ctx) => {
    ctx.seed({ ...CARD_SCENARIOS.weather(), prompt: WEATHER_PROMPT });
  },
  "weather-trip": (ctx) => {
    ctx.seed({ ...scenarios.long(), prompt: LONG_PROMPT });
  },
  "weather-ask": (ctx) => {
    ctx.seed(CARD_SCENARIOS["weather-trip"]());
  },
  "weather-today": (ctx) => {
    ctx.seed(CARD_SCENARIOS["weather-today"]());
  },
  "autoplay-weather": (ctx) => {
    ctx.send(WEATHER_PROMPT);
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=weather", label: "weather · Lisbon this week" },
  { href: "/chat?state=weather-trip", label: "weather · inside the trip errand (an early look)" },
  { href: "/chat?state=weather-ask", label: "weather · the trip’s days, asked on their own" },
  { href: "/chat?state=weather-today", label: "weather · Toronto today (one day)" },
  { href: "/chat?autoplay=weather", label: "weather · autoplay, asked and answered" },
];
