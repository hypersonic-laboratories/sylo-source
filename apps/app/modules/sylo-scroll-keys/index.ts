/**
 * sylo-scroll-keys (Android only): PageUp, PageDown and the D-pad's up and down from a hardware keyboard scroll the list the person is reading.
 *
 *   SyloScrollKeys?.setTargets(tags)   // the scroll views that take the scroll keys, the one most recently put in front first
 *
 * Why native: a key reaches only the view that has the focus, and a message list never has it (in touch mode nothing does, and afterwards focus lands on a header button or a row, not the list), so
 * Android's own scroll-by-key never runs and JavaScript hears no key at all. MainActivity hands the keys that nothing in the window took (and a Modal's window the same) to `ScrollKeys.onKey`
 * (plugins/with-sylo-scroll-keys.js), which scrolls the target, never when a text field has the focus. Reach this through src/ui/scroll-keys, never directly.
 *
 * null on iOS and the web (the browser scrolls by key itself), and in a binary built before this module existed (the keys then do what they did).
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class SyloScrollKeysModule extends NativeModule {
  setTargets(tags: number[]): void;
}

export const SyloScrollKeys = requireOptionalNativeModule<SyloScrollKeysModule>("SyloScrollKeys");
