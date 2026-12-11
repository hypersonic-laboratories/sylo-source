/**
 * Dev states for Chat's search (/chat?state=chat-search…, the sample-data build): a conversation, a side chat beside it, and the search
 * opened over them with words already typed, answered by the sample-data build's pretend search (../search/sample.ts) or by a pretend Sylo
 * that can't search now.
 *
 *   chat-search            hits in the main chat and the side chat, the words in bold; tap one to open it in context
 *   chat-search-empty      No results
 *   chat-search-offline / chat-search-later / chat-search-unsupported    a search not made
 */
import type { SearchEvent } from "@/core/chat/store";
import { useSideChats } from "@/features/sidechats/store";

import { useSearchOpen } from "../search/open-search";
import { pretendSearch } from "../search/reader";
import { type AssistantItem, type ChatItem, useChat } from "../store";
import type { DevStates, LabRoute } from "./types";

const MIN = 60_000;

const MAIN: [who: "you" | "sylo", text: string][] = [
  ["you", "Can you help me plan Saturday? Friends are coming round."],
  ["sylo", "Of course. How many people, and should I think about food or just drinks?"],
  ["you", "Six of us. Food too. My favourite beer is Guinness, but only on a cold night."],
  ["sylo", "Noted. For six, I'd put out a **big pot of something** and keep the drinks simple."],
  ["you", "I live near the river, so parking on Saturday is awkward."],
  ["sylo", "I'll tell everyone to come by tram, and add a note about the nearest car park."],
  ["you", "What time should I tell people to come on Saturday?"],
  ["sylo", "Seven works well. Dinner at half past, so there's time to settle in."],
];

const SIDE: [who: "you" | "sylo", text: string][] = [
  ["you", "Find me a bakery near the river that opens early on Saturday."],
  ["sylo", "Rise & Crumb opens at 7 on Saturday and is a five-minute walk from you. Their sourdough sells out by 10."],
];

function rows(lines: typeof MAIN, prefix: string, startedAgo: number): ChatItem[] {
  return lines.map(([who, text], k) => {
    const at = Date.now() - startedAgo + k * 3 * MIN;
    if (who === "you") return { kind: "user", id: `${prefix}u-${k}`, text, at };
    const turn: AssistantItem = {
      kind: "assistant",
      id: `${prefix}a-${k}`,
      trigger: "message",
      startedAt: at,
      firstEventAt: at,
      steps: [],
      text,
      textAt: at,
      textDone: true,
      phase: "done",
      completedAt: at,
    };
    return turn;
  });
}

/** The conversation, a side chat beside it, and the search opened over both with `query` typed. */
function searching(query: string) {
  const items = rows(MAIN, "", 3 * 24 * 60 * MIN);
  const side = rows(SIDE, "s-", 60 * MIN);
  const now = Date.now();
  useChat.setState({ items, synced: true });
  useSideChats.setState({
    current: null,
    threads: [
      {
        id: "dev-bakery",
        title: "Saturday bakery",
        named: true,
        createdAt: now - 60 * MIN,
        updatedAt: now - 57 * MIN,
        pinned: false,
        archived: false,
        unread: false,
        parked: { items: side, conversationId: null, draft: "" },
      },
    ],
  });
  setTimeout(() => useSearchOpen.getState().show(query), 900);
}

function refusing(answer: SearchEvent) {
  pretendSearch(() => ({ answer: Promise.resolve(answer), cancel: () => {} }));
  searching("saturday");
}

export const DEV: DevStates = {
  "chat-search": () => {
    pretendSearch(null);
    searching("saturday");
  },
  "chat-search-empty": () => {
    pretendSearch(null);
    searching("porto");
  },
  "chat-search-offline": () => refusing({ kind: "search", requestId: "dev", outcome: "offline" }),
  "chat-search-later": () => refusing({ kind: "search", requestId: "dev", outcome: "refused", code: "busy" }),
  "chat-search-unsupported": () => refusing({ kind: "search", requestId: "dev", outcome: "unsupported" }),
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=chat-search", label: "search · hits in the main chat and a side chat, the words in bold" },
  { href: "/chat?state=chat-search-empty", label: "search · No results" },
  { href: "/chat?state=chat-search-offline", label: "search · offline, with Try again" },
  { href: "/chat?state=chat-search-later", label: "search · your Sylo busy, with Try again" },
  { href: "/chat?state=chat-search-unsupported", label: "search · a Sylo too old to search" },
];
