/**
 * What a companion page of this app can say about the account's autonomy level, for a check that drives the app in a browser (the real-account login runner,
 * tools/src/vault-real): the level the server acts at. It is the server's word on this connection, read live when asked and never kept, so a dropped connection
 * or a word not yet heard reads as unheard and the check refuses. Content-free and read-only: it names a level, and changes nothing. There is no word about where
 * a login may fill (the account switch for that is retired, client protocol rule 1000): the level alone decides whether a sign-in goes without asking. The page
 * side is ./use-fill-status.web.ts.
 */
import type { AutonomyView } from "@sylo/protocol/client/session";

/** What the page says: the level the server acts at (not the one chosen: `acts` is `transcendence` only while its envelope is in force). */
export type FillStatus = {
  acts: "conservative" | "proactive" | "transcendence" | "unheard";
};

/** The part of the chat this reads. */
export type FillSource = { readonly autonomy: AutonomyView };

/** The chat as the page hook reads it: the source of the status, and whether this connection is a browser's companion. */
export type FillChat = FillSource & { getSnapshot(): { readonly isCompanion?: boolean } };

export function fillStatusOf(chat: FillSource | undefined): FillStatus {
  if (chat === undefined) return { acts: "unheard" };
  const autonomy = chat.autonomy;
  return {
    acts: autonomy.state === "set" && autonomy.acts !== undefined ? autonomy.acts : "unheard",
  };
}

/** The name the page keeps its reader under, and the runner asks for. */
export const FILL_STATUS_KEY = "__syloFillStatus";
