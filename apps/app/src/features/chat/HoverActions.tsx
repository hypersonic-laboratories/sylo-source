/**
 * A message's actions on a computer (the web and the desktop app, with a mouse or a trackpad): a row of small buttons beside the bubble, level
 * with its middle, while the pointer is on the message. On the outer side: right of your Sylo's messages, left of yours.
 *
 *   Sylo's:  [ bubble ]  ☺  ↩  ⋯          ⋯  ⧉  ↩  [ yours ]
 *
 * - ☺ React opens a pill of quick reactions over it; its + opens every emoji, by group, under the pill. Choosing the reaction a message has
 *   takes it back. (Yours have no React: your Sylo reacts to yours.)
 * - ↩ Reply: the composer quotes the message (./reply.ts), or the words of it the mouse has selected. ⧉ Copy (yours): the words, without their Markdown.
 * - ⋯ More: a small menu headed by the message's day and time: Copy and Share on Sylo's, then Report and Delete where they apply; Share and
 *   Delete on yours. A right-click on the bubble opens the same menu at the pointer.
 * - They stay a moment after the pointer leaves (./hover-row.ts), so the room between the bubble and them is crossed without losing them, and
 *   while a pill or menu of theirs is open. Each button names itself in the shell's tooltip, under it.
 * - The keyboard: one Tab stop a message (the row is a toolbar; the arrows move along it), which shows them; Escape closes what they opened.
 *
 * A phone, and a browser on a touch screen, keep the hold and its menu (./MessageMenu.tsx).
 */
import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, forwardRef, type RefObject, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Modal, Pressable, Text as RNText, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, FloatScope, radius, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { Glass, Text } from "@/ui";

import { type EmojiGroup, emojiGroups } from "./emoji-sets";
import { grow } from "./hold-motion";
import { menuPlace, pickerPlace, pillPlace, type Rect, type Spot } from "./hover-place";
import { hoverRow, useHoverRow } from "./hover-row";
import { MenuRow, menuKeys, useFirstItemFocus } from "./MenuRow";
import { type HeldMessage, messageActions, replyTo } from "./MessageMenu";
import { useMessageThread } from "./message-thread";
import { asEmoji, QUICK_REACTIONS, type Reaction } from "./reaction";
import { selectionIn } from "./selected-words";
import { menuTimeLabel } from "./stamps";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** A button of the row: its circle, and the row's height. */
const BUTTON = 32;
/** Between the bubble and the row: the row's own padding, so the pointer crossing it is already on the row. */
const BESIDE = 6;
/** Clear of a reaction's chip, which stands out of the bubble's end corner. */
const CHIP_ROOM = 14;
/** The pill: six reactions and the +. */
const PILL_COUNT = 6;
const CHOICE = 40;
const PILL = { width: (PILL_COUNT + 1) * CHOICE + 2 * 6 + PILL_COUNT * 2, height: CHOICE + 2 * 6 } as const;
/** The picker: eight to a row. */
const COLUMNS = 8;
const CELL = 38;
const PICKER = { width: COLUMNS * CELL + 2 * 10, height: 360 } as const;
const MENU_W = 220;
const ITEM_H = 40;
const HEAD_H = 34;

type Pop = { kind: "react" | "emoji"; button: Rect } | { kind: "more"; from: Rect | { x: number; y: number } };

export type HoverActionsHandle = {
  /** A right-click on the bubble: the menu, at the pointer. */
  openMenuAt: (x: number, y: number) => void;
};

/** React Native Web's Pressable also says whether the pointer is over it. */
type PressState = { pressed: boolean; hovered?: boolean; focused?: boolean };
const hov = (state: unknown): boolean => (state as PressState).hovered === true;

const rectOf = (node: unknown): Rect | null => {
  const el = node as { getBoundingClientRect?: () => DOMRect } | null;
  const r = el?.getBoundingClientRect?.();
  return r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
};

export const HoverActions = forwardRef<
  HoverActionsHandle,
  {
    message: Omit<HeldMessage, "frame">;
    /** The bubble itself: the words selected inside it are what its Reply quotes. */
    bubble: RefObject<unknown>;
    hasChipAtEnd?: boolean;
  }
