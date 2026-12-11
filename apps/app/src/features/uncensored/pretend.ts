/**
 * Dev, on sample data only (never in a release build): `?uncensored=1` on any address stands a pretend server in for Uncensored mode, so the Settings switch, the click-through and the
 * new chat's choice can be drawn and tapped with no connection. It answers as the server's frames do and keeps its state in the tab's session storage across a reload.
 */
import { useSyncExternalStore } from "react";
import { MOCK } from "@/api/config";
import type { UncensoredControl } from "./use-uncensored";

const KEY = "sylo.pretend.uncensored";
type State = { on: boolean; current: boolean; chats: readonly string[] };
const OK = Promise.resolve({ ok: true } as const);

/** The address's `?uncensored=1` is remembered for the tab: a route that redirects drops the query before a lazily loaded screen reads it. */
function asked(): boolean {
  if (typeof location === "undefined") return false;
  if (/[?&]uncensored=1/.test(location.search)) sessionStorage.setItem(`${KEY}.asked`, "1");
  return sessionStorage.getItem(`${KEY}.asked`) === "1";
}

export const pretendUncensored: boolean = MOCK && asked();

let state: State = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? "") as State;
  } catch {
    return { on: false, current: false, chats: [] };
  }
})();
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  try {
    sessionStorage.setItem(KEY, JSON.stringify(state));
  } catch {}
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function usePretendUncensored(): UncensoredControl {
  const s = useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
  return {
    offered: true,
    on: s.on,
    current: s.current,
    unconfirmed: true,
    chats: s.chats,
    accept: () => (set({ current: true }), OK),
    setOn: (on) => (set({ on }), OK),
    fixChat: (thread) => (set({ chats: [...s.chats, thread] }), OK),
  };
}
