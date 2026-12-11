/**
 * A reaction on a message, an emoji (the data, without the UI: the store and the transcript both read it). Yours sit on Sylo's
 * words, chosen from the bar that rises when you hold them; Sylo's sit on your bubble. The UI is ./MessageMenu.tsx and ./reactions.tsx.
 *
 * In the live chat both are kept by your Sylo and show on every device (client protocol, rules 69 to 73 and 121 to 124); src/core's
 * chat holds the ones of yours your Sylo hasn't shown back yet. `useReactions` keeps the prototype chat's on this device, by message, and
 * the ones earlier builds kept here for the live chat, until ./link.ts sends them up. Your Sylo's own are never kept here.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { zustandStorage } from "@/state/storage";

export type Reaction = string;

/** The bar's quick reactions, in its order: it shows as many as fit the window, and the rest join the grid behind its +. */
export const QUICK_REACTIONS: readonly Reaction[] = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉"];
/** The rest, behind the bar's +. */
export const MORE_REACTIONS: readonly Reaction[] = ["😍", "🥰", "😊", "🤔", "👏", "💯", "✅", "👀", "😅", "🙌", "💪", "🤝", "👎", "🤯", "😬", "🙃"];

/** Reactions that read as pleased: the presence flashes for them. A dislike gets its calm nod; the rest, nothing. */
const PLEASED: ReadonlySet<Reaction> = new Set(["👍", "❤️", "😂", "🙏", "🔥", "🎉", "😍", "🥰", "😊", "👏", "💯", "🙌", "💪"]);
export function reactionMood(reaction: Reaction): "pleased" | "heard" | null {
  if (reaction === "👎") return "heard";
  return PLEASED.has(reaction) ? "pleased" : null;
}

/** The ids reactions had before they were emoji, as their emoji (a message reacted to then still shows it). */
const LEGACY: Readonly<Record<string, Reaction>> = { love: "❤️", like: "👍", dislike: "👎", laugh: "😂", question: "❓" };
export function asEmoji(reaction: Reaction): Reaction {
  return LEGACY[reaction] ?? reaction;
}

/** How many messages' reactions this device keeps: the oldest go first past it. */
const KEEP = 2000;

type Reactions = { byMessage: Record<string, Reaction>; set: (message: string, reaction: Reaction | null) => void };

/** Your reactions to Sylo's messages kept on this device, by the message's id (its server id when it has one): the prototype chat's. */
export const useReactions = create<Reactions>()(
  persist(
    (set) => ({
      byMessage: {},
      set: (message, reaction) =>
        set((s) => {
          const { [message]: _gone, ...rest } = s.byMessage;
          if (!reaction) return { byMessage: rest };
          const entries = Object.entries(rest);
          const kept = entries.length >= KEEP ? Object.fromEntries(entries.slice(entries.length - KEEP + 1)) : rest;
          return { byMessage: { ...kept, [message]: reaction } };
        }),
    }),
    { name: "sylo.reactions", storage: zustandStorage, version: 1, partialize: ({ set: _set, ...rest }) => rest },
  ),
);
