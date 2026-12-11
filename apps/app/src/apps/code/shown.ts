/**
 * What Remote's screens tell each other: the session on screen, which the sidebar's list lights. The sidebar is not a child of the screen, so it cannot be
 * a prop.
 */
import { create } from "zustand";

interface CodeUi {
  /** The session the screen shows now: the one its address names, or the newest while it names none. */
  readonly shown: string | undefined;
}

export const useCodeUi = create<CodeUi>(() => ({ shown: undefined }));

export const setShown = (shown: string | undefined) => useCodeUi.setState({ shown });
