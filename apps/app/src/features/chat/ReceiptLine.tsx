import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { duration, useReducedMotion } from "@/design";
import { revealEase } from "./follow";
import { type ReceiptFold, receiptShown, receiptStart, receiptStep } from "./receipt-fold";
import { StatusText } from "./StatusText";

/**
 * "Delivered" or "Read" under your newest message. When Sylo answers, the word goes: the line folds up over `duration.quick` instead of leaving in one commit, which
 * cut the thread's end down by its height in a single frame just as the reply arrived (./receipt-fold.ts). The height is stepped from JS, frame by frame: a height animated on
 * the UI thread never reaches the list (it measures its rows from layout events, which come once the animation has ended), so the list would cut by it all at the end.
 */
export function ReceiptLine({ word }: { word: string | undefined }) {
  const reduced = useReducedMotion();
  const [state, setState] = useState<ReceiptFold>(() => receiptStart(word));
  const next = receiptStep(state, word);
  if (next !== state) setState(next);
  const natural = useRef(0);
  // null: the line at its own height; folding steps it down to 0
  const [height, setHeight] = useState<number | null>(null);
  const folding = next.folding;
  useEffect(() => {
    if (!folding) {
      setHeight(null);
      return;
    }
    const from = natural.current;
    const gone = () => setState((s) => (s.folding ? { word: undefined, folding: false } : s));
    if (reduced || from <= 0) return gone();
    const began = Date.now();
    let frame = 0;
    const step = () => {
      const t = Math.min(1, (Date.now() - began) / duration.quick);
      if (t >= 1) return gone();
      setHeight(from * (1 - revealEase(t)));
      frame = requestAnimationFrame(step);
    };
    setHeight(from);
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [folding, reduced]);
  if (!receiptShown(next)) return null;
  return (
    <View
      style={[
        styles.receipt,
        height === null
          ? null
          : {
              height,
              overflow: "hidden",
              opacity: height / Math.max(1, natural.current),
              marginTop: styles.receipt.marginTop * (height / Math.max(1, natural.current)),
            },
      ]}
      onLayout={(e) => {
        if (!folding) natural.current = e.nativeEvent.layout.height;
      }}
    >
      <StatusText words={next.word ?? ""} variant="caption" color="tertiary" accessibilityLiveRegion="polite" testID="message-receipt" />
    </View>
  );
}

const styles = StyleSheet.create({
  receipt: { marginTop: 2, marginRight: 6 },
});
