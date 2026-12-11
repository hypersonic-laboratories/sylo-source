/**
 * Dev: Chat while your Sylo lives on your computer (features/chat/home-chat.ts), in each of its states, over a short exchange, for headless
 * verification and the Android render. Only the chat route's dev entry loads it (./run.ts), behind `__DEV__`.
 *
 *   /chat?state=home-online      the pill's status line says "Online", no strip
 *   /chat?state=home-connecting  the first seconds of a launch: the pill is the name alone, no state claimed yet
 *   /chat?state=home-asleep|home-offline|home-starting|home-updating|home-failing|home-leaving   the pill's state word and the strip's line
 *   /chat?state=home-waiting     asleep, with one message the relay holds ("Waiting for …") and one refused there ("Kept here until …")
 *   /chat?state=home-disk        online, a write refused for want of space there: the disk-full line and its hint
 *   /chat?state=home-working     online while your Sylo works: work ("Working on it…") takes the pill's line over the state word
 *   /chat?state=home-pair        a browser that must sign in again to reach its Sylo
 *   /chat?state=home-scrolled    asleep, a thread longer than the screen at its end: messages pass behind the header, nothing under the pill
 */
import { homeStates } from "@sylo/protocol/client/home";
import type { ChatHome } from "@/features/chat/home-chat";
import { playScenario, seedExchange, useChat } from "@/features/chat/store";
import { FLIGHT_PROMPT, scenarios } from "@/mock/scenarios";

const PROMPT = "Can you move my dentist appointment to Thursday afternoon?";
const HELD = "u-dev-home-held";
const KEPT = "u-dev-home-kept";

function home(over: Partial<ChatHome>): ChatHome {
  return { where: "home", device: "dev-computer", state: "online", told: true, diskFull: false, pairAgain: false, waiting: [], kept: [], ...over };
}

/** Seeds `state` when it is one of these; false for any other, which the caller hands on. */
export function homeDev(state: string): boolean {
  if (!state.startsWith("home-")) return false;
  const which = state.slice("home-".length);
  if (which === "working") {
    useChat.setState((s) => ({ items: [...s.items, { kind: "user", id: "u-dev-home-work", text: FLIGHT_PROMPT, at: 0 }], home: home({}) }));
    playScenario(scenarios.flight(), { seek: 10600, freeze: true });
    return true;
  }
  if (which === "scrolled") {
    seedExchange(scenarios.flight());
    seedExchange(scenarios.long());
    useChat.setState({ home: home({ state: "asleep" }) });
    return true;
  }
  seedExchange(scenarios.plain(PROMPT));
  const seeded = homeStates.find((each) => each === which);
  if (seeded !== undefined) {
    useChat.setState({ home: home({ state: seeded }) });
    return true;
  }
  switch (which) {
    case "connecting":
      useChat.setState({ home: home({ state: "offline", told: false }) });
      return true;
    case "waiting":
      useChat.setState((s) => ({
        items: [
          ...s.items,
          { kind: "user", id: HELD, text: "Also remind me the night before.", at: Date.now() - 60_000, delivery: "sending" },
          { kind: "user", id: KEPT, text: "And book a cleaning while you're at it.", at: Date.now() - 30_000, delivery: "sending" },
        ],
        home: home({ state: "asleep", waiting: [HELD], kept: [KEPT] }),
      }));
      return true;
    case "disk":
      useChat.setState({ home: home({ diskFull: true }) });
      return true;
    case "pair":
      useChat.setState({ home: home({ where: "cloud", pairAgain: true }) });
      return true;
    default:
      return false;
  }
}
