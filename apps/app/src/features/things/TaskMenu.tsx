/**
 * A task's "..." and what it opens: More options at the row's end (and the page's), a small menu of the task's own
 * acts, the same one on every row (./more-items.ts says what each kind is offered), and Rename asking for the new name in a small dialog.
 * Saving a name gives a to-do a name of its own, kept with the list; saving the name it was added as, or "Reset name" in the menu, takes the
 * name back.
 *
 *   <TaskMore thing={thing} todo={todo} />                        a to-do
 *   <TaskMore thing={thing} acts={acts} chat={chat} open={open} /> a task Sylo is on, or one that ended
 *
 * The menu and its dialog are the side chats' (features/sidechats/ThreadMenu.tsx): the same glass card, rows and Dialog, so a menu is one
 * thing across the app.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, TextInput, useWindowDimensions } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, FloatScope, haptic, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { grow, shrink } from "@/features/chat/hold-motion";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, cardPlace, itemHeight } from "@/features/sidechats/menu-place";
import { Dialog } from "@/features/sidechats/ThreadMenu";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Glass, PressableScale, Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { useFontScale } from "../../ui/useFontScale";
import { type MoreKey, moreItems } from "./more-items";
import { thingTitle } from "./run-title";
import type { ThingAct, TodoActs } from "./shape";
import type { Thing } from "./types";

const WEB = Platform.OS === "web";
// the card grows from the "..." it hangs from and shrinks back into it, as every glass menu does (features/chat/hold-motion.ts): eased out, and glass is never faded
const MENU_IN = grow();
const MENU_OUT = shrink();
const menuLabel = () => t`Task options`;
/** The longest name a to-do takes (client protocol, `MAX_TODO_TITLE`). */
const MAX_NAME = 120;
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

const ICONS: Record<MoreKey, SymbolViewProps["name"]> = {
  rename: sym("pencil", "edit"),
  reset: sym("arrow.uturn.backward", "undo"),
  tick: sym("checkmark.circle", "check_circle"),
  reply: sym("arrowshape.turn.up.left", "reply"),
  chat: sym("bubble.left", "chat_bubble"),
  stop: sym("stop.circle", "stop_circle"),
  cancel: sym("bell.slash", "notifications_off"),
  open: sym("arrow.up.right.square", "open_in_new"),
};

type TaskMoreProps = {
  thing: Thing;
  /** A to-do's acts. */
  todo?: TodoActs | undefined;
  /** A task Sylo is on: what its page offers (Reply, Stop), its chat, and the row's own press. */
  acts?: readonly ThingAct[];
  chat?: ThingAct | null;
  open?: () => void;
  tone?: "tertiary" | "secondary";
};

