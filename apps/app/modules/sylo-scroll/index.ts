/**
 * sylo-scroll (Android only): React Native's scroll view, applying the content offset it was created with once its content is laid out.
 *
 * A list that opens at its end gives its scroll view that end as `contentOffset`. React Native's Android scroll view receives it before its content has a size, where it is
 * clamped to 0, remembers it as pending, and applies it only in its own `onLayout`, which Fabric runs before the content container is laid out: the offset is never applied and the
 * first frame shows the top (react-native issue 59832). SyloScrollView (a ReactScrollView) applies the offset when its content gets a size, in the same layout pass, so the first
 * frame is drawn at the end. SyloScrollPackage answers the view name RCTScrollView ahead of React Native's own package (plugins/with-sylo-android-scroll.js).
 *
 * `offsetAtContentLayout` is true only in a binary that has this view. The Transcript hands it to its list (`contentOffsetAtLayout`), which then finishes its first pass without
 * scrolling to the end. false on iOS, the web, and any binary built before this module (the list then scrolls there and waits for the scroll, as it always did).
 */
import { requireOptionalNativeModule } from "expo";

export const offsetAtContentLayout: boolean = requireOptionalNativeModule<{ offsetAtContentLayout?: boolean }>("SyloScroll")?.offsetAtContentLayout === true;
