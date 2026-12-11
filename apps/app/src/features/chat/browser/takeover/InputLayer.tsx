// The picture's touches on phones: every finger goes to the gesture recogniser (tap, drag, long press, two-finger scroll, pinch).
import { useEffect, useRef } from "react";
import { type GestureResponderEvent, StyleSheet, View } from "react-native";

import type { Takeover } from "./use-takeover";

export function InputLayer({ takeover }: { takeover: Takeover }) {
  const { gestures, driver } = takeover;
  const fingers = useRef(new Set<number>());

  // The layer is mounted only over a live picture (TakeoverStage), so it goes when the picture dims: a finger down then must not stay down in the recogniser (the next touch would
  // be read as the end of the old one, or ignored as a finger already there), and the box's pointer must not stay where it was.
  useEffect(
    () => () => {
      gestures.cancel();
      driver.release();
    },
    [gestures, driver],
  );

  const each = (e: GestureResponderEvent, run: (id: number, x: number, y: number) => void) => {
    for (const t of e.nativeEvent.changedTouches) {
      run(Number(t.identifier) || 0, t.locationX, t.locationY);
    }
  };
  const down = (e: GestureResponderEvent) =>
    each(e, (id, x, y) => {
      if (fingers.current.has(id)) return;
      fingers.current.add(id);
      gestures.down(id, x, y);
    });
  const lift = (e: GestureResponderEvent) =>
    each(e, (id) => {
      if (!fingers.current.delete(id)) return;
      gestures.up(id);
      // the last finger is up: the box's pointer leaves the page, so a link the tap was on isn't left hovered
      if (fingers.current.size === 0) driver.release();
    });
  const end = () => {
    for (const id of [...fingers.current]) {
      fingers.current.delete(id);
      gestures.up(id);
    }
    driver.release();
  };
  const cancel = () => {
    fingers.current.clear();
    gestures.cancel();
    driver.release();
  };

  return (
    <View
      style={StyleSheet.absoluteFill}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={down}
      onResponderStart={down}
      onResponderMove={(e) => each(e, (id, x, y) => gestures.move(id, x, y))}
      onResponderEnd={lift}
      onResponderRelease={end}
      onResponderTerminate={cancel}
    />
  );
}
