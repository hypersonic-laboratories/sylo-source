/**
 * Dev state for the cost of cards in a thread (/chat?state=card-perf): three briefs (a day of rain, a day of sun, a week) and two maps, one after another,
 * newest last. The headless trace of the frame cost reads it (a card that draws every frame shows up as commits a second while the thread is idle).
 */
import { briefBlock, type UiBrief } from "@sylo/protocol/client/ui";
import { ev, stream } from "@/mock/build";
import type { Scenario } from "@/mock/events";
import { useSession } from "@/session/session";

import type { DevStates, LabRoute } from "./types";

const HOURS = Array.from({ length: 10 }, (_, i) => ({ time: i === 0 ? "Now" : `${i + 8} am`, condition: "rain" as const, temp: 50 + i, precip: 60 }));
const ITEMS: Extract<UiBrief, { period: "day" }>["items"] = [
  { kind: "package", title: "Headphones arrive today", detail: "UPS, out for delivery", source: "tracking", time: "8 pm" },
  { kind: "calendar", title: "Dentist", detail: "Dr. Okafor", source: "calendar", time: "10 am" },
];
const day = (date: string, condition: "rain" | "clear", night = false): UiBrief => ({
  period: "day",
  date,
  place: "Toronto",
  theme: { title: "Busy Saturday", motif: "busy" },
  weather: { condition, temp: 55, high: 58, low: 44, precip: condition === "rain" ? 85 : 0, unit: "F", night, hours: HOURS.map((h) => ({ ...h, condition })) },
  items: ITEMS,
});
const week: UiBrief = {
  period: "week",
  date: "2026-11-16",
  place: "Toronto",
  days: ["2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20"].map((date, i) => ({
    date,
    condition: (["rain", "clear", "cloudy", "snow", "partly"] as const)[i] ?? "clear",
    high: 50 + i,
    low: 40,
    precip: i * 10,
    items: i === 0 ? ITEMS : [],
  })),
};

const spot = (name: string, address: string, at: [number, number]) =>
  `Spot("${name}", "${address}", null, null, null, null, null, null, null, [${at[0]}, ${at[1]}])`;
const map = (title: string) =>
  `root = Stack([m])\nm = Map([${spot("Waystone", "1609 Powell St, San Francisco, CA", [37.7989, -122.4097])}, ${spot("Bar Agricole", "355 11th St, San Francisco, CA", [37.7712, -122.4129])}], "${title}")`;

const fenced = (block: string) => `\`\`\`sylo-ui\n${block}\n\`\`\``;
const turn = (id: string, prompt: string, text: string): Scenario => {
  const words = stream(500, text, 31, 46);
  return { id, prompt, events: [ev(0, { type: "turn.started", trigger: "message" }), ...words.events, ev(words.end + 300, { type: "turn.completed" })] };
};

const THREAD: Scenario[] = [
  turn("perf-day-rain", "My day?", fenced(briefBlock(day("2026-11-14", "rain")))),
  turn("perf-map-1", "Wine bars?", fenced(map("Wine bars near Chez Brando"))),
  turn("perf-day-sun", "And tomorrow?", fenced(briefBlock(day("2026-11-15", "clear")))),
  turn("perf-map-2", "Coffee?", fenced(map("Coffee nearby"))),
  turn("perf-week", "This week?", fenced(briefBlock(week))),
];

export const DEV: DevStates = {
  // one brief alone, so it is the newest on screen and its sky moves
  "card-perf-rain": (ctx) => void ctx.seed(THREAD[0] as Scenario),
  "card-perf-sun": (ctx) => void ctx.seed(THREAD[2] as Scenario),
  "card-perf": (ctx) => {
    // a map card draws only where the edge serves its tiles: an address that answers nothing still mounts the live map
    useSession.setState({
      endpoints: {
        env: "dev",
        connectUrl: "",
        connectCallback: "",
        edgeOrigin: "http://127.0.0.1:8179",
        apiOrigin: undefined,
        acceptsDevTokens: true,
      } as never,
    });
    for (const scenario of THREAD) ctx.seed(scenario);
  },
};

export const LAB: LabRoute[] = [{ href: "/chat?state=card-perf", label: "cards · three briefs and two maps in one thread (frame cost)" }];
