/**
 * The Feed's bones: a post as the list draws it, in its own numbers (FeedPost), so the posts land where the bones were. A circle where the
 * topic icon is, a title bar, the body's lines. Repeated down the page while the first page is on its way, and once, under a line, at the top
 * while a new post is being written.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageFrame } from "@/nav/frame";
import { Skeleton, SkeletonCircle, SkeletonText } from "@/ui/Skeleton";
import { Text } from "@/ui/Text";
import { postLayout } from "./layout";
import { FIRST_POSTS, REFRESHING } from "./words";

const POSTS = [
  { title: "58%", body: ["100%", "100%", "64%"] },
  { title: "46%", body: ["100%", "72%"] },
  { title: "64%", body: ["100%", "100%", "48%"] },
] as const;

function PostBone({ title, body }: { title: `${number}%`; body: readonly `${number}%`[] }) {
  const l = postLayout(usePageFrame().shared);
  return (
    <View style={[styles.post, { gap: l.gap, marginBottom: l.between }]}>
      <SkeletonCircle size={l.icon} />
      <View style={styles.col}>
        <SkeletonText variant={l.headline} widths={[title]} />
        <SkeletonText variant="body" lines={body.length} widths={[...body]} style={styles.body} />
      </View>
    </View>
  );
}

/** The first page on its way. */
export function FeedBones() {
  return (
    <View>
      {POSTS.map((p, i) => (
        <PostBone key={i} {...p} />
      ))}
    </View>
  );
}

/** The quiet line over the list while the person's pull looks for new posts. */
export function RefreshingLine() {
  return (
    <Text variant="footnote" color="tertiary" style={styles.line} accessibilityLiveRegion="polite">
      {REFRESHING()}
    </Text>
  );
}

/** The first post's bones under a line, for a feed with no post yet while its first update runs. */
export function FirstPosts() {
  useLanguageUpdates();
  return (
    // the bone carries the room under a post (`between`) itself, so the first post comes as far below as any other
    <View>
      <Text variant="footnote" color="tertiary" style={styles.line} accessibilityLiveRegion="polite">
        {FIRST_POSTS()}
      </Text>
      <Skeleton loading delay={0} label={t`Getting your first posts`} bones={<PostBone {...POSTS[0]} />} />
    </View>
  );
}

const styles = StyleSheet.create({
  post: { flexDirection: "row" },
  col: { flex: 1, minWidth: 0, gap: 6 },
  body: { marginTop: 2 },
  line: { marginBottom: 10 },
});