>(function HoverActions({ message, bubble, hasChipAtEnd = false }, ref) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const thread = useMessageThread();
  const id = message.id;
  const up = useHoverRow((s) => s.shown === id || s.pinned === id);
  const [focused, setFocused] = useState(false);
  const [pop, setPop] = useState<Pop | null>(null);
  // the buttons are made the first time the message is pointed at, reached by Tab or asked for its menu, and then stay: not with the row, since a
  // scroll mounts rows by the dozen. Until then the bar is empty and holds the message's one Tab stop itself
  const [made, setMade] = useState(false);
  const focusFirst = useRef(false);
  const makeAndFocus = () => {
    focusFirst.current = true;
    setMade(true);
  };
  const barRef = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!made || !focusFirst.current) return;
    focusFirst.current = false;
    (barRef.current as unknown as HTMLElement | null)?.querySelector?.<HTMLElement>("[data-bar-button]")?.focus();
  }, [made]);
  const reactButton = useRef<ComponentRef<typeof Pressable>>(null);
  const moreButton = useRef<ComponentRef<typeof Pressable>>(null);

  const sylo = message.who === "sylo";
  const canReact = sylo && RELEASE.chat.reactions && message.reactable !== false;
  const actions = messageActions(message, thread);
  const action = (key: string) => actions.find((a) => a.key === key);
  // the menu holds what the row doesn't: never Reply (it is on the row), nor Select (a mouse selects the words where they are)
  const menuKeysFor = sylo ? ["copy", "share", "report", "delete"] : ["share", "delete"];
  const menuItems = menuKeysFor.flatMap((k) => action(k) ?? []);

  const open = (next: Pop) => {
    hoverRow.pin(id);
    setPop(next);
  };
  const close = (back?: "react" | "more") => {
    setPop(null);
    hoverRow.pin(null);
    // the focus goes back to the button that opened it, as a menu's does
    if (back) ((back === "react" ? reactButton : moreButton).current as unknown as HTMLElement | null)?.focus?.();
  };
  useImperativeHandle(ref, () => ({ openMenuAt: (x, y) => open({ kind: "more", from: { x, y } }) }));

  const openFrom = (kind: "react" | "more") => {
    const button = rectOf((kind === "react" ? reactButton : moreButton).current);
    if (button === null) return;
    open(kind === "react" ? { kind, button } : { kind, from: button });
  };

  // read as the press begins, since the browser drops its selection before the press ends; a screen reader's press has no beginning, and reads it then
  const selected = useRef<string | null>(null);
  const reply = {
    key: "reply",
    label: t`Reply`,
    icon: sym("arrowshape.turn.up.left", "reply"),
    run: () => {
      const words = selected.current ?? selectionIn(bubble.current);
      selected.current = null;
      replyTo(message, thread, words);
    },
  };
  const buttons: { key: string; label: string; icon: SymbolViewProps["name"]; ref?: typeof reactButton; run: () => void }[] = sylo
    ? [
        ...(canReact ? [{ key: "react", label: t`React`, icon: sym("face.smiling", "mood"), ref: reactButton, run: () => openFrom("react") }] : []),
        ...(action("reply") ? [reply] : []),
        ...(menuItems.length > 0 ? [{ key: "more", label: t`More`, icon: sym("ellipsis", "more_horiz"), ref: moreButton, run: () => openFrom("more") }] : []),
      ]
    : [
        ...(menuItems.length > 0 ? [{ key: "more", label: t`More`, icon: sym("ellipsis", "more_horiz"), ref: moreButton, run: () => openFrom("more") }] : []),
        ...(action("copy") ? [{ key: "copy", label: t`Copy`, icon: sym("doc.on.doc", "content_copy"), run: () => action("copy")?.run() }] : []),
        ...(action("reply") ? [reply] : []),
      ];
  const shown = up || focused || pop !== null;
  if (shown && !made) setMade(true);
  // the arrows move along the row, as a toolbar's do; Tab leaves it
  const onKeyDown = (e: { key: string; currentTarget: unknown; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[data-bar-button]")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    all[(at + step + all.length) % all.length]?.focus();
  };
  if (buttons.length === 0) return null;

  return (
    <>
      <View
        ref={barRef}
        // not made yet, it is one control that opens the message's options (a screen reader reading the page meets that, not an empty toolbar)
        role={made ? "toolbar" : "button"}
        aria-label={made ? (sylo ? t`Message actions` : t`Your message’s actions`) : t`Message options`}
        // unseen, it takes no pointer (a click there reaches what is under it) but stays one Tab stop, which shows it
        style={[
          styles.bar,
          sylo ? { left: "100%", paddingLeft: BESIDE + (hasChipAtEnd ? CHIP_ROOM : 0) } : { right: "100%", paddingRight: BESIDE },
          { opacity: shown ? 1 : 0, pointerEvents: shown ? "auto" : "none" } as object,
          styles.fade,
        ]}
        {...({ onKeyDown } as object)}
        // not made yet: the bar is the Tab stop, and reaching it (or a screen reader's press) makes the buttons and hands the focus to the first
        {...(made
          ? null
          : ({
              tabIndex: 0,
              onFocus: makeAndFocus,
              onClick: makeAndFocus,
            } as object))}
      >
        {!made
          ? null
          : buttons.map((b, i) => (
              <Pressable
                key={b.key}
                ref={b.ref}
                onPressIn={() => {
                  selected.current = selectionIn(bubble.current);
                }}
                onPress={b.run}
                accessibilityRole="button"
                accessibilityLabel={b.label}
                onFocus={(e) => setFocused((e.nativeEvent.target as unknown as HTMLElement).matches?.(":focus-visible") ?? true)}
                onBlur={() => setFocused(false)}
                // the shell's tooltip names it, under it (nav/sylonav/ShellTip.web.tsx); one Tab stop for the row
                {...({ dataSet: { tip: b.label, tipSide: "bottom", barButton: "" }, tabIndex: i === 0 ? 0 : -1 } as object)}
                style={(state) => [
                  styles.button,
                  hov(state) || (pop !== null && b.key === (pop.kind === "more" ? "more" : "react")) ? { backgroundColor: colors.bg.muted } : null,
                ]}
              >
                {(state) => <SymbolView name={b.icon} size={19} tintColor={hov(state) ? colors.text.primary : colors.text.secondary} />}
              </Pressable>
            ))}
      </View>
      {pop ? <Pops pop={pop} message={message} menuItems={menuItems} onPick={setPop} onClose={close} /> : null}
    </>
  );
});

