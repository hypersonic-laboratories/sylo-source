/**
 * The app's line to the person's Sylo for "Let Sylo enhance this" (design/backdrop/enhance.ts hands `askSylo` the brief and a signal to stop on).
 *
 *   if (canAskSylo()) …show the button…          // no button where there is no Sylo to ask: never a button that cannot work
 *   const answer = await askSylo(brief, signal);  // whatever came back; design/backdrop/recipe.ts reads it by the rules
 *
 * The wire is the client protocol's `look_recipe_ask` and `look_recipe_result` (rule 1116, capability `look_recipe`): one ask, answered to this
 * connection alone by its `ask`. A connection that does not speak the capability (an older server, a build with no chat) has no button.
 *
 * Dev, on sample data only (never in a store build): `?enhance=1` on the editor's address stands a pretend Sylo in, so the button, its waiting,
 * its cancel, its retry and the recipe's way through the floors can be seen with no server. `?enhance=slow` never answers (the budget runs
 * out), `?enhance=bad` answers with words that are no recipe, `?enhance=spent` says the day's Sparks are used up.
 */
import { Platform } from "react-native";

import { MOCK } from "@/api/config";
import { type Send, Unavailable } from "@/design/backdrop/enhance";
import type { Brief } from "@/design/backdrop/recipe";
import { fromWire, toWire } from "@/design/backdrop/recipe-wire";
import { liveChat, subscribeLive } from "@/features/chat/live-chat";

function pretend(): string | null {
  if (!__DEV__ || !MOCK) return null;
  if (Platform.OS !== "web" || typeof location === "undefined") return null;
  return new URLSearchParams(location.search).get("enhance");
}

/** Whether there is a Sylo to ask from this build, now. */
export function canAskSylo(): boolean {
  return pretend() !== null || (liveChat()?.chat.takesLookRecipe ?? false);
}

/**
 * `listener` hears whenever whether Sylo can be asked may have changed: a chat links or lets go, and the linked chat's connection opens, drops, or
 * settles what it speaks (a screen opened before the connection is would otherwise show no button until it was opened again). Returns the stop.
 */
export function watchAskSylo(listener: () => void): () => void {
  let stopChat = liveChat()?.chat.subscribe(listener);
  const stopLive = subscribeLive(() => {
    stopChat?.();
    stopChat = liveChat()?.chat.subscribe(listener);
    listener();
  });
  return () => {
    stopLive();
    stopChat?.();
  };
}

/** A pretend Sylo's answer: a tint from the picture's own strongest colour, a little grain, and the veil a step past its floor. */
function pretended(brief: Brief): unknown {
  const color = brief.measured.colors[0] ?? brief.highlight;
  return JSON.stringify({
    v: 1,
    tint: { color, strength: 0.16 },
    grain: 0.04,
    dark: Math.min(brief.ranges.dark[1], brief.ranges.dark[0] + 0.08),
    note: "Warmer, with a little grain.",
  });
}

let asks = 0;
/** An ask's name on the wire: this page's own, never used twice. */
function askId(): string {
  asks += 1;
  return `e${Date.now().toString(36)}-${asks.toString(36)}`.slice(0, 32);
}

export const askSylo: Send = (brief, signal) => {
  const mode = pretend();
  if (mode !== null) {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("stopped")));
      if (mode === "slow") return;
      if (mode === "spent") {
        setTimeout(() => reject(new Unavailable("out_of_sparks", true)), 600);
        return;
      }
      setTimeout(() => resolve(mode === "bad" ? "I had a look but could not decide." : pretended(brief)), 1800);
    });
  }
  const chat = liveChat()?.chat;
  const wire = toWire(brief);
  if (chat === undefined || !chat.takesLookRecipe || wire === null) return Promise.reject(new Unavailable("no line"));
  const ask = askId();
  return new Promise((resolve, reject) => {
    const stopAnswer = chat.onLookRecipe((result) => {
      if (result.ask !== ask) return;
      stop();
      if (result.ok && result.recipe !== undefined) resolve(fromWire(result.recipe));
      // `failed`: it looked and no recipe came of it (one more try is worth it). `out_of_sparks`: said as that. Every other code: there is no Sylo to
      // ask just now.
      else reject(result.code === "failed" ? new Error("failed") : new Unavailable(result.code ?? "unavailable", result.code === "out_of_sparks"));
    });
    // the connection dropped (or came back as one that does not take the ask) before the answer: an answer goes to the connection that asked, so
    // none is coming, and waiting out the budget would only keep the person looking at a spinner
    const stopLine = chat.subscribe(() => {
      if (chat.takesLookRecipe) return;
      stop();
      reject(new Unavailable("line dropped"));
    });
    const stop = () => {
      stopAnswer();
      stopLine();
    };
    // given up (the budget, a cancel, the screen closed): an answer that comes later finds nobody listening
    signal.addEventListener("abort", () => {
      stop();
      reject(new Error("stopped"));
    });
    if (!chat.lookRecipeAsk(ask, wire.brief, wire.picture)) {
      stop();
      reject(new Unavailable("not sent"));
    }
  });
};
