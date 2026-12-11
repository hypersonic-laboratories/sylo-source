/**
 * The gate's facts, read live for the host (./gate says what they mean). Each is read where it is already known:
 *
 * - foreground: AppState `active` (iOS, Android); the web: the page is visible and its window has focus (visibilitychange, focus, blur).
 * - route: expo-router's segments for the focused route.
 * - keyboard: the software keyboard's show and hide events (iOS, Android); on the web, whether what has focus takes typing (focusin and
 *   focusout: a phone's browser shows its keyboard for it, and a desktop's person is mid-sentence).
 * - call: features/call's store, dialing or live.
 * - holds: the flags screens set (state/celebration-holds), plus two moments their own stores already say: the side chats' drawer (the
 *   phone's sidebar, the web's chats panel) is open, and a yes is waiting out its Undo (features/chat/approval/held).
 */
import { useSegments } from "expo-router";
import { useEffect, useState } from "react";
import { AppState, Keyboard, Platform } from "react-native";

import { useCall } from "@/features/call/store";
import { useHeld } from "@/features/chat/approval/held";
import { useSideChats } from "@/features/sidechats/store";
import { heldReasons, useCelebrationHolds } from "@/state/celebration-holds";

import { type FocusedElement, type GateFacts, takesTyping } from "./gate";

const WEB = Platform.OS === "web";

function webForeground(): boolean {
  return typeof document === "undefined" || (document.visibilityState === "visible" && document.hasFocus());
}

/** The app is in front: active on a phone; on the web, visible and focused. */
export function useForeground(): boolean {
  const [front, setFront] = useState(() => (WEB ? webForeground() : AppState.currentState === "active"));
  useEffect(() => {
    if (!WEB) {
      const sub = AppState.addEventListener("change", (s) => setFront(s === "active"));
      return () => sub.remove();
    }
    if (typeof window === "undefined") return;
    const read = () => setFront(webForeground());
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    window.addEventListener("blur", read);
    return () => {
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
      window.removeEventListener("blur", read);
    };
  }, []);
  return front;
}

function webTyping(): boolean {
  if (typeof document === "undefined") return false;
  const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  return takesTyping(document.activeElement as FocusedElement, { touch });
}

/** A software keyboard is up; on the web, a field that takes typing has focus. */
export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(() => (WEB ? webTyping() : Keyboard.isVisible()));
  useEffect(() => {
    if (WEB) {
      if (typeof document === "undefined") return;
      // focusout fires before the next element has focus: read once it has
      let pending: ReturnType<typeof setTimeout> | undefined;
      const read = () => {
        clearTimeout(pending);
        pending = setTimeout(() => setUp(webTyping()), 0);
      };
      // typing changes whether a mouse's field counts: a sentence begun (input), or sent with Return and emptied by the app (keyup; no
      // input event says so)
      document.addEventListener("focusin", read);
      document.addEventListener("focusout", read);
      document.addEventListener("input", read);
      document.addEventListener("keyup", read);
      return () => {
        clearTimeout(pending);
        document.removeEventListener("focusin", read);
        document.removeEventListener("focusout", read);
        document.removeEventListener("input", read);
        document.removeEventListener("keyup", read);
      };
    }
    const show = Keyboard.addListener("keyboardDidShow", () => setUp(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setUp(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return up;
}

export function useGateFacts(): GateFacts {
  const route = useSegments() as string[];
  const foreground = useForeground();
  const keyboard = useKeyboardUp();
  const call = useCall((s) => s.status === "dialing" || s.status === "live");
  const holdMap = useCelebrationHolds((s) => s.holds);
  const drawer = useSideChats((s) => s.drawer);
  const undo = useHeld((s) => Object.keys(s.held).length > 0);
  const holds = heldReasons(holdMap);
  if (drawer) holds.push("side-chats");
  if (undo) holds.push("undo");
  return { foreground, route, keyboard, call, holds };
}