/** The "..." button, and the menu and dialog it opens. */
export function TaskMore({ thing, todo, acts, chat, open: openTask, tone = "tertiary" }: TaskMoreProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const button = useRef<ComponentRef<typeof Pressable>>(null);
  const [at, setAt] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const [shown, setShown] = useState<"menu" | "rename" | null>(null);
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  const close = () => setShown(null);
  // a sticker's card waits while the menu is up
  useHoldCelebrations("menu", shown !== null);
  const title = thingTitle(thing);
  useEffect(() => announce(shown === "menu" ? t`Options for ${title}` : null), [shown, title]);
  useFirstItemFocus(shown === "menu" ? menuLabel() : null);
  const items = moreItems({ thing, open: openTask ?? (() => {}), chat, acts, todo, rename: () => setShown("rename"), close });
  // a to-do whose build keeps no names and whose box does all there is has nothing to open, and no way to open it from here
  if (items.length === 1 && items[0]?.key === "open" && openTask === undefined) return null;
  const open = () => {
    const node = button.current as unknown as { measureInWindow?: (done: (x: number, y: number, w: number, h: number) => void) => void } | null;
    const show = (frame: { x: number; y: number; width: number; height: number }) => {
      setAt(frame);
      setShown("menu");
    };
    if (node?.measureInWindow) node.measureInWindow((x, y, width, height) => show({ x, y, width, height }));
    else show({ x: screen.width - 56, y: 120, width: 44, height: 44 });
  };
  const place = at ? cardPlace({ ...at, x: at.x + at.width - CARD_W }, items.length, screen, insets, itemH) : null;
  return (
    <>
      <PressableScale
        ref={button}
        onPress={open}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={t`More options`}
        accessibilityHint={items.map((item) => item.label).join(", ")}
        hitSlop={{ top: 4, bottom: 4 }}
        style={styles.button}
      >
        <SymbolView name={sym("ellipsis", "more_horiz")} size={20} weight="semibold" tintColor={colors.text[tone]} />
      </PressableScale>
      {shown ? (
        <Modal
          transparent
          visible
          animationType="none"
          onRequestClose={close}
          statusBarTranslucent
          {...(WEB ? ({ "aria-label": menuLabel() } as object) : null)}
        >
          <FloatScope>
            <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={t`Close menu`} accessibilityRole="button" />
            {shown === "menu" && place ? (
              <Animated.View
                entering={reduced ? undefined : MENU_IN}
                exiting={reduced ? undefined : MENU_OUT}
                accessibilityRole="menu"
                accessibilityLabel={t`Options for ${title}`}
                onAccessibilityEscape={close}
                {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
                style={[
                  styles.menu,
                  { top: place.top, start: place.left, transformOrigin: place.above ? "bottom right" : "top right", boxShadow: elevation.lift } as object,
                ]}
              >
                <Glass style={styles.card}>
                  {items.map((it) => (
                    <MenuRow
                      key={it.key}
                      label={it.label}
                      icon={ICONS[it.key]}
                      height={itemH}
                      onPress={() => {
                        haptic("select");
                        it.run();
                      }}
                    />
                  ))}
                </Glass>
              </Animated.View>
            ) : shown === "rename" ? (
              <RenameDialog
                name={thingTitle(thing)}
                onCancel={close}
                onSave={(name) => {
                  todo?.rename(thing, name);
                  close();
                }}
              />
            ) : null}
          </FloatScope>
        </Modal>
      ) : null}
    </>
  );
}

function RenameDialog({ name, onCancel, onSave }: { name: string; onCancel: () => void; onSave: (name: string) => void }) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const [value, setValue] = useState(name);
  const input = useRef<TextInputInstance>(null);
  // a beat: the field takes focus once the dialog is on screen, so the keyboard rises with it
  useEffect(() => {
    const t = setTimeout(() => input.current?.focus(), 80);
    return () => clearTimeout(t);
  }, []);
  const length = value.trim().length;
  const tooLong = length > MAX_NAME;
  const ok = length > 0 && !tooLong;
  const over = length - MAX_NAME;
  return (
    <Dialog
      title={t`Rename task`}
      onEscape={onCancel}
      actions={[
        { label: t`Cancel`, onPress: onCancel },
        { label: t`Save`, primary: true, disabled: !ok, onPress: () => ok && onSave(value) },
      ]}
    >
      <TextInput
        ref={input}
        value={value}
        onChangeText={setValue}
        onSubmitEditing={() => ok && onSave(value)}
        selectTextOnFocus
        returnKeyType="done"
        accessibilityLabel={t`Name`}
        placeholder={t`Name`}
        placeholderTextColor={colors.text.tertiary}
        accessibilityHint={t`${MAX_NAME} characters at most`}
        style={[styles.field, { color: colors.text.primary, backgroundColor: isDark ? colors.bg.muted : colors.bg.sunken }]}
      />
      {/* the limit in view, never a cut: past it the count turns red, says by how much, and Save waits */}
      <Text variant="footnote" color={tooLong ? "danger" : "tertiary"} style={styles.count} accessibilityLiveRegion="polite">
        {tooLong ? t`${over} too many · ${length} / ${MAX_NAME}` : `${length} / ${MAX_NAME}`}
      </Text>
    </Dialog>
  );
}

const styles = StyleSheet.create({
  // a 44 pt target inside the row, the 20 pt glyph at its trailing end (its centre 12 pt from the edge)
  button: { width: 44, height: 44, alignItems: "flex-end", justifyContent: "center", paddingEnd: 2 },
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
  count: { marginTop: 8, textAlign: "right", fontVariant: ["tabular-nums"] },
  field: { height: 46, borderRadius: radius.row, paddingHorizontal: 14, fontSize: typeScale.input.fontSize },
});
