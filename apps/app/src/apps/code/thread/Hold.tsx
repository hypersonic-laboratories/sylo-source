/**
 * A bubble that can be held, without the chat's row: one firm press, then the chat's own message menu (Reply, Copy, Select, Share), the bubble lifted in place.
 * The chat's `Holdable` is built for the chat's row (swipe, reaction chip, hover time, extent measuring); a coding session's rows are many and plain, so this
 * holds the press and the menu and nothing else. While the menu's Select is on for this row, its words are the chat's selectable words (`selecting`).
 * The web keeps the chat's own row (./Row.tsx), whose pointer and hover rules this does not repeat.
 */
import { t } from "@lingui/core/macro";
import { type ComponentRef, type ReactNode, useRef, useState } from "react";
import { Pressable, View, type ViewStyle } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { haptic } from "@/design";
import { type HeldMessage, MessageMenu } from "@/features/chat/MessageMenu";
import { useThread, useThreadScope } from "@/features/chat/thread-scope";
import { useLanguageUpdates } from "@/i18n/updates";

/** How long a bubble is held before its menu opens: the chat's own. */
const HOLD_MS = 250;

export interface HoldWords {
  readonly selecting: boolean;
  readonly at: { x: number; y: number } | null;
}

export function HoldBubble({
  id,
  who,
  text,
  render,
  style,
  reaction,
}: {
  id: string;
  who: "sylo" | "you";
  /** What Copy, Reply and Share take: the words, as the row has them. */
  text: string;
  /** The bubble, given whether its words are being selected. */
  render: (words: HoldWords) => ReactNode;
  style?: ViewStyle;
  /** The emoji the person gave this reply, when they did: the menu's bar shows it chosen. */
  reaction?: string | undefined;
}) {
  useLanguageUpdates();
  const scope = useThreadScope();
  const selecting = useThread((s) => s.selecting === id);
  const at = useThread((s) => (s.selecting === id ? s.selectAt : null));
  const box = useRef<ComponentRef<typeof View>>(null);
  const [held, setHeld] = useState<HeldMessage | null>(null);
  // the menu is on screen: the bubble hides under its lifted copy, so its words never show twice
  const [shown, setShown] = useState(false);
  const bubble = render({ selecting, at });
  const open = (point?: { x: number; y: number }) =>
    box.current?.measureInWindow((x, y, width, height) => {
      haptic("heavy");
      const keyboard = KeyboardController.isVisible() ? KeyboardController.state().height : 0;
      setHeld({ id, who, text, reactable: true, reaction, frame: { x, y, width, height }, keyboard, at: point });
    });
  if (selecting) return <View style={style}>{bubble}</View>;
  return (
    <>
      <Pressable
        ref={box}
        collapsable={false}
        style={[style, shown ? { opacity: 0 } : null]}
        delayLongPress={HOLD_MS}
        onLongPress={(e) => {
          const { pageX, pageY } = e.nativeEvent;
          open(typeof pageX === "number" && typeof pageY === "number" ? { x: pageX, y: pageY } : undefined);
        }}
        accessibilityActions={[{ name: "menu", label: t`More options` }]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === "menu" ? open() : undefined)}
      >
        {bubble}
      </Pressable>
      {held ? (
        <MessageMenu
          held={held}
          name={scope.agent ?? "Claude Code"}
          onShow={() => setShown(true)}
          onRestore={() => setShown(false)}
          onClose={() => {
            setShown(false);
            setHeld(null);
          }}
          bubble={bubble}
        />
      ) : null}
    </>
  );
}