/** What the row opened: the pill (and the picker under it), or the menu. Over the page, with a click anywhere else closing it. */
function Pops({
  pop,
  message,
  menuItems,
  onPick,
  onClose,
}: {
  pop: Pop;
  message: Omit<HeldMessage, "frame">;
  menuItems: ReturnType<typeof messageActions>;
  onPick: (next: Pop) => void;
  onClose: (back?: "react" | "more") => void;
}) {
  const { elevation } = useTheme();
  const view = useWindowDimensions();
  const reduced = useReducedMotion();
  const thread = useMessageThread();
  const current = message.reaction ? asEmoji(message.reaction) : undefined;
  const back = pop.kind === "more" ? "more" : "react";
  const label = pop.kind === "more" ? t`Message options` : t`Reactions`;
  useFirstItemFocus(label);

  const choose = (r: Reaction) => {
    onClose("react");
    thread.store.getState().react(message.id, r === current ? null : r);
  };

  let body: React.ReactNode;
  if (pop.kind === "more") {
    const height = HEAD_H + menuItems.length * ITEM_H + 12;
    const at = menuPlace(pop.from, { width: MENU_W, height }, view);
    body = (
      <Animated.View
        entering={reduced ? undefined : grow()}
        role="menu"
        {...({ onKeyDown: menuKeys } as object)}
        style={[
          styles.float,
          styles.menuShape,
          { left: at.left, top: at.top, width: MENU_W, boxShadow: elevation.lift, transformOrigin: "top right" } as object,
        ]}
      >
        <Glass style={styles.menu}>
          {message.said === undefined ? null : (
            <View style={styles.head}>
              <Text variant="footnote" color="tertiary" numberOfLines={1}>
                {menuTimeLabel(message.said, Date.now())}
              </Text>
            </View>
          )}
          {menuItems.map((it) => (
            <MenuRow
              key={it.key}
              label={it.label}
              icon={it.icon}
              danger={it.danger}
              height={ITEM_H}
              onPress={() => {
                // the clipboard and the browser's share sheet need the click itself; the rest runs once the menu has gone
                if (it.inClick) {
                  it.run();
                  onClose("more");
                } else {
                  onClose("more");
                  it.run();
                }
              }}
            />
          ))}
        </Glass>
      </Animated.View>
    );
  } else {
    const pill = pillPlace(pop.button, PILL, view);
    body = (
      <>
        <Animated.View
          entering={reduced ? undefined : grow()}
          role="menu"
          aria-label={t`Reactions`}
          {...({ onKeyDown: pillKeys } as object)}
          style={[
            styles.float,
            styles.pillShape,
            {
              left: pill.left,
              top: pill.top,
              width: PILL.width,
              boxShadow: elevation.lift,
              transformOrigin: pill.above ? "bottom left" : "top left",
            } as object,
          ]}
        >
          <Glass style={styles.pill}>
            {QUICK_REACTIONS.slice(0, PILL_COUNT).map((r) => (
              <Choice key={r} reaction={r} chosen={r === current} onChoose={choose} />
            ))}
            <PlusChoice open={pop.kind === "emoji"} onPress={() => onPick({ kind: pop.kind === "emoji" ? "react" : "emoji", button: pop.button })} />
          </Glass>
        </Animated.View>
        {pop.kind === "emoji" ? (
          <Picker at={pickerPlace(pill, PILL, PICKER, view)} reduced={reduced} above={pill.above} current={current} onChoose={choose} />
        ) : null}
      </>
    );
  }

  return (
    <Modal transparent visible animationType="none" onRequestClose={() => onClose(back)} {...({ "aria-label": label } as object)}>
      <FloatScope>
        <View style={StyleSheet.absoluteFill}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => onClose()} accessible={false} importantForAccessibility="no" />
          {body}
        </View>
      </FloatScope>
    </Modal>
  );
}

