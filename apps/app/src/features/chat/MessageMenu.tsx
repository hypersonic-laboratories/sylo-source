/**
 * Holding a message: the screen dims, the bubble rises out of it, a glass bar of reactions comes up over it (Sylo's messages), and a
 * glass menu of what you can do with it hangs under it: Reply, Copy, Select, Share, and Report on Sylo's. Like the system's context
 * menus, the three stay together and move as one: a bubble too low for the menu under it moves up, one too tall shows its top, and as
 * the menu closes they shrink back and the bubble glides home. Nothing sits under the bubbles any more; all of it is here, and in the
 * bubble's accessibility actions.
 *
 *   {held ? <MessageMenu held={held} name={name} onShow={…} onRestore={…} onClose={…} bubble={…} /> : null}
 *
 * - Reply: the composer shows the message you're answering, and your next message goes out quoting it (./reply.ts).
 * - Copy and Share hand over the words without their Markdown; Select makes them selectable in place, in the bubble.
 * - Report opens /report-reply (Google Play's AI-generated-content policy and App Store 1.2 ask for it inside the app).
 * - The bar's reactions are one tap each, as many as fit; + opens the rest. Choosing the reaction a message already has takes it back.
 * - What you choose runs once the menu has gone, so nothing moves under the bubble as it lands.
 * - Smooth because it starts when it can be seen: the dim, the bubble's glide and the bar and card growing in begin together, on the UI thread,
 *   the moment the menu is on screen (the Modal's onShow), and the bubble in the list hides in that same frame (`veil`). They used to start as the
 *   menu was mounted, which on a phone is a good part of a second before the Modal is presented: most of the glide had run unseen, and the
 *   menu arrived in two jumps. Closing runs them back the same way, and the bubble shows again in the frame its copy lands.
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, Text as RNText, Share, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN, scheduleOnUI } from "react-native-worklets";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import { announce, FloatScope, haptic, radius, tween, typeScale, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useShell } from "@/nav/accessory/store";
import { RELEASE } from "@/release";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Backdrop, Glass, PressableScale, Text, useLiquidGlass } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { copyMessageWords } from "./copy-message";
import { deleteItems } from "./delete-message";
import { BAR_H, BAR_PAD, barFit, CARD_PAD, CARD_W, CHOICE, EDGE, GAP, type HeldFrame, heldPlace, ITEM_H, TIME_H } from "./held-place";
import { CLOSE_MS, DIM, DIM_MS, grow, OPEN_MS, shrink } from "./hold-motion";
import { canDeleteLive } from "./live-chat";
import { MenuRow, menuKeys, useFirstItemFocus } from "./MenuRow";
import { bumpComposerFocus, type MessageThread, useMessageThread } from "./message-thread";
import { asEmoji, MORE_REACTIONS, QUICK_REACTIONS, type Reaction } from "./reaction";
import { setReference } from "./reference-actions";
import { plainText, replyInput } from "./reply";
import { offersSelect } from "./select-start";
import { stampLabel } from "./stamps";
import { useChat } from "./store";
import type { ThreadStore } from "./thread-scope";

const WEB = Platform.OS === "web";
const IOS = Platform.OS === "ios";
const MENU_KEYS = WEB ? ({ onKeyDown: menuKeys } as object) : null;
const menuLabel = (): string => t`Message options`;
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** A held bubble: whose it is, its words, where it sits on screen (window points), and your reaction on it. */
export type HeldMessage = {
  /** The row's id in the list: select and report go by it. A reply names the message by `messageIdOf` (./reply.ts), which is `serverId` when there is one. */
  id: string;
  /** The id the thread keeps a reply of your Sylo's under, once it has one (the row of a bubble grown out of the typing dots has another `id`). */
  serverId?: string;
  who: "sylo" | "you";
  text: string;
  /** What a reply quotes when there are no words to quote: a voice message, a picture or a file. */
  quoteAs?: string;
  frame: HeldFrame;
  reaction?: Reaction;
  /** Its place in your Sylo's record, once it has one: Delete (./delete-message.ts) names the message by it. */
  seq?: number;
  /** Every message a joined old reply is made of (./legacy-split): Delete names them all. */
  seqs?: readonly number[];
  /** How many pictures and files it carries, so Delete's confirm can say they leave the Library too. */
  attached?: number;
  /** False for a live message not yet in your Sylo's transcript: nothing can name it, so it shows no bar of reactions. */
  reactable?: boolean;
  /** Report is offered on Sylo's replies (not its first-run greeting). */
  reportable?: boolean;
  /** The keyboard's height when the menu opened: on iOS it stays up over the menu. */
  keyboard?: number;
  /** When it was said, if the thread knows: the menu's last line says it (the phone's way to a message's own time, as the web's hover is). */
  said?: number;
  /** Where the hold began, on the screen: Select starts on the word under it. */
  at?: { x: number; y: number };
};

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function MessageMenu(props: Parameters<typeof MessageMenuLayer>[0]) {
  return (
    <FloatScope>
      <MessageMenuLayer {...props} />
    </FloatScope>
  );
}

