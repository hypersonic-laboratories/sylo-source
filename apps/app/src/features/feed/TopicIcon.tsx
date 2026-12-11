/**
 * A post's topic icon: the clay picture for its topic (ui/topic-icons.ts), `spark` for a name this app has no picture of. Decorative: the
 * post's headline says what it is about.
 */
import { Image } from "expo-image";

import { topicIconAssets } from "@/ui/topic-icon-assets";
import { type TopicIconKey, topicIconKey } from "@/ui/topic-icons";

export function TopicIcon({ icon, size }: { icon: TopicIconKey | string; size: number }) {
  return <Image source={topicIconAssets[topicIconKey(icon)]} style={{ width: size, height: size }} contentFit="contain" accessible={false} />;
}