/** The pill's keys: the arrows move along it and wrap; Home and End go to its ends. */
function pillKeys(e: { key: string; currentTarget: unknown; preventDefault: () => void }) {
  const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitem"]')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to =
    e.key === "ArrowRight"
      ? (at + 1) % items.length
      : e.key === "ArrowLeft"
        ? (at - 1 + items.length) % items.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : -1;
  if (to < 0) return;
  e.preventDefault();
  items[to]?.focus();
}

function Choice({ reaction, chosen, onChoose, size = CHOICE }: { reaction: Reaction; chosen: boolean; onChoose: (r: Reaction) => void; size?: number }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={() => onChoose(reaction)}
      accessibilityRole="menuitem"
      accessibilityLabel={t`React ${reaction}`}
      accessibilityState={{ selected: chosen }}
      style={(state) => [
        styles.choice,
        { width: size, height: size, borderRadius: size / 2 },
        chosen ? { backgroundColor: colors.accent.subtle } : hov(state) ? { backgroundColor: colors.bg.muted } : null,
      ]}
    >
      <RNText style={[styles.emoji, size < CHOICE ? styles.emojiSmall : null]}>{reaction}</RNText>
    </Pressable>
  );
}

function PlusChoice({ open, onPress }: { open: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="menuitem"
      accessibilityLabel={open ? t`Fewer reactions` : t`More reactions`}
      accessibilityState={{ expanded: open }}
      style={(state) => [styles.choice, styles.plus, { backgroundColor: hov(state) || open ? colors.border.default : colors.bg.muted }]}
    >
      <SymbolView name={sym(open ? "xmark" : "plus", open ? "close" : "add")} size={18} weight="medium" tintColor={colors.text.secondary} />
    </Pressable>
  );
}

