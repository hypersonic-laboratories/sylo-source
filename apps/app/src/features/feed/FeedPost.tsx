/**
 * One post in the feed: the topic icon on the leading edge, then the headline across the whole column (nothing shares its
 * line), the body, the sources it rests on, and one row of actions under it. It sits on the canvas, with no card and no divider, and a wide gap
 * from the next.
 *
 *   ◉  Night trains are back on three routes
 *      Two operators added overnight services this month. The Lisbon to
 *      Madrid run now leaves at 22:40…
 *      lisbon.example  news.example                      the sources, small
 *      ( Discuss )  (👍) (👎)                     12m ago  ⓘ
 *
 * The thumbs are Ideas' own (./thumbs.ts): up asks for more like the post and stays lit; down takes it off the list at once, with Undo, and
 * asks for fewer like it. They show only where your Sylo takes them.
 *
 * The ⓘ opens the reason in place, under a hairline: "Why I created this post" with its "…" (Delete), the reasoning, the pages
 * it rests on and when it was added. No sheet, no navigation.
 *
 * The words are plain text, exactly as they came: no link, address or date is found in them and no Markdown is read. A source chip shows the
 * site of the address the post stored, in its ASCII (punycode) form, never the source's own title; a tap on it opens that address, and a tap
 * on the headline opens the first one, the article the post was written from.
 * Between the words and the chips, the post's pictures or its card (./FeedPictures.tsx, ./FeedCard.tsx).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { announce, haptic, layout, useTheme } from "@/design";
import { openSite } from "@/features/settings/links";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageFrame } from "@/nav/frame";
import { useAgentName } from "@/state/onboarding";
import { PressableScale } from "@/ui/PressableScale";
import { Text } from "@/ui/Text";
import { articleOf } from "./article";
import { discussPost } from "./discuss-open";
import { FeedCard } from "./FeedCard";
import { FeedMenu } from "./FeedMenu";
import { FeedPictures } from "./FeedPictures";
import { type PostLayout, postLayout } from "./layout";
import type { FeedChip, FeedRow } from "./shape";
import { TopicIcon } from "./TopicIcon";
import { LIKED } from "./thumbs";
import { addedLine, postTime, postTimeSpoken } from "./time";
import { WebHit } from "./WebHit";
import { WhyBasis } from "./WhyBasis";
import { bodyLines, whyText } from "./words";

/** The Discuss button is 36 pt tall; its target is 44. */
const DISCUSS_SLOP = { top: 4, bottom: 4, left: 4, right: 4 };
/** The time and its ⓘ are 20 pt tall; the target is 44. */
const TIME_SLOP = { top: 12, bottom: 12, left: 8, right: 8 };
/** A source chip is 24 pt tall; its target is 44. */
const CHIP_SLOP = { top: 10, bottom: 10, left: 4, right: 4 };

type Props = {
  row: FeedRow;
  now: number;
  /** The post is near the screen, so its pictures are asked for. */
  near: boolean;
  /** The post is wholly above the screen: a picture that failed keeps its place there. */
  away: boolean;
  onDelete: (row: FeedRow) => void;
  onPicture: (row: FeedRow, index: number) => void;
  /** The post has a thumbs up from this device. */
  liked?: boolean;
  /** A thumbs up or off again, and a thumbs down; none where your Sylo does not take thumbs, and no thumbs show. */
  onLike?: ((row: FeedRow) => void) | null;
  onDislike?: ((row: FeedRow) => void) | null;
};

