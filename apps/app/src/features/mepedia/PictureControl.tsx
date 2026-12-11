/**
 * A page's picture, changed in place: the info box's disc is a button, and under it buttons say what it does.
 *
 *   (disc)               press it, or the link: the photo chooser opens, the middle of what is chosen becomes the picture
 *   [Change picture] [Remove]     buttons, once it has one; [Add a picture] before
 *
 *   (•) Add a picture             `compact`, before it has one: a small disc and a link beside it, so a box with no picture is not mostly an empty disc
 *
 * Everyone's page has one but your Sylo's, which is its creature as you have chosen it now (a look changed is changed here; nothing is kept
 * of it, and the disc is no button). The person's own and any other's are kept with the rest of Mepedia on
 * your pod (./pictures), so every device shows it; "Remove" puts the page's own mark back. A picture that can't be read says so under the disc and changes nothing.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api";
import { haptic, layout, useTheme } from "@/design";
import { liveChat } from "@/features/chat/live-chat";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";
import { PageAvatar } from "./PageAvatar";
import type { PageEntry } from "./pages/source";
import { choosePicture } from "./picture-choose";
import { dropPicture, givePicture, pictureKey, sendable, usePagePicture, usePictureProblem } from "./pictures";

export function PictureControl({
  page,
  size,
  compact = false,
}: {
  page: Pick<PageEntry, "id" | "kind" | "name" | "own" | "photo" | "serverId">;
  size: number;
  /** Before the page has a picture: a small disc with a link beside it instead of the large disc over a button. Once it has one, as ever. */
  compact?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const pageName = page.name;
  const key = pictureKey(page);
  // a page your Sylo has not written yet has no id to be kept under: the subject names it, and your Sylo makes the page (client protocol, rule 619)
  const subject = sendable(key) ? undefined : { name: page.name, kind: page.kind };
  const picture = usePagePicture(key);
  const [unread, setUnread] = useState(false);
  const refused = usePictureProblem(key);
  const [busy, setBusy] = useState(false);

  const change = async () => {
    if (busy) return;
    setBusy(true);
    setUnread(false);
    // the chat this picture is for: if the session ends while the chooser is open, nothing is sent to the next one
    const started = liveChat()?.chat ?? null;
    try {
      const chosen = await choosePicture();
      if (chosen !== undefined && givePicture(started, liveChat()?.chat ?? null, key, chosen, MOCK, subject)) {
        haptic("success");
      }
    } catch {
      setUnread(true);
    } finally {
      setBusy(false);
    }
  };

  // your Sylo's page wears its creature, whatever it looks like now: the same disc the chat shows, with nothing to change here
  if (page.own === "sylo") {
    return (
      <View style={styles.wrap}>
        <PageAvatar page={page} size={size} />
      </View>
    );
  }

  const problem = unread ? (
    <Text variant="footnote" color="secondary" align={compact ? undefined : "center"}>
      <Trans>That picture couldn’t be read.</Trans>
    </Text>
  ) : refused !== undefined ? (
    <Text variant="footnote" color="secondary" align={compact ? undefined : "center"}>
      {refused === "offline" || refused === "busy" ? t`Couldn’t save that picture. Try again in a moment.` : t`Couldn’t save that picture.`}
    </Text>
  ) : null;

  if (compact && picture === undefined) {
    return (
      <View style={styles.compact}>
        <PressableScale
          onPress={change}
          haptic="select"
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Add a picture for ${pageName}`}
          style={styles.compactRow}
        >
          <PageAvatar page={page} size={COMPACT_DISC} />
          <Text variant="subheadline" style={{ color: colors.text.link }}>
            <Trans>Add a picture</Trans>
          </Text>
        </PressableScale>
        {problem}
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <PressableScale
        onPress={change}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={picture === undefined ? t`Add a picture for ${pageName}` : t`Change the picture of ${pageName}`}
        containerStyle={styles.disc}
      >
        <PageAvatar page={page} size={size} />
      </PressableScale>
      <View style={styles.actions}>
        <Button
          label={picture === undefined ? t`Add a picture` : t`Change picture`}
          variant="secondary"
          block={false}
          haptic="select"
          accessibilityLabel={picture === undefined ? t`Add a picture for ${pageName}` : t`Change the picture of ${pageName}`}
          onPress={change}
        />
        {picture === undefined ? null : (
          <Button
            label={t`Remove`}
            variant="secondary"
            block={false}
            haptic="select"
            accessibilityLabel={t`Remove the picture of ${pageName}`}
            onPress={() => dropPicture(liveChat()?.chat ?? null, key)}
          />
        )}
      </View>
      {problem}
    </View>
  );
}

/** The compact disc: small enough that a box with no picture leads with its rows. */
const COMPACT_DISC = 44;

const styles = StyleSheet.create({
  compact: { alignSelf: "stretch", gap: 4 },
  compactRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: layout.hit, alignSelf: "flex-start" },
  wrap: { alignItems: "center", gap: 4 },
  disc: { alignSelf: "center" },
  actions: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
});
