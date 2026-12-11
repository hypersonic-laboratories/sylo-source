/**
 * Feed: what your Sylo found and wrote for you. The screen and its design intent live in src/features/feed/FeedScreen.tsx.
 *
 * Dev (headless, the sample-data build): /feed?state=default|many|empty|loading|generating|locked|offline|unavailable|busy · ?y=<offset>|end · ?rm=1
 */
import { FeedScreen } from "@/features/feed/FeedScreen";

export default function Feed() {
  return <FeedScreen />;
}