function MessageMenuLayer({
  held,
  name,
  onShow,
  onRestore,
  onClose,
  bubble,
  veil,
}: {
  held: HeldMessage;
  name: string;
  /** The menu is on screen: the bubble in the list hides under its lifted copy. */
  onShow: () => void;
  /** The copy has glided back onto the bubble: the bubble shows again, and the menu leaves on the next frame. */
  onRestore: () => void;
  onClose: () => void;
  bubble: ReactNode;
  /**
   * The held bubble's opacity in the list, where its holder has one: hidden and shown again on the UI thread, in the very frames the copy covers it
   * and lands back on it (`onShow` and `onRestore` still come, a frame or two later, from JavaScript).
   */
  veil?: SharedValue<number>;
}) {
  useLanguageUpdates();
  const { colors, elevation, isDark } = useTheme();
  const thread = useMessageThread();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const [more, setMore] = useState(false);
  const [gone, setGone] = useState(false);
  // a sticker's celebration never covers the menu: it waits until the menu has gone
  useHoldCelebrations("menu", !gone);
  // what was chosen runs once the menu has gone (on iOS once UIKit has dismissed it, so a share sheet has a screen to present from)
  const after = useRef<(() => void) | null>(null);
  const ending = useRef(false);

  const sylo = held.who === "sylo";
  const bar = sylo && RELEASE.chat.reactions && held.reactable !== false;
  const items = messageActions(held, thread);
  // rows grow with the text, up to the label's own cap
  const itemH = Math.max(ITEM_H, Math.ceil(typeScale.body.lineHeight * Math.min(fontScale, 2)) + 18);

  const room = { top: insets.top, bottom: Math.max(insets.bottom, held.keyboard ?? 0) };
  const { top, shown, barTop, cardTop } = heldPlace(
    held.frame,
    { withBar: bar, items: items.length, itemH, extra: held.said === undefined ? 0 : TIME_H },
    screen,
    room,
  );
  const cardLeft = sylo ? Math.max(EDGE, held.frame.x) : Math.min(screen.width - CARD_W - EDGE, held.frame.x + held.frame.width - CARD_W);
  const fit = barFit(screen.width, QUICK_REACTIONS.length);
  const quick = QUICK_REACTIONS.slice(0, fit.shown);
  const rest = [...QUICK_REACTIONS.slice(fit.shown), ...MORE_REACTIONS];
  const barW = fit.width;
  const barLeft = Math.min(Math.max(EDGE, held.frame.x), screen.width - barW - EDGE);
  const current = held.reaction ? asEmoji(held.reaction) : undefined;

  // the bubble, its bar and its menu move as one, from where the bubble sat to where the three fit, and back as the menu closes; the bar and
  // the card grow in from their corners as they go (`grown`, 0 to 1). Everything waits for the menu to be on screen (`begin`)
  const from = reduced ? 0 : held.frame.y - top;
  const lift = useSharedValue(from);
  const dim = useSharedValue(0);
  const grown = useSharedValue(reduced ? 1 : 0);
  const began = useRef(false);
  const begin = () => {
    if (began.current || ending.current) return;
    began.current = true;
    onShow();
    scheduleOnUI(() => {
      "worklet";
      // the copy is drawn over the bubble from here: the bubble in the list goes in this frame, not a JavaScript render later
      veil?.set(0);
      dim.set(withTiming(1, tween(DIM_MS, "out")));
      grown.set(withTiming(1, tween(OPEN_MS, "out")));
      lift.set(withTiming(0, tween(OPEN_MS, "out")));
    });
  };
  // a Modal that never says it is shown (it should; nothing to wait for on the web, which mounts it at once) still opens
  useEffect(() => {
    const timer = setTimeout(begin, WEB ? 0 : 400);
    return () => clearTimeout(timer);
    // once, as it mounts
  }, []);
  const cluster = useAnimatedStyle(() => ({ transform: [{ translateY: lift.get() }] }));
  const dimmed = useAnimatedStyle(() => ({ opacity: dim.get() }));
  // grown in from its corner, as the system's menus are. Liquid Glass draws nothing right under a parent that is fading (it shows as clear
  // glass, the words behind it showing through, and stays so), so there it grows by scale alone, from further in; elsewhere it fades up as it
  // grows, from 0.9
  const liquid = useLiquidGlass();
  const growing = useAnimatedStyle(() =>
    liquid ? { transform: [{ scale: 0.5 + 0.5 * grown.get() }] } : { opacity: grown.get(), transform: [{ scale: 0.9 + 0.1 * grown.get() }] },
  );
  // the grid of every reaction grows in by itself when + opens it (its own scale, which a style here would fight); as the menu closes it fades
  // with the rest, where its glass can fade
  const fading = useAnimatedStyle(() => (liquid ? {} : { opacity: grown.get() }));
  // VoiceOver hears which message the menu is for (TalkBack: the live region below)
  useEffect(() => {
    announce(sylo ? t`Options for ${name}’s message` : t`Options for your message`, { shownIn: "live-region" });
  }, [sylo, name]);
  useFirstItemFocus(menuLabel());

  const finish = () => {
    const run = after.current;
    after.current = null;
    onClose();
    run?.();
  };
  const closed = () => {
    onRestore();
    requestAnimationFrame(() => (IOS ? setGone(true) : finish()));
  };
  const close = (then?: () => void) => {
    if (ending.current) return;
    ending.current = true;
    after.current = then ?? null;
    // nothing of React's changes as it closes (a render here held the first frames of the motion back, and it closed in a jump): a press
    // meanwhile meets `ending`, and the menu goes whole once the copy has landed
    scheduleOnUI(() => {
      "worklet";
      grown.set(withTiming(0, tween(CLOSE_MS, "out")));
      lift.set(withTiming(from, tween(CLOSE_MS, "out")));
      dim.set(
        withTiming(0, tween(CLOSE_MS, "out"), (done) => {
          "worklet";
          if (!done) return;
          // the copy has landed on the bubble: the bubble shows again in this frame, under it, and the menu goes after
          veil?.set(1);
          scheduleOnRN(closed);
        }),
      );
    });
  };
  const choose = (r: Reaction) => {
    haptic("select");
    close(() => thread.store.getState().react(held.id, r === current ? null : r));
  };

  return (
    <Modal
      transparent
      visible={!gone}
      animationType="none"
      onShow={begin}
      onDismiss={finish}
      onRequestClose={() => close()}
      statusBarTranslucent
      {...(WEB ? ({ "aria-label": menuLabel() } as object) : null)}
    >
      <View style={StyleSheet.absoluteFill}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: isDark ? DIM.dark : DIM.light }, dimmed]} pointerEvents="none" />
        {/* no control on the web, so focus starts on the menu; VoiceOver's Close menu is the last element instead */}
        {WEB ? (
          <Backdrop color="transparent" onPress={() => close()} />
        ) : (
          <Pressable style={StyleSheet.absoluteFill} onPress={() => close()} accessible={false} importantForAccessibility="no" />
        )}

        <Animated.View pointerEvents="box-none" style={[StyleSheet.absoluteFill, cluster]} onAccessibilityEscape={() => close()}>
          {bar ? (
            <Animated.View
              accessibilityRole="menu"
              accessibilityLabel={t`Reactions`}
              {...MENU_KEYS}
              style={[
                styles.lift,
                styles.round,
                { top: barTop, left: barLeft, width: barW, boxShadow: elevation.lift, transformOrigin: "bottom left" } as object,
                growing,
              ]}
            >
              <Glass style={styles.bar}>
                {quick.map((r) => (
                  <EmojiChoice key={r} reaction={r} chosen={r === current} onChoose={choose} />
                ))}
                <PressableScale
                  onPress={() => {
                    haptic("select");
                    setMore((m) => !m);
                  }}
                  pressScale="pressSmall"
                  accessibilityRole="button"
                  accessibilityLabel={more ? t`Fewer reactions` : t`More reactions`}
                  accessibilityState={{ expanded: more }}
                  style={[styles.plus, { backgroundColor: colors.bg.muted }]}
                >
                  <SymbolView name={sym(more ? "xmark" : "plus", more ? "close" : "add")} size={17} weight="medium" tintColor={colors.text.secondary} />
                </PressableScale>
              </Glass>
            </Animated.View>
          ) : null}

          {bar && more ? (
            <Animated.View
              entering={reduced ? undefined : grow()}
              exiting={reduced ? undefined : shrink()}
              style={[
                styles.lift,
                styles.moreShape,
                { top: barTop + BAR_H + GAP, left: barLeft, width: barW, boxShadow: elevation.lift, transformOrigin: "top left" } as object,
                fading,
              ]}
            >
              <Glass style={styles.more}>
                {rest.map((r) => (
                  <EmojiChoice key={r} reaction={r} chosen={r === current} onChoose={choose} />
                ))}
              </Glass>
            </Animated.View>
          ) : (
            <Animated.View
              accessibilityRole="menu"
              {...MENU_KEYS}
              style={[
                styles.lift,
                styles.cardShape,
                { top: cardTop, left: cardLeft, width: CARD_W, boxShadow: elevation.lift, transformOrigin: sylo ? "top left" : "top right" } as object,
                growing,
              ]}
            >
              <Glass style={styles.card}>
                {items.map((it) => (
                  <MenuRow
                    key={it.key}
                    label={it.label}
                    icon={it.icon}
                    danger={it.danger}
                    height={itemH}
                    onPress={() => {
                      haptic("select");
                      if (WEB && it.inClick) {
                        it.run();
                        close();
                      } else close(it.run);
                    }}
                  />
                ))}
                {held.said === undefined ? null : (
                  <View style={styles.said}>
                    <Text variant="footnote" color="tertiary" numberOfLines={1} maxFontSizeMultiplier={1.4}>
                      {stampLabel(held.said, Date.now())}
                    </Text>
                  </View>
                )}
              </Glass>
            </Animated.View>
          )}

          {/* after the menus, so the web's first focus is a menu item even when the reply holds a link (they draw over it) */}
          <Lifted who={held.who} top={top} left={held.frame.x} width={held.frame.width} height={shown}>
            {bubble}
          </Lifted>
        </Animated.View>

        {Platform.OS === "android" ? (
          <Text style={styles.offscreen} accessibilityLiveRegion="polite">
            {sylo ? t`Options for ${name}’s message` : t`Options for your message`}
          </Text>
        ) : null}
        {/* VoiceOver and TalkBack reach Close last, as the system's menus end with Dismiss */}
        {WEB ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t`Close menu`}
            onPress={() => close()}
            style={[styles.srClose, { bottom: insets.bottom + EDGE }]}
          />
        )}
      </View>
    </Modal>
  );
}

