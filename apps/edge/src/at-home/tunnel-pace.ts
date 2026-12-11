// The limits the runtime keeps to on its tunnel (`SendPace`).
import type { PaceClock, PaceLimits } from "@sylo/protocol/client/home";

/**
 * The relay counts by the clock's second, so the most it can see in one is the burst and a second's rate together: 180 of its 200 messages, leaving room for the
 * tunnel's own pings and for arrivals bunched by the network. A channel's bytes keep under its 1 MB a second, past which the relay closes the channel.
 */
export const RUNTIME_PACE: PaceLimits = Object.freeze({ messagesPerSecond: 150, messagesAtOnce: 30, channelBytesPerSecond: 900 * 1024 });

/** Time as a Worker keeps it, on the tunnel's own clock. */
export function runtimeClock(now: () => number): PaceClock {
  return {
    now,
    after: (ms, go) => {
      const timer = setTimeout(go, ms);
      return () => clearTimeout(timer);
    },
  };
}
