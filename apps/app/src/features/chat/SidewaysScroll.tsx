/**
 * A sideways scroller inside a message (a code block, a diff, a strip of tiles). In the chat's swipe group a plain native horizontal scroll view does not
 * work: the list's pan is undecided over it for the first points of a slow swipe and the scroll view never gets the touch. So there it is the table's mechanism
 * (../../fx/useSidewaysPan.ts): its own pan decides from the first few points, drives the columns with `scrollTo`, and says which way it can still go, so the
 * reply, the times and the sidebar stand aside exactly while it can use the swipe (../sidechats/table-hold.ts). Anywhere else (the web, a message page) it is native.
 */

import { useRef } from "react";
import type { ScrollViewProps } from "react-native";
import { VirtualGestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";

import { useSidewaysPan } from "../../fx/useSidewaysPan";

export function SidewaysScroll({ onLayout, onContentSizeChange, ...props }: ScrollViewProps) {
  const { grouped, pan, scroller, farthest } = useSidewaysPan();
  const room = useRef({ view: 0, content: 0 });
  const sized = (next: Partial<typeof room.current>) => {
    room.current = { ...room.current, ...next };
    farthest.set(Math.max(0, room.current.content - room.current.view));
  };
  const body = (
    <Animated.ScrollView
      ref={scroller}
      horizontal
      scrollEventThrottle={16}
      {...props}
      scrollEnabled={!grouped}
      onLayout={(e) => {
        sized({ view: e.nativeEvent.layout.width });
        onLayout?.(e);
      }}
      onContentSizeChange={(w, h) => {
        sized({ content: w });
        onContentSizeChange?.(w, h);
      }}
    />
  );
  return grouped ? <VirtualGestureDetector gesture={pan}>{body}</VirtualGestureDetector> : body;
}