export type MessageAction = {
  key: "reply" | "copy" | "select" | "share" | "report" | "delete";
  label: string;
  icon: SymbolViewProps["name"];
  danger?: boolean;
  /** The web runs it in the click itself, as the clipboard and the browser's share sheet need; it moves nothing under the menu. */
  inClick?: true;
  run: () => void;
};

/**
 * Replying: the composer shows the message you're answering, and your next message goes out quoting it. The menu's Reply and the swipe. With words
 * `selected` in it (Select's Reply, the pointer's row over a selection), those are what it quotes, in a thread that takes such a reply (./store.ts
 * `selectReply`).
 */
export function replyTo(message: Pick<HeldMessage, "id" | "serverId" | "who" | "text" | "quoteAs">, thread?: MessageThread, selected = ""): void {
  const takesPart = thread === undefined || thread.store.getState().selectReply !== undefined;
  const input = replyInput(message, takesPart ? selected : "");
  if (input === null) return;
  setReference(input, thread?.reference());
  // the composer takes focus, as Ask does from another tab
  (thread?.focus ?? bumpComposerFocus)();
}

/** What you can do with a message: the menu's items, and the bubble's accessibility actions (VoiceOver, TalkBack). */
export function messageActions(message: Omit<HeldMessage, "frame"> & { frame?: HeldFrame }, thread?: MessageThread): MessageAction[] {
  if (thread?.actions !== undefined) return [...thread.actions(message.id)];
  const words = plainText(message.text);
  const all: MessageAction[] = [
    {
      key: "reply",
      label: t`Reply`,
      icon: sym("arrowshape.turn.up.left", "reply"),
      run: () => replyTo(message, thread),
    },
    {
      key: "copy",
      label: t`Copy`,
      icon: sym("doc.on.doc", "content_copy"),
      inClick: true,
      run: () => void copyWords(words),
    },
    {
      key: "select",
      label: t`Select`,
      icon: sym("selection.pin.in.out", "select_all"),
      run: () =>
        (thread?.store ?? (useChat as unknown as ThreadStore))
          .getState()
          .setSelecting(message.id, message.at, message.frame ?? null, (selected) => replyTo(message, thread, selected)),
    },
    { key: "share", label: t`Share`, icon: sym("square.and.arrow.up", "share"), inClick: true, run: () => void share(words) },
    ...(message.who === "sylo" && message.reportable && (thread?.can.report ?? true)
      ? [
          {
            key: "report" as const,
            label: t`Report`,
            icon: sym("flag", "flag"),
            danger: true,
            run: () => router.push({ pathname: "/report-reply", params: { id: message.id } }),
          },
        ]
      : []),
  ];
  // your own words: Reply (the swipe does it too: a reply to yourself says "You replied to yourself"), Copy, Select and Share
  // (Select has words to select: a picture or a voice message with none offers the rest)
  const shown = offersSelect(message.who, words) ? all : all.filter((x) => x.key !== "select");
  // last, in red: for both authors, once the message is in your Sylo's record and the connection takes it (./delete-message.ts)
  return [...shown, ...(thread?.can.remove === false ? [] : deleteItems(message, canDeleteLive()))];
}

