/**
 * Dev only: `?y=<offset>|end` parks a page at an offset once it has laid out, for headless shots of
 * what's under the glass (Things, the tab placeholders).
 *
 *   const devScroll = useDevScroll(params.y, scrollRef);
 *   <ScrollView ref={scrollRef} {...devScroll}>
 *
 * Every page pads its own content (no system bar insets it, on any platform), so the true end is content − viewport. Fabric clamps a
 * programmatic scroll to content − viewport, so while `?y=` is set the scroll view takes `scrollToOverflowEnabled` and `end` lands where a
 * finger does.
 */
import { type RefObject, useRef } from "react";
import { type LayoutChangeEvent, Platform } from "react-native";

/** What it scrolls: a scroll view (`scrollTo`) or a list (`scrollToOffset`). */
type DevScroller = {
  scrollTo?: (to: { y: number; animated: boolean }) => void;
  scrollToOffset?: (to: { offset: number; animated: boolean }) => void;
};

export function useDevScroll(y: string | undefined, ref: RefObject<DevScroller | null>) {
  const viewport = useRef(0);
  const done = useRef(false);
  const content = useRef(0);
  // why from both callbacks: native reports the viewport first, react-native-web the content first
  // (its content container lays out before the scroll view), so whichever arrives second fires it
  const park = () => {
    if (!__DEV__ || !y || done.current || !viewport.current || !content.current) return;
    done.current = true;
    // why the latest height at fire time: dev sets load after the first layout and grow the page
    const go = () => {
      const end = content.current - viewport.current;
      const to = y === "end" ? end : Number(y) || 0;
      // a list (Animated.FlatList, the Logins page) has no `scrollTo`: it scrolls by `scrollToOffset`
      const target = ref.current;
      if (typeof target?.scrollTo === "function") target.scrollTo({ y: to, animated: false });
      else target?.scrollToOffset?.({ offset: to, animated: false });
    };
    setTimeout(go, 600);
  };
  return {
    // Android's own ScrollView prop, and only there: named at all on the web, react-native-web hands it to the page element and React warns on every page
    // that scrolls (even when it is undefined)
    ...(Platform.OS === "android" ? { scrollToOverflowEnabled: __DEV__ && !!y } : null),
    onLayout: (e: LayoutChangeEvent) => {
      viewport.current = e.nativeEvent.layout.height;
      park();
    },
    onContentSizeChange: (_w: number, h: number) => {
      content.current = h;
      park();
    },
  };
}
