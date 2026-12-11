/**
 * Remote's own search, opened by the sidebar's Search field while Remote is on show (nav/app-sidebar.ts `search`): the app's one search's screen
 * (features/search/SearchFrame) over Remote's data alone. Two kinds, as pills and sections: Sessions (by the name you gave one or the computer's title,
 * its folder, its computer) and Messages (the words of the sessions this device keeps, ./searchModel.ts). Tapping a result opens that session and
 * puts the search and the sidebar away. Nothing is kept: closing it lets the words and the hits go.
 *
 *   <CodeSearch onClose={() => useSearchOpen.getState().close()} />
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTheme } from "@/design";
import { useSearchOpen } from "@/features/chat/search/open-search";
import { stampLabel } from "@/features/chat/stamps";
import { type Answer, type Filter, type Has, type Kind, markRuns, windowRuns } from "@/features/search/model";
import { Disc, Frame, Marked } from "@/features/search/Rows";
import { type Found, SearchFrame } from "@/features/search/SearchFrame";
import { useLanguageUpdates } from "@/i18n/updates";
import { cacheIdOf, peekedThread } from "./data/cache";
import type { Row } from "./data/rows";
import { useSessionList } from "./data/sessions";
import { watchOf } from "./data/watch";
import { harnessOf } from "./harness";
import { partition, useMarks } from "./marks";
import { ago, folded, folderName, inOrder, type Session, stateWords } from "./model";
import { openRemoteResult } from "./openResult";
import { sessionSearchAnswer } from "./searchFreshness";
import { type MessageHit, messagesMatching, type RemoteResult, recentSessions, sessionsMatching } from "./searchModel";
import { useCode } from "./store";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const HAS: Has = { conversations: true, messages: true, mepedia: false, tasks: false };
const NONE = { status: "ready", rows: [] } as const;

/** The words of the screen; each is a getter, read when it draws, so it follows the language. */
const WORDS_OF_REMOTE = {
  get placeholder() {
    return t`Search`;
  },
  get field() {
    return t`Search your sessions`;
  },
  get intro() {
    return t`Search your coding sessions, and the recent messages kept on this device.`;
  },
  empty: (query: string) => t`Nothing matches “${query}”.`,
};
const LABELS = {
  get conversations() {
    return t`Sessions`;
  },
  get messages() {
    return t`Messages`;
  },
};

/** A session's kept rows: what the device holds of its thread (none for one it never opened). */
function keptRows(session: Session): readonly Row[] {
  const watch = watchOf(session);
  return watch ? (peekedThread(cacheIdOf(watch))?.rows ?? []) : [];
}

/** What Remote's search finds for the debounced words: always the same hook. */
function useRemoteFound(query: string | null, lit: Filter, checking: boolean, retry: () => void): Found<RemoteResult> {
  const unavailable = useCode((s) => s.snapshot.unavailable);
  const hosts = useCode((s) => s.snapshot.hosts);
  const sessions = useSessionList();
  const marks = useMarks((s) => s.marks);
  const all = useMemo(() => inOrder(folded(sessions)), [sessions]);
  const answers = useMemo((): Record<Kind, Answer<RemoteResult>> => {
    if (query === null) return { conversations: NONE, messages: NONE, mepedia: NONE, tasks: NONE };
    return {
      conversations: sessionSearchAnswer(sessionsMatching(query, all, hosts, marks), { checking, unavailable }),
      messages: lit === "all" || lit === "messages" ? { status: "ready", rows: messagesMatching(query, all, hosts, marks, keptRows) } : NONE,
      mepedia: NONE,
      tasks: NONE,
    };
  }, [query, lit, all, hosts, marks, checking, unavailable]);
  const recents = useMemo(() => recentSessions(partition(all, marks).listed, hosts, marks), [all, hosts, marks]);
  return { answers, recents, retry, older: noop };
}
const noop = () => {};

function SessionResult({ result, query, onPress }: { result: Extract<RemoteResult, { kind: "session" }>; query: string; onPress: () => void }) {
  const { colors } = useTheme();
  const { session, name } = result;
  const status = stateWords(session.state).line;
  const where = [result.computer, folderName(session.folder)].filter(Boolean).join(" · ");
  return (
    <Frame
      icon={
        <Disc>
          <SymbolView name={sym("bubble.left", "chat_bubble")} size={16} weight="medium" tintColor={colors.text.secondary} />
        </Disc>
      }
      title={<Marked runs={markRuns(result.name, query)} variant="body" base={colors.text.primary} strong={colors.text.primary} />}
      line={`${status} · ${where}`}
      at={ago(session.at, Date.now())}
      label={t`${name}, ${status}, ${where}`}
      hint={t`Opens the session`}
      onPress={onPress}
    />
  );
}

function MessageResult({ result, query, onPress }: { result: MessageHit; query: string; onPress: () => void }) {
  const { colors } = useTheme();
  const { name, text } = result;
  const who = result.from === "you" ? t`You` : result.from === "peer" ? t`Another session` : harnessOf(result.session.harness).label;
  const when = stampLabel(result.at, Date.now());
  return (
    <Frame
      icon={
        <Disc>
          <SymbolView name={sym("text.bubble", "sms")} size={16} weight="medium" tintColor={colors.text.secondary} />
        </Disc>
      }
      title={<Marked runs={windowRuns(markRuns(result.text, query))} variant="body" base={colors.text.secondary} strong={colors.text.primary} />}
      titleLines={2}
      line={t`${who} · ${name}`}
      at={when}
      label={t`${who} in ${name}, ${when}: ${text}`}
      hint={t`Opens the session`}
      onPress={onPress}
    />
  );
}

export function CodeSearch({ onClose }: { onClose: () => void }) {
  useLanguageUpdates();
  // Refresh once on entry, not on each keystroke. Search both the live list and the cache,
  // but never present a stale-cache miss as a definitive absence while this check is pending.
  const [checking, setChecking] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setChecking(true);
    setAttempt((n) => n + 1);
  }, []);
  useEffect(() => {
    let live = true;
    const settled = () => {
      if (live) setChecking(false);
    };
    void useCode.getState().refresh().then(settled, settled);
    return () => {
      live = false;
    };
  }, [attempt]);
  const useFound = (query: string | null, lit: Filter) => useRemoteFound(query, lit, checking, retry);
  return (
    <SearchFrame<RemoteResult>
      onClose={onClose}
      initial={useSearchOpen.getState().query}
      has={HAS}
      words={WORDS_OF_REMOTE}
      labels={LABELS}
      useFound={useFound}
      renderRow={(result, query, onPress) =>
        result.kind === "session" ? (
          <SessionResult result={result} query={query} onPress={onPress} />
        ) : (
          <MessageResult result={result} query={query} onPress={onPress} />
        )
      }
      onOpen={openRemoteResult}
    />
  );
}
