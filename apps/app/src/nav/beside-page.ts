/**
 * The website's main chat beside a page, the part of it the page frame reads (./frame.ts): which pages it stands beside, how wide its column is, and whether
 * the person asked for it. Apart from ./chat-beside.ts (the shell's side of it, which reads the app on show), so the frame, which every page draws from, stays light.
 */
import { create } from "zustand";

import type { AppId } from "./tab-table";

/** The pages the main chat stands beside: every tab that is a page in the frame's one column (./frame.ts), so their titles stand in one place on the website too. */
const BESIDE: ReadonlySet<AppId> = new Set<AppId>(["things", "feed", "ideas", "mepedia", "library"]);

/** The chat column's width: a phone's column and its air. */
export const CHAT_BESIDE_W = 440;

export function besidePage(tab: AppId | null | undefined): boolean {
  return tab !== null && tab !== undefined && BESIDE.has(tab);
}

interface Beside {
  /** The person asked for the chat beside these pages (▯), until they put it away. */
  readonly open: boolean;
  /** The sidebar was folded by a page, and comes back as the person leaves it. */
  readonly folded: boolean;
}

export const useChatBeside = create<Beside>(() => ({ open: false, folded: false }));

/** Whether the two columns are on show: the website, wide, one of those pages, and the person asked for them. */
export function besideShown(open: boolean, tab: AppId | null | undefined, website: boolean): boolean {
  return website && open && besidePage(tab);
}
