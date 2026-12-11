/**
 * The search: one screen for everything, opened from Chat's magnifier and from the sidebar's field alike (../chat/search/open-search
 * `useSearchOpen`, hosted by ./SearchHost). A field, pills under it (All, Conversations, Messages, Mepedia, Tasks), and as you type (a beat
 * after you stop) the results of each kind in its own section, the words found in bold. Tapping one opens it where it is (./open): a chat, a
 * message scrolled to and marked, a Mepedia page, a task. Nothing is kept: closing it lets the words and the hits go.
 *
 * The screen itself is ./SearchFrame, which Remote's own search draws too. Messages are your Sylo's search (client protocol, rules 509 to 517);
 * the other kinds are read from what this device holds.
 *
 *   <Search onClose={() => useSearchOpen.getState().close()} />
 */

import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { TABS } from "@/nav/tabs";
import { usePresence } from "@/presence";
import { useSearchOpen } from "../chat/search/open-search";
import { canSearch } from "../chat/search/reader";
import { useMepediaSource } from "../mepedia/noted/use-noted";
import { usePages } from "../mepedia/pages/use-pages";
import { useSideChats } from "../sidechats/store";
import { titleShown } from "../sidechats/title";
import { useThingsSource } from "../things/source";
import { recentConversations, searchConversations, searchMepedia, searchTasks } from "./local";
import { ALL, type Answer, type Filter, type Kind, kindsFor, WORDS } from "./model";
import { openResult, type Result } from "./open";
import { ResultRow } from "./Rows";
import { type Found, SearchFrame } from "./SearchFrame";
import { useMessages } from "./use-messages";

const LOADING: Answer<never> = { status: "loading" };
const NONE = { status: "ready", rows: [] } as const;
const WORDS_OF_ALL = { placeholder: WORDS.placeholder, field: WORDS.field, intro: WORDS.intro, empty: WORDS.empty };

export function Search({ onClose }: { onClose: () => void }) {
  const offline = usePresence((s) => s.snapshot.isOffline);
  const has = useMemo(() => kindsFor({ canSearch: canSearch(), offline, tabs: TABS.map((t) => t.id) }), [offline]);

  // what this device holds: the chats, Mepedia's pages, the tasks
  const threads = useSideChats((s) => s.threads);
  const mepedia = useMepediaSource();
  const { pages } = usePages(mepedia.pages);
  const { things } = useThingsSource();
  const chats = useMemo(
    () => [
      { id: null, title: t`Main chat`, at: 0 },
      ...threads.map((t) => ({ id: t.id, title: titleShown(t.title), at: t.updatedAt, archived: t.archived, pinned: t.pinned })),
    ],
    [threads],
  );

  // always the same hook, called by the frame on every draw
  const useFound = (query: string | null, lit: Filter): Found<Result> => {
    const messages = useMessages(query, has.messages && (lit === ALL || lit === "messages"));
    const answers = useMemo((): Record<Kind, Answer<Result>> => {
      if (query === null) return { conversations: NONE, messages: NONE, mepedia: NONE, tasks: NONE };
      const message = messages.answer;
      return {
        conversations: { status: "ready", rows: searchConversations(query, chats) },
        messages:
          message.status === "ready"
            ? {
                status: "ready",
                rows: message.rows.map((hit) => ({ kind: "message" as const, key: `m:${hit.thread ?? "main"}:${hit.seq}`, hit })),
                ...(message.more ? { more: true } : null),
              }
            : message.status === "loading"
              ? LOADING
              : message,
        mepedia: { status: "ready", rows: searchMepedia(query, pages) },
        tasks: { status: "ready", rows: searchTasks(query, things) },
      };
    }, [query, messages.answer, chats, pages, things]);
    const recents = useMemo(() => recentConversations(chats), [chats]);
    return { answers, recents, paging: messages.answer.paging, retry: messages.retry, older: messages.older };
  };

  return (
    <SearchFrame<Result>
      onClose={onClose}
      initial={useSearchOpen.getState().query}
      has={has}
      words={WORDS_OF_ALL}
      useFound={useFound}
      renderRow={(result, query, onPress) => <ResultRow result={result} query={query} onPress={onPress} />}
      onOpen={(result) => void openResult(result)}
    />
  );
}
