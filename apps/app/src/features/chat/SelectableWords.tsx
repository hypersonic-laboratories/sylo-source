/**
 * A message's words, selectable in place (its menu's Select): no sheet and no copy of the text, the bubble stays
 * where it was, and the system's own handles and toolbar (Copy, Select all, Look up) work on it. Tap Done, Back or Escape to end it
 * (the thread's own store, ./store.ts `setSelecting`).
 *
 *   <SelectableWords text={plainText(turn.text)} at={useThread((s) => s.selectAt)} />
 *
 * - The web: the page's own text selection, already over the word that was held (`useWordSelectedAt`).
 * - iOS: a read-only text field, the only native view that selects a range of text with handles, with the held word selected.
 * - Android: selectable text (a real TextView), and the native module (modules/sylo-select) replays the hold on the word that was held: the
 *   system's own selection starts at once, with its handles and Copy / Select all / Share toolbar. It ends with the toolbar (a
 *   tap away, Copy, Back). The bubble holds no press of its own while Select is on (Holdable `selecting`): that press would
 *   take the touches the selection's handles need. A binary built before the module existed has only the system's touch and hold.
 */
import { type ComponentRef, createContext, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { findNodeHandle, type LayoutChangeEvent, Platform, Text as RNText, StyleSheet, TextInput, View } from "react-native";

import { typeStyle, useTheme } from "@/design";
import { withAlpha } from "@/design/color";
import { Text } from "@/ui";

import { SyloSelect } from "../../../modules/sylo-select";
import { argbOf, indexAtPoint, type LaidLine, pointNow, type TextRange, wordRangeAt } from "./select-start";
import { offerSelected } from "./selected-words";
import { useThread, useThreadStore } from "./thread-scope";

const BODY = typeStyle("body");

type Point = { x: number; y: number };

/** The held bubble's own box (Messages' Holdable gives it while Select is on): where the hold was is measured from its corner, wherever the list has it now. */
export const BubbleBox = createContext<RefObject<ComponentRef<typeof View> | null> | null>(null);

export function SelectableWords({ text, at = null, color }: { text: string; at?: Point | null; color?: string }) {
  const { colors } = useTheme();
  const ink = color ?? colors.text.primary;
  // the highlight is the app's own (Settings → Appearance): a wash of the accent over your Sylo's grey, a darker veil over your own accent
  // bubble (white words stay legible); iOS's field takes the accent whole, as its selection is a tint
  const highlight = color ? "rgba(0, 0, 0, 0.3)" : Platform.OS === "ios" ? colors.accent.solid : withAlpha(colors.accent.solid, 0.3);
  if (Platform.OS === "ios") return <FieldWords text={text} at={at} ink={ink} highlight={highlight} />;
  if (Platform.OS === "android" && SyloSelect) return <NativeWords text={text} at={at} ink={ink} highlight={highlight} handles={colors.accent.solid} />;
  return (
    <Text variant="body" selectable selectionColor={highlight} style={{ color: ink }}>
      {text}
    </Text>
  );
}

/**
 * The words being selected, as they were when Select began. A reply still arriving (a coding session's last one, for as long as it works) grows under the
 * person's handles, and selectable text that changes under a selection drops it on Android, so that one bubble could not be selected.
 */
export function FrozenWords({ text, at = null, color }: { text: string; at?: Point | null; color?: string }) {
  const [words] = useState(() => text);
  return <SelectableWords text={words} at={at} {...(color === undefined ? null : { color })} />;
}

/**
 * Android: selectable text, with the system's selection started on the held word once the words are laid out (a hold with no point, a
 * screen reader's Select, starts on the first word). The selection ends with its toolbar, and so does Select.
 */
/** The native words being selected (Android): a touch anywhere else in the chat ends Select. */
let selectedTag: number | null = null;
export const touchesOutsideSelection = (target: number | undefined): boolean => selectedTag !== null && target !== selectedTag;

function NativeWords({ text, at, ink, highlight, handles }: { text: string; at: Point | null; ink: string; highlight: string; handles: string }) {
  const words = useRef<RNText>(null);
  const [laid, setLaid] = useState(false);
  const started = useRef(false);
  const bubble = useContext(BubbleBox);
  const from = useThread((s) => s.selectFrom);
  const store = useThreadStore();
  useEffect(() => {
    const native = SyloSelect;
    if (!laid || started.current || !native) return;
    const tag = findNodeHandle(words.current);
    if (tag === null) return;
    started.current = true;
    selectedTag = tag;
    // a beat on, once the menu has gone and the view has drawn its selectable words
    const start = (point: Point | null) => native.startSelection(tag, point?.x ?? -1, point?.y ?? -1, argbOf(handles)).catch(() => {});
    const frame = setTimeout(() => {
      // the bubble's corner now: the list may have moved it since the hold
      if (at && from && bubble?.current) bubble.current.measureInWindow((x, y) => start(pointNow(at, from, { x, y })));
      else start(at);
    }, 100);
    return () => clearTimeout(frame);
  }, [laid, at, from, bubble, handles]);
  useEffect(() => {
    const ended = SyloSelect?.addListener("onSelectionEnd", ({ tag }) => {
      if (tag === findNodeHandle(words.current)) store.getState().setSelecting(null);
    });
    return () => {
      ended?.remove();
      selectedTag = null;
    };
  }, [store]);
  return (
    <RNText
      ref={words}
      selectable
      selectionColor={highlight}
      onLayout={() => setLaid(true)}
      maxFontSizeMultiplier={BODY.maxFontSizeMultiplier}
      style={[BODY.style, { color: ink }]}
    >
      {text}
    </RNText>
  );
}

/** iOS: the held word, found from where the hold was in the words' own laid-out lines, then a field with that range selected. */
function FieldWords({ text, at, ink, highlight }: { text: string; at: Point | null; ink: string; highlight: string }) {
  const box = useRef<View>(null);
  const [lines, setLines] = useState<readonly LaidLine[] | null>(null);
  const [frame, setFrame] = useState<Point | null>(null);
  const [range, setRange] = useState<TextRange | null>(null);
  // where the handles are now: a ref, since writing the field's own selection back to it would move them under the finger
  const selected = useRef<TextRange>({ start: 0, end: 0 });
  useEffect(() => {
    if (!at || !lines || !frame) return;
    const held = wordRangeAt(text, indexAtPoint(lines, at.x - frame.x, at.y - frame.y));
    selected.current = held;
    setRange(held);
  }, [at, lines, frame, text]);
  useEffect(() => offerSelected(() => text.slice(selected.current.start, selected.current.end)), [text]);
  const measure = (_e?: LayoutChangeEvent) => box.current?.measureInWindow((x, y) => setFrame({ x, y }));
  return (
    <View ref={box} collapsable={false} onLayout={measure}>
      {/* the same words, unseen: their lines say which word the hold was on */}
      {at && !range ? (
        <Text
          variant="body"
          style={styles.ruler}
          onTextLayout={(e) => setLines(e.nativeEvent.lines.map((l) => ({ text: l.text, x: l.x, y: l.y, width: l.width, height: l.height })))}
          accessible={false}
        >
          {text}
        </Text>
      ) : null}
      <TextInput
        value={text}
        editable={false}
        multiline
        scrollEnabled={false}
        selection={range ?? undefined}
        onSelectionChange={(e) => {
          selected.current = e.nativeEvent.selection;
        }}
        selectionColor={highlight}
        maxFontSizeMultiplier={BODY.maxFontSizeMultiplier}
        accessibilityLabel={text}
        style={[BODY.style, styles.field, { color: ink }]}
      />
    </View>
  );
}

/** The web: the page's own selection, started on the word under the finger once the bubble shows its words selectable (the bubble calls this). */
export function useWordSelectedAt(at: Point | null, selecting: boolean) {
  useEffect(() => {
    if (Platform.OS === "web" && selecting && at) selectWordAt(at);
  }, [at, selecting]);
}

/** The page's selection over the word at a point on the screen (Chrome and Safari's `caretRangeFromPoint`, Firefox's `caretPositionFromPoint`). */
function selectWordAt({ x, y }: Point) {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const caret = doc.caretRangeFromPoint?.(x, y);
  const place = caret ? { node: caret.startContainer, offset: caret.startOffset } : null;
  const found =
    place ??
    (() => {
      const p = doc.caretPositionFromPoint?.(x, y);
      return p ? { node: p.offsetNode, offset: p.offset } : null;
    })();
  const selection = window.getSelection() as (Selection & { modify?: (alter: string, direction: string, granularity: string) => void }) | null;
  if (!found || !selection?.modify) return;
  selection.removeAllRanges();
  selection.collapse(found.node, found.offset);
  // one letter on, then back to the start of that word, then on to its end: the word the hold was on, not the one before it
  selection.modify("move", "forward", "character");
  selection.modify("move", "backward", "word");
  selection.modify("extend", "forward", "word");
  // some browsers take the space after the word with it: only the word is selected
  if (/\s$/.test(String(selection))) selection.modify("extend", "backward", "character");
}

// the field draws no frame or padding of its own, so the words sit exactly where the bubble's did
const styles = StyleSheet.create({
  field: { padding: 0, margin: 0, paddingTop: 0, paddingBottom: 0 },
  ruler: { position: "absolute", left: 0, right: 0, top: 0, opacity: 0 },
});
