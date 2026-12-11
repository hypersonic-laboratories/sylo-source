/**
 * Feed instructions: what the feed covers, in the person's own words, as the app's one dialog (a form sheet on the phone, a centred dialog on
 * the web). Opened from the Feed's "Customize feed" control (the line of what the feed covers, once written). Save sends the words straight away with
 * `feed_brief_set`: they are the person's own, typed on this device, so no confirm card stands between (a card is for a change your Sylo
 * proposes). The words live only in this component's state while they are written; never in an address, a log or a store.
 *
 *   Feed instructions
 *   Your feed is powered by the instructions below. Any edits that you make to this prompt will apply to future posts on the feed.
 *   ┌────────────────────────────────────────────┐
 *   │ Cover the topics that I care about…        │   1,800 and up: a count
 *   └────────────────────────────────────────────┘
 *   [ Cancel ]  [ Save ]            Saving…  ·  Feed prompt not saved.
 *
 * Save is off while the words are empty or as they were. A save that took closes the sheet (a real change starts one new post, which lands on
 * top of the Feed when it is written, with no label); one that did not says so under the field and keeps what was written.
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { announce, duration, ms } from "@/design";
import { SettingsDialog } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Field, Text } from "@/ui";
import { BRIEF_FAILED, BRIEF_PLACEHOLDER, BRIEF_SUBTITLE, BRIEF_TITLE, briefToSend, briefView, clampBrief } from "./brief";
import { useFeedBrief } from "./brief-store";
import { briefShown } from "./words";

/** A dismissal while a save is in flight does nothing: the words are on their way. */
const noop = () => {};

export function BriefSheet() {
  useLanguageUpdates();
  const stored = useFeedBrief((s) => s.text);
  const edited = useFeedBrief((s) => s.edited);
  const saved = briefShown(stored, edited);
  const save = useFeedBrief((s) => s.save);
  const [draft, setDraft] = useState(() => saved ?? "");
  const touched = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const closing = useRef(false);

  // the brief may arrive after the sheet opens (the first read is on its way): until the person has typed, it fills the field
  useEffect(() => {
    if (!touched.current && saved !== undefined) setDraft(saved);
  }, [saved]);

  // a save that was late but landed: the words are the saved ones, so there is nothing to retry
  useEffect(() => {
    if (failed && saved !== undefined && saved.trim() === briefToSend(draft)) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, failed]);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    const go = () => {
      if (router.canGoBack()) router.back();
      else router.replace("/feed");
    };
    if (Platform.OS !== "web") return go();
    // the web: the dialog fades, then its route goes
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };

  // nothing to save to (a link with no feed under it): nothing to show
  useEffect(() => {
    if (save === null) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [save === null]);

  // a brand-new feed has only the starting words: saving them as they are is how the person says "this is right"
  const view = briefView(draft, edited ? (saved ?? "") : "", saving);
  const submit = async () => {
    if (!view.canSave || save === null) return;
    setSaving(true);
    setFailed(false);
    const took = await save(briefToSend(draft));
    setSaving(false);
    if (took) return close();
    setFailed(true);
    announce(BRIEF_FAILED(), { assertive: true, shownIn: "live-region" });
  };

  return (
    // the title is pinned: with the keyboard open the sheet scrolls its body up to the field, and the title must stay in view
    <SettingsDialog
      label={BRIEF_TITLE()}
      leaving={leaving}
      onDismiss={saving ? noop : close}
      maxWidth={510}
      header={
        <Text variant="title.2" accessibilityRole="header">
          {BRIEF_TITLE()}
        </Text>
      }
    >
      <Text variant="callout" color="secondary">
        {BRIEF_SUBTITLE()}
      </Text>
      <Field
        accessibilityLabel={BRIEF_TITLE()}
        value={draft}
        onChangeText={(text) => {
          touched.current = true;
          setFailed(false);
          setDraft(clampBrief(text));
        }}
        placeholder={BRIEF_PLACEHOLDER()}
        multiline
        autoFocus={Platform.OS === "web"}
        corner={20}
        error={failed ? BRIEF_FAILED() : null}
        helper={view.count ?? undefined}
        inputStyle={styles.input}
        testID="feed-brief"
      />
      <View style={styles.actions}>
        <Button variant="secondary" label={t`Cancel`} disabled={saving} onPress={close} style={styles.action} testID="feed-brief-cancel" />
        <Button label={view.save} loading={saving} disabled={!view.canSave && !saving} onPress={submit} style={styles.action} testID="feed-brief-save" />
      </View>
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  input: { minHeight: 160, textAlignVertical: "top" },
  actions: { flexDirection: "row", gap: 12 },
  action: { flex: 1 },
});