/** The held bubble, lit above the dim at its own size, in its own shape (its tail corner too); a tall one shows its top. */
function Lifted({
  who,
  top,
  left,
  width,
  height,
  children,
}: {
  who: HeldMessage["who"];
  top: number;
  left: number;
  width: number;
  height: number;
  children: ReactNode;
}) {
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.lifted, who === "sylo" ? styles.tailStart : styles.tailEnd, { top, left, width, maxHeight: height }]}
    >
      {children}
    </View>
  );
}

function EmojiChoice({ reaction, chosen, onChoose }: { reaction: Reaction; chosen: boolean; onChoose: (r: Reaction) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={() => onChoose(reaction)}
      pressScale="pressSmall"
      accessibilityRole="menuitem"
      accessibilityLabel={t`React ${reaction}`}
      accessibilityState={{ selected: chosen }}
      style={[styles.choice, chosen ? { backgroundColor: colors.accent.subtle } : null]}
    >
      <RNText style={styles.emoji} allowFontScaling={false}>
        {reaction}
      </RNText>
    </PressableScale>
  );
}

/**
 * The words to the clipboard, from the tap itself. The web shows what happened under the chat (a phone's system and VoiceOver say it); a refusal offers
 * "Tap to copy" there (`copyWordsAgain`).
 */
