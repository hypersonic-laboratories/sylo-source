export type LayoutWindow = { width: number; fontScale: number };

export type LayoutEpochSource = {
  read: () => LayoutWindow;
  /** Calls `onEvent` for every change event, with the window it carries (or nothing, and the source is read). Returns the way to stop. */
  subscribe: (onEvent: (window?: LayoutWindow) => void) => () => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
  web?: boolean;
  trailingMs?: number;
  settleMs?: number;
};

export type LayoutEpoch = {
  get: () => number;
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
};

export const TRAILING_BUMP_MS: number;
export const WEB_SETTLE_MS: number;
export function createLayoutEpoch(source: LayoutEpochSource): LayoutEpoch;
