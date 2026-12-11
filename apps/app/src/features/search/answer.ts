/** The Messages kind's answer as the search's section holds it (./model `Answer`), from the state of your Sylo's search (../chat/search/model). */
import type { Hit, SearchState } from "../chat/search/model";
import type { Answer } from "./model";

export type MessageAnswer = Answer<Hit> & { readonly next?: number; readonly paging?: "idle" | "loading" | "failed" };

/** The search's state as the section holds it. */
export function answerOf(state: SearchState): MessageAnswer {
  switch (state.kind) {
    case "idle":
    case "loading":
      return { status: "loading" };
    case "results":
      return { status: "ready", rows: state.hits, ...(state.next === undefined ? null : { next: state.next, more: true }), paging: state.more };
    case "empty":
      return { status: "ready", rows: [], ...(state.next === undefined ? null : { next: state.next, more: true }), paging: "idle" };
    case "offline":
    case "unsupported":
    case "later":
      return { status: "failed", why: state.kind };
  }
}