function copyWords(words: string, again = false) {
  return copyMessageWords(
    words,
    {
      write: writeDeviceClipboard,
      announce,
      say: (note) => useShell.setState({ chatNote: note.words, chatNoteAgain: note.again }),
      isWeb: WEB,
    },
    again,
  );
}

/** The note's "Tap to copy": a new tap, so the write is made again now. */
export function copyWordsAgain(words: string) {
  return copyWords(words, true);
}

/** The system's share sheet with the words; on the web, the browser's, or the clipboard where it has none. */
async function share(words: string) {
  if (WEB) {
    const nav = globalThis.navigator as Navigator | undefined;
    if (nav?.share) {
      await nav.share({ text: words }).catch(() => {});
      return;
    }
    await copyWords(words);
    return;
  }
  await Share.share({ message: words }).catch(() => {});
}

const styles = StyleSheet.create({
  // what moves and casts the shadow, the glass's shape: the glass inside it is never faded by itself. Drawn over the lifted bubble
  // (the + grid covers it), which comes after them only so the web's first focus is a menu item
  lift: { position: "absolute", zIndex: 1 },
  round: { borderRadius: radius.full },
  moreShape: { borderRadius: radius.card },
  cardShape: { borderRadius: radius.panel },
  bar: { height: BAR_H, paddingHorizontal: BAR_PAD, flexDirection: "row", alignItems: "center", borderRadius: radius.full },
  more: { flexDirection: "row", flexWrap: "wrap", padding: BAR_PAD, borderRadius: radius.card },
  choice: { width: CHOICE, height: CHOICE, borderRadius: CHOICE / 2, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: 26, lineHeight: 32, textAlign: "center" },
  // centred in its 40 pt slot: 8 from the bar's end, concentric with its rounded end
  plus: { width: CHOICE - 4, height: CHOICE - 4, borderRadius: (CHOICE - 4) / 2, alignItems: "center", justifyContent: "center", marginHorizontal: 2 },
  card: { paddingVertical: CARD_PAD, borderRadius: radius.panel },
  said: { height: TIME_H, justifyContent: "center", paddingHorizontal: 16 },
  lifted: { position: "absolute", overflow: "hidden", borderRadius: radius.bubble, borderCurve: "continuous" },
  tailStart: { borderBottomStartRadius: radius.tag },
  tailEnd: { borderBottomEndRadius: radius.tag },
  offscreen: { position: "absolute", width: 1, height: 1, opacity: 0 },
  srClose: { position: "absolute", left: EDGE, width: 1, height: 1 },
});