export function FeedPost({ row, now, near, away, onDelete, onPicture, liked = false, onLike = null, onDislike = null }: Props) {
  useLanguageUpdates();
  const l = postLayout(usePageFrame().shared);
  const [open, setOpen] = useState(false);
  const lines = bodyLines(row.body);
  return (
    <View style={[styles.post, { gap: l.gap, marginBottom: l.between }]}>
      <TopicIcon icon={row.icon} size={l.icon} />
      <View style={styles.col}>
        <Headline row={row} variant={l.headline} />
        {lines.length === 1 ? (
          <Text variant="body" style={styles.body}>
            {row.body}
          </Text>
        ) : (
          <View style={styles.body}>
            {lines.map((line, at) => (
              // a line a mail, set apart so where one ends is plain; lines of one body have no id and never reorder, so the position is the key
              <Text key={at} variant="body" style={at === 0 ? null : styles.line}>
                {line}
              </Text>
            ))}
          </View>
        )}
        {row.card === undefined ? (
          <FeedPictures media={row.media} near={near} away={away} onOpen={(index) => onPicture(row, index)} />
        ) : (
          <FeedCard card={row.card} />
        )}
        {row.sources.length > 0 ? (
          <View style={styles.chips}>
            {row.sources.map((chip) => (
              <SourceChip key={chip.url} chip={chip} />
            ))}
          </View>
        ) : null}
        {open ? <WhyBox row={row} now={now} onDelete={() => onDelete(row)} /> : null}
        <View style={styles.actions}>
          <View style={styles.lead}>
            <DiscussButton title={row.title} />
            {onLike === null || onDislike === null || !row.rates ? null : (
              <>
                <Thumb
                  label={t`More like this`}
                  icon={liked ? sym("hand.thumbsup.fill", "thumb_up") : sym("hand.thumbsup", "thumb_up")}
                  on={liked}
                  onPress={() => {
                    onLike(row);
                    announce(liked ? t`Thumbs up removed` : LIKED());
                  }}
                />
                <Thumb label={t`Not interested`} icon={sym("hand.thumbsdown", "thumb_down")} onPress={() => onDislike(row)} />
              </>
            )}
          </View>
          <InfoToggle row={row} now={now} open={open} onPress={() => setOpen((o) => !o)} />
        </View>
      </View>
    </View>
  );
}

/**
 * The headline: a tap opens the article it was written from (its first source, ./article.ts) in the in-app browser, as Apple News opens a
 * story. A post that rests on no page has a headline that is only words.
 */
function Headline({ row, variant }: { row: FeedRow; variant: PostLayout["headline"] }) {
  useLanguageUpdates();
  const article = articleOf(row);
  if (article === undefined) {
    return (
      <Text variant={variant} accessibilityRole="header">
        {row.title}
      </Text>
    );
  }
  return (
    <PressableScale
      onPress={() => openSite(article.url)}
      pressScale={0.99}
      accessibilityRole="link"
      accessibilityLabel={row.title}
      accessibilityHint={t`Opens the article on ${article.site}`}
      style={styles.headline}
    >
      <Text variant={variant}>{row.title}</Text>
    </PressableScale>
  );
}

/** The post's one action: talk it over in Chat. The message waits in the composer; nothing is sent. A bordered pill, so it reads as a button. */
function DiscussButton({ title }: { title: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={() => discussPost(title)}
      pressScale="pressSmall"
      hitSlop={DISCUSS_SLOP}
      accessibilityRole="button"
      accessibilityLabel={t`Discuss ${title}`}
      accessibilityHint={t`Opens Chat with a message about this post ready to send`}
      style={[styles.discuss, { backgroundColor: colors.bg.sunken, borderColor: colors.border.default }]}
    >
      <WebHit slop={DISCUSS_SLOP} />
      <SymbolView
        name={{ ios: "bubble.left", android: "chat_bubble_outline", web: "chat_bubble_outline" }}
        size={15}
        weight="medium"
        tintColor={colors.text.primary}
      />
      <Text variant="subheadline.strong" style={styles.discussWords}>
        <Trans>Discuss</Trans>
      </Text>
    </PressableScale>
  );
}

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
/** The thumbs are 44 pt round buttons, as Ideas' are: their targets are their size. */
const THUMB = layout.control;
const THUMB_SLOP = { top: 2, bottom: 2, left: 2, right: 2 };

/** A round thumb, as Ideas draws it: always in view, never behind a "…". `on` is a thumbs up the person has given. */
function Thumb({ label, icon, on, onPress }: { label: string; icon: SymbolViewProps["name"]; on?: boolean; onPress: () => void }) {
  const { colors, isDark } = useTheme();
  const well = isDark ? colors.bg.muted : colors.bg.sunken;
  return (
    <PressableScale
      onPress={() => {
        haptic("select");
        onPress();
      }}
      pressScale="pressSmall"
      hitSlop={THUMB_SLOP}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={on === undefined ? undefined : { selected: on }}
      style={[styles.thumb, { backgroundColor: on ? colors.accent.subtle : well, boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined }]}
    >
      <WebHit slop={THUMB_SLOP} />
      <SymbolView name={icon} size={20} weight="medium" tintColor={on ? colors.accent.text : colors.text.primary} />
    </PressableScale>
  );
}

