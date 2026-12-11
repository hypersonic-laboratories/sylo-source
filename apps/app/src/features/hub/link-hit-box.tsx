/**
 * The web half of `linkHit` (link-hit.ts): react-native-web ignores a Pressable's `hitSlop`, so a text link there is as tall as its line. This is the invisible box
 * inside the link that reaches past it by the same numbers (the feed's WebHit); it takes no room, and the phones, which have the real `hitSlop`, draw nothing.
 */
import { WebHit } from "@/features/feed/WebHit";
import { linkHit } from "./link-hit";

export function LinkHit({ height }: { height: number }) {
  return <WebHit slop={linkHit(height)} />;
}
