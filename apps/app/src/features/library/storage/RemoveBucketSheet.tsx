/**
 * Remove a bucket, asked first: the app's one detail panel (@/ui/DetailSheet).
 *
 *   Remove Wasabi?
 *   Sylo moves its 12 GB to your other places first, then deletes them from the bucket and forgets its keys.
 *   ( Move and remove )   ( Cancel )
 *
 * The button marks the bucket as leaving and nothing else: this computer's Sylo copies every file to another place, checks each copy, and only then deletes it
 * from the bucket and forgets the keys; nothing is lost on the way. Where the other places have no room, or the bucket can't be reached, the button is off and the
 * sheet says why.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DriveBucketBridge } from "@/core/desktop/drive-buckets-commands";
import type { DrivePlace } from "@/core/files/drive-usage";
import { duration, haptic, ms } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, Text } from "@/ui";
import { removal, removeTitle, removeWords } from "./bucket";

/** This disk's free bytes: still being asked, asked and said, or not answered. */
type Free = "asking" | "unread" | number;

export function RemoveBucketSheet({
  bridge,
  place,
  all,
  onClose,
  onRemoved,
}: {
  bridge: DriveBucketBridge;
  place: DrivePlace;
  all: readonly DrivePlace[];
  onClose: () => void;
  onRemoved: () => void;
}) {
  useLanguageUpdates();
  const name = place.name ?? "this bucket";
  const [free, setFree] = useState<Free>("asking");
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const gone = useRef(false);
  useEffect(() => {
    void bridge.list().then((answer) => {
      if (!gone.current) setFree(answer.ok ? answer.free : "unread");
    });
    return () => {
      gone.current = true;
      clearTimeout(timer.current);
    };
  }, [bridge]);
  const close = (then?: () => void) => {
    if (leaving) return;
    setLeaving(true);
    timer.current = setTimeout(() => {
      onClose();
      if (then) requestAnimationFrame(then);
    }, ms(duration.quick));
  };
  const words = typeof free === "number" ? removeWords(name, removal(place, all, free)) : undefined;
  const remove = async () => {
    if (busy || words?.button === undefined) return;
    setBusy(true);
    setFailed(false);
    const answer = await bridge.remove(place.id);
    if (gone.current) return;
    if (!answer.ok) {
      setBusy(false);
      setFailed(true);
      return;
    }
    haptic("warning");
    close(onRemoved);
  };
  return (
    <DetailSheet
      label={removeTitle(name)}
      avoidKeyboard={false}
      leaving={leaving}
      onDismiss={() => (busy ? undefined : close())}
      header={
        <Text variant="title.2" accessibilityRole="header">
          {removeTitle(name)}
        </Text>
      }
    >
      <View style={styles.body}>
        <Text variant="body" color="secondary">
          {free === "asking" ? t`Checking your other places.` : (words?.body ?? t`Sylo couldn't check your other places. Try again in a moment.`)}
        </Text>
        {failed ? (
          <Text variant="footnote" accessibilityRole="alert" color="danger">
            <Trans>Couldn't start. Nothing was removed.</Trans>
          </Text>
        ) : null}
        <View style={styles.acts}>
          <Button label={words?.button ?? t`Remove`} variant="danger" loading={busy} disabled={words?.button === undefined} onPress={() => void remove()} />
          <Button label={t`Cancel`} variant="ghost" disabled={busy} onPress={() => close()} />
        </View>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14 },
  acts: { gap: 8 },
});