/** The time, and the ⓘ that opens the reason in place (the time alone, where the post carries no reason, still opens when it was added). */
function InfoToggle({ row, now, open, onPress }: { row: FeedRow; now: number; open: boolean; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const spoken = postTimeSpoken(row.at, now);
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      hitSlop={TIME_SLOP}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={row.why === undefined ? t`Added ${spoken}` : t`Added ${spoken}. Why ${name} wrote this`}
      containerStyle={styles.info}
      style={styles.infoFace}
    >
      <WebHit slop={TIME_SLOP} />
      {/* open, the time goes (the reason's box says when it was added) and the ⓘ is filled */}
      {open ? null : (
        <Text variant="subheadline" color="tertiary" style={styles.time}>
          {postTime(row.at, now)}
        </Text>
      )}
      {open && Platform.OS !== "ios" ? (
        // the symbol font has the outline only: the filled one is a disc with an "i" cut out of it
        <View style={[styles.infoFilled, { backgroundColor: colors.text.primary }]} accessible={false}>
          <Text variant="caption.strong" style={{ color: colors.bg.canvas }}>
            <Trans>i</Trans>
          </Text>
        </View>
      ) : (
        <SymbolView
          name={{ ios: open ? "info.circle.fill" : "info.circle", android: "info", web: "info" }}
          size={18}
          weight="medium"
          tintColor={open ? colors.text.primary : colors.text.tertiary}
        />
      )}
    </PressableScale>
  );
}

/** The reason, in place: a hairline, its heading with the "…", the words, the pages they rest on, and when. */
function WhyBox({ row, now, onDelete }: { row: FeedRow; now: number; onDelete: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  return (
    <View style={[styles.why, { borderTopColor: colors.separator }]} accessibilityLabel={row.why === undefined ? undefined : t`Why ${name} wrote this`}>
      <View style={styles.whyHead}>
        <Text variant="subheadline.strong" color="secondary" style={styles.whyTitle}>
          {row.why === undefined ? t`About this post` : t`Why I created this post`}
        </Text>
        <FeedMenu onDelete={onDelete} />
      </View>
      {row.why === undefined ? null : (
        <>
          <Text variant="subheadline" color="secondary" style={styles.whyText}>
            {whyText(row.why.text)}
          </Text>
          <WhyBasis basis={row.why.basis} />
        </>
      )}
      <Text variant="caption" color="tertiary" style={styles.whyAdded}>
        {addedLine(row.at, now)}
      </Text>
    </View>
  );
}

function SourceChip({ chip }: { chip: FeedChip }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const site = chip.site;
  return (
    <PressableScale
      onPress={() => openSite(chip.url)}
      hitSlop={CHIP_SLOP}
      accessibilityRole="link"
      accessibilityLabel={t`Open ${site}`}
      style={[styles.chip, { backgroundColor: colors.bg.sunken }]}
    >
      <WebHit slop={CHIP_SLOP} />
      <Text variant="caption" color="tertiary" numberOfLines={1}>
        {chip.site}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  post: { flexDirection: "row" },
  col: { flex: 1, minWidth: 0 },
  headline: { alignSelf: "stretch" },
  body: { marginTop: 6 },
  line: { marginTop: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 },
  chip: { minHeight: 22, maxWidth: 200, paddingHorizontal: 8, borderRadius: 11, borderCurve: "continuous", justifyContent: "center" },
  // wraps rather than crowds: on a narrow phone the time drops under the buttons instead of pressing on them
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: 12, rowGap: 8, marginTop: 12 },
  discuss: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 16,
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: 1,
  },
  discussWords: { fontWeight: "600" },
  lead: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  thumb: { width: THUMB, height: THUMB, borderRadius: THUMB / 2, alignItems: "center", justifyContent: "center" },
  info: { flexShrink: 0 },
  // a time that changes as it is read ("10m", "11m"): every digit one width, so the line does not jitter as the minutes turn
  time: { fontVariant: ["tabular-nums"] },
  infoFilled: { width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  infoFace: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 20 },
  why: { marginTop: 14, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  whyHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 24 },
  whyTitle: { flex: 1 },
  whyText: { marginTop: 4 },
  whyAdded: { marginTop: 8 },
});
