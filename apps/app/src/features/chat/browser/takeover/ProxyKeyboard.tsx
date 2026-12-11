// The keyboard into the page: a hidden one-line text field the device's keyboard types into, with a sentinel so a Backspace is seen, and what
// changes in it goes to the box as keys (keyboard.ts). The takeover has no text box of its own: the page's field shows what is typed.
// On the web and the desktop app the field also takes a hardware keyboard's named keys and shortcuts, and a paste.
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, TextInput } from "react-native";

import { pressed } from "../../../../core/browser/input";
import { chord, edit, SENTINEL } from "./keyboard";

export function ProxyKeyboard({
  open,
  active,
  send,
  paste,
  onZoom,
  onClosed,
  raise,
}: {
  /** Whether the device's keyboard is meant to be up (a hardware keyboard doesn't need it). */
  open: boolean;
  /** Whether this view holds control: nothing is sent otherwise. */
  active: boolean;
  send: (messages: readonly ArrayBuffer[]) => void;
  /** The device's text for the page, from a paste into the field. */
  paste: (text: string) => void;
  /** The person pressed Ctrl or Command with a plus, minus or equals: the page's own zoom changed. */
  onZoom?: () => void;
  /** The keyboard went away by itself (its own hide key). */
  onClosed: () => void;
  /** Changes when the person presses the Keyboard button: the field is focused again, which on a phone's browser (focus only counts from a press) brings its keyboard up. */
  raise?: number;
}) {
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  const [value, setValue] = useState(SENTINEL);
  const held = useRef(SENTINEL);
  const web = Platform.OS === "web";

  useEffect(() => {
    if (open && active) {
      const t = setTimeout(() => ref.current?.focus(), 30);
      return () => clearTimeout(t);
    }
    ref.current?.blur();
  }, [open, active]);

  useEffect(() => {
    if (raise && active) ref.current?.focus();
  }, [raise, active]);

  const set = (next: string) => {
    held.current = next;
    setValue(next);
  };

  // A paste into the field (Ctrl or Command and V, the menu): the device's text goes to the page, not the box's own clipboard.
  useEffect(() => {
    if (!web) return;
    const el = ref.current as unknown as HTMLInputElement | null;
    if (!el) return;
    const onPaste = (e: ClipboardEvent) => {
      e.preventDefault();
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (text && active) paste(text);
    };
    el.addEventListener("paste", onPaste);
    return () => el.removeEventListener("paste", onPaste);
  }, [web, active, paste]);

  return (
    <TextInput
      ref={ref}
      value={value}
      style={styles.hidden}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      autoCapitalize="none"
      autoComplete="off"
      autoCorrect={false}
      spellCheck={false}
      returnKeyType="go"
      // (on a phone turned to landscape Android's keyboard would otherwise fill the whole screen with its own text box, over the page it types into)
      disableFullscreenUI
      submitBehavior="submit"
      onChangeText={(next) => {
        if (!active) return;
        const change = edit(held.current, next);
        set(change.value ?? next);
        if (change.messages.length) send(change.messages);
      }}
      onKeyPress={(e) => {
        if (!active) return;
        const key = e.nativeEvent as unknown as { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean };
        // A phone's own keyboard says Enter and Backspace through the field itself; only the web's hardware keys come as presses here.
        if (!web && (key.key === "Enter" || key.key === "Backspace")) return;
        // Ctrl or Command and V is the page's paste: left alone here, the browser's paste event reaches the field (above) with the device's text.
        if (web && (key.ctrlKey === true || key.metaKey === true) && /^v$/i.test(key.key)) return;
        const keys = chord(key);
        if (!keys) return;
        (e as unknown as { preventDefault?: () => void }).preventDefault?.();
        if ((key.ctrlKey === true || key.metaKey === true) && /^[-+=]$/.test(key.key)) onZoom?.();
        send(keys);
      }}
      onSubmitEditing={() => {
        if (!web && active) send(pressed("enter"));
      }}
      onBlur={() => {
        // On the web a click on the toolbar takes the focus: it comes back, so typing goes on. On a phone a blur is the keyboard's hide key.
        if (open && web && active) {
          setTimeout(() => ref.current?.focus(), 30);
          return;
        }
        if (open) onClosed();
      }}
    />
  );
}

const styles = StyleSheet.create({
  hidden: { position: "absolute", left: 0, bottom: 0, width: 1, height: 1, opacity: 0.02, padding: 0, color: "transparent" },
});
