/**
 * The Messages kind: your Sylo's search of the conversation (client protocol, rules 509 to 517), asked once for each query and its later
 * pages on request. The answer is mapped onto the search's own `Answer` (./model); the matching, the excerpt and the marks are your Sylo's
 * (../chat/search). Nothing is kept: a new query or closing the search lets the hits go.
 *
 *   const { answer, more, retry, older } = useMessages(query)   // query: the debounced words, or null
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { follows, type Hit, type SearchState, stateFrom } from "../chat/search/model";
import { readSearch, type SearchRead } from "../chat/search/reader";
import { answerOf } from "./answer";

export function useMessages(query: string | null, enabled: boolean) {
  const [state, setState] = useState<SearchState>({ kind: "idle" });
  const read = useRef<SearchRead | null>(null);

  const ask = useCallback((words: string, before?: number, shown: readonly Hit[] = [], followed = 0) => {
    read.current?.cancel();
    const mine = readSearch({ query: words, ...(before === undefined ? null : { before }) });
    read.current = mine;
    void mine.answer.then((answer) => {
      if (read.current !== mine) return;
      const next = stateFrom(answer, words, shown);
      // a page that met its bound before a match is followed a few times by itself before the person is asked to look further back
      if (follows(next, followed) && next.kind === "empty" && next.next !== undefined) return ask(words, next.next, shown, followed + 1);
      setState(next);
    });
  }, []);

  useEffect(() => {
    if (!enabled || query === null) {
      read.current?.cancel();
      read.current = null;
      setState({ kind: "idle" });
      return;
    }
    setState((was) => (was.kind === "results" && was.query === query ? was : { kind: "loading", query }));
    ask(query);
  }, [query, enabled, ask]);

  useEffect(() => () => read.current?.cancel(), []);

  const answer = answerOf(state);
  /** The next page of an answer that has one. */
  const older = () => {
    if (state.kind === "results" && state.next !== undefined) {
      setState({ ...state, more: "loading" });
      ask(state.query, state.next, state.hits);
    } else if (state.kind === "empty" && state.next !== undefined) {
      setState({ kind: "loading", query: state.query });
      ask(state.query, state.next);
    }
  };
  const retry = () => {
    if (state.kind !== "idle") {
      setState({ kind: "loading", query: state.query });
      ask(state.query);
    }
  };
  return { answer, older, retry };
}