/** Every emoji, by group: the tabs jump to a group, and the tab of the group in view is lit. */
function Picker({
  at,
  reduced,
  above,
  current,
  onChoose,
}: {
  at: Spot;
  reduced: boolean;
  above: boolean;
  current: Reaction | undefined;
  onChoose: (r: Reaction) => void;
}) {
  const { colors, elevation } = useTheme();
  const groups = emojiGroups();
  const scroll = useRef<ScrollView>(null);
  const tops = useRef<number[]>([]);
  const [lit, setLit] = useState(0);
  return (
    <Animated.View
      entering={reduced ? undefined : grow()}
      style={[
        styles.float,
        styles.pickerShape,
        {
          left: at.left,
          top: at.top,
          width: PICKER.width,
          height: PICKER.height,
          boxShadow: elevation.lift,
          transformOrigin: above ? "bottom left" : "top left",
        } as object,
      ]}
    >
      <Glass style={styles.picker}>
        <View style={[styles.tabs, { borderBottomColor: colors.border.subtle }]} role="tablist">
          {groups.map((g, i) => (
            <Pressable
              key={g.tab}
              onPress={() => {
                setLit(i);
                scroll.current?.scrollTo({ y: tops.current[i] ?? 0, animated: !reduced });
              }}
              accessibilityRole="tab"
              accessibilityLabel={g.title}
              accessibilityState={{ selected: i === lit }}
              style={(state) => [styles.tab, i === lit || hov(state) ? { backgroundColor: colors.bg.muted } : null]}
            >
              <RNText style={styles.tabGlyph}>{g.tab}</RNText>
            </Pressable>
          ))}
        </View>
        <ScrollView
          ref={scroll}
          // no bar: a browser's own takes the width of the eighth column
          showsVerticalScrollIndicator={false}
          style={styles.grow}
          contentContainerStyle={styles.groups}
          scrollEventThrottle={32}
          onScroll={(e) => {
            const y = e.nativeEvent.contentOffset.y + 8;
            let at = 0;
            tops.current.forEach((top, i) => {
              if (y >= top) at = i;
            });
            if (at !== lit) setLit(at);
          }}
        >
          {groups.map((g: EmojiGroup, i) => (
            <View
              key={g.tab}
              onLayout={(e) => {
                tops.current[i] = e.nativeEvent.layout.y;
              }}
            >
              <Text variant="footnote" color="tertiary" style={styles.groupTitle}>
                {g.title}
              </Text>
              <View style={styles.grid} role="menu" aria-label={g.title}>
                {g.emoji.map((r) => (
                  <Choice key={r} reaction={r} chosen={r === current} onChoose={onChoose} size={CELL} />
                ))}
              </View>
            </View>
          ))}
        </ScrollView>
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // level with the bubble's middle, however tall it is
  bar: { position: "absolute", top: "50%", marginTop: -BUTTON / 2, flexDirection: "row", alignItems: "center", gap: 2 },
  fade: { transitionProperty: "opacity", transitionDuration: `${duration.fast}ms`, transitionTimingFunction: cssEase.out } as object,
  button: { width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2, alignItems: "center", justifyContent: "center", cursor: "pointer" } as object,
  float: { position: "absolute" },
  menuShape: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  menu: { paddingTop: 4, paddingBottom: 6, borderRadius: radius.card },
  head: { height: HEAD_H, justifyContent: "center", paddingHorizontal: 18 },
  pillShape: { borderRadius: radius.full, overflow: "hidden" },
  pill: { flexDirection: "row", alignItems: "center", gap: 2, padding: 6, borderRadius: radius.full },
  choice: { alignItems: "center", justifyContent: "center", cursor: "pointer" } as object,
  plus: { width: CHOICE, height: CHOICE, borderRadius: CHOICE / 2 },
  emoji: { fontSize: 24, lineHeight: 30, textAlign: "center" },
  emojiSmall: { fontSize: 22, lineHeight: 28 },
  pickerShape: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  picker: { flex: 1, borderRadius: radius.card },
  tabs: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center", cursor: "pointer" } as object,
  tabGlyph: { fontSize: 18, lineHeight: 22 },
  grow: { flex: 1 },
  groups: { paddingHorizontal: 10, paddingBottom: 10 },
  groupTitle: { paddingTop: 10, paddingBottom: 6, paddingHorizontal: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap" },
});
