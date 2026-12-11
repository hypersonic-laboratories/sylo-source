import { useCallback, useEffect, useState } from "react";
import { findNodeHandle } from "react-native";
import { SyloScrollKeys } from "../../../modules/sylo-scroll-keys";
import { claimScrollKeys } from "./claim";

/**
 * PageUp, PageDown and the D-pad's up and down from a hardware keyboard scroll this list, as they do on the web (Android only: the native side takes the keys, see
 * modules/sylo-scroll-keys). Use the returned function as, or inside, the scroll view's ref; `active` is true while the list's screen is in front. A focused text
 * field keeps its keys, and no focus ring is drawn on the list.
 *
 *   const keys = useScrollKeys(useScreenFocused());
 *   <ScrollView ref={(node) => keys(node)} />
 */
export function useScrollKeys(active: boolean): (node: unknown) => void {
  const [tag, setTag] = useState<number | null>(null);
  const attach = useCallback((node: unknown) => {
    if (node == null) {
      setTag(null);
      return;
    }
    // a list's own ref answers its scroll view (getScrollableNode); a plain scroll view's ref is the view
    const view = (node as { getScrollableNode?: () => unknown }).getScrollableNode?.() ?? node;
    setTag(typeof view === "number" ? view : findNodeHandle(view as never));
  }, []);
  useEffect(() => claimScrollKeys(SyloScrollKeys, tag, active), [tag, active]);
  return attach;
}
