/**
 * The Changes pane's state (the desktop app: ./ChangesPane.web.tsx draws it, core/desktop/changes.ts asks git): whether it is open, and how the person reads the
 * changes, kept on this device: the file list beside the diffs or not, long lines wrapped or not.
 */
import { create } from "zustand";

import { kv } from "@/state/storage";

export interface ChangesView {
  readonly showList: boolean;
  readonly wrap: boolean;
}

interface ChangesState extends ChangesView {
  readonly open: boolean;
  readonly full: boolean;
}

const KEY = "sylo.code.changes";
const DEFAULTS: ChangesView = { showList: true, wrap: true };

export function readView(text: string | undefined): ChangesView {
  if (!text) return DEFAULTS;
  try {
    const raw = JSON.parse(text) as Partial<ChangesView>;
    return {
      showList: typeof raw.showList === "boolean" ? raw.showList : DEFAULTS.showList,
      wrap: typeof raw.wrap === "boolean" ? raw.wrap : DEFAULTS.wrap,
    };
  } catch {
    return DEFAULTS;
  }
}

const readStored = (): string | undefined => {
  try {
    return kv.getString(KEY);
  } catch {
    return undefined;
  }
};

export const useChangesPanel = create<ChangesState>(() => ({ open: false, full: false, ...readView(readStored()) }));

export function openChanges(): void {
  useChangesPanel.setState({ open: true });
}

export function closeChanges(): void {
  useChangesPanel.setState({ open: false, full: false });
}

export function toggleChanges(): void {
  if (useChangesPanel.getState().open) closeChanges();
  else openChanges();
}

export function toggleChangesFull(): void {
  useChangesPanel.setState((s) => ({ full: !s.full }));
}

export function setChangesView(patch: Partial<ChangesView>): void {
  useChangesPanel.setState(patch);
  const { showList, wrap } = useChangesPanel.getState();
  try {
    kv.set(KEY, JSON.stringify({ showList, wrap }));
  } catch {
    // kept for this run only
  }
}
