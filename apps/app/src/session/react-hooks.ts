// The six hooks the session's body uses, as `Hooks` (./host.ts): a screen that builds a core with React calls the same builder the owner's host does.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Hooks } from "./host";

export const reactHooks: Hooks = {
  memo: useMemo,
  effect: useEffect,
  state: useState as Hooks["state"],
  callback: useCallback as Hooks["callback"],
  ref: useRef as Hooks["ref"],
  external: (subscribe, read) => useSyncExternalStore(subscribe, read, read),
};
