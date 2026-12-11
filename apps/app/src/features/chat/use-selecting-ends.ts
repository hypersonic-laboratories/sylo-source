/**
 * What ends Select (a message's words selectable in place, ./store.ts `setSelecting`) besides its Done bar: the web's Escape and Android's Back. They are the
 * screen's, not a row's, since the transcript virtualises its rows; Escape typed in the composer stays the composer's (@/ui/escape). Chat's screen and a
 * thread of another kind (a coding session) use this for the store their rows read.
 */
import { useEffect } from "react";
import { BackHandler, Platform } from "react-native";
import { useStore } from "zustand";

import { useEscape } from "@/ui/escape";

import type { ThreadStore } from "./thread-scope";

export function useSelectingEnds(store: ThreadStore): void {
  const selecting = useStore(store, (s) => s.selecting);
  useEscape(!!selecting, () => store.getState().setSelecting(null), { fromField: false });
  useEffect(() => {
    if (!selecting || Platform.OS === "web") return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      store.getState().setSelecting(null);
      return true;
    });
    return () => back.remove();
  }, [selecting, store]);
}
