/**
 * sylo-select (Android only): starts the system's own text selection on a message's words, on the word under the finger that held the
 * message, with the system's handles and its Copy / Select all / Share toolbar. The words stay a plain React
 * Native <Text selectable> (so nothing about their layout moves); this reaches that view by its tag.
 *
 * src/features/chat/SelectableWords.tsx reaches it, never directly. null on iOS and the web, and in a binary built before this module
 * existed (the chat then asks for a touch and hold on a word, as the system's own selection does).
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

type Events = { onSelectionEnd: (e: { tag: number }) => void };

declare class SyloSelectModule extends NativeModule<Events> {
  /**
   * Selects the word at (`x`, `y`), a point in the window in dp (a press event's pageX and pageY), in the text view `tag` names, and shows
   * the system's handles and toolbar over it. The handles are `color` (an ARGB integer). Resolves false when nothing could be selected.
   */
  startSelection(tag: number, x: number, y: number, color: number): Promise<boolean>;
}

export const SyloSelect = requireOptionalNativeModule<SyloSelectModule>("SyloSelect");
