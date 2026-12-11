/**
 * The strip over the Drive while files go up: each upload's name with a thin bar and Cancel; a failure says why in plain words, with Try again and a way to
 * dismiss it. Three show at once and the rest are counted. A finished upload leaves by itself (./uploads.ts). Nothing is drawn with nothing to say, and what
 * changes is announced politely.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { Glyph } from "./DriveFolders";
import { uploadSummary } from "./upload-summary";
import { hit, progress, strip, TARGET } from "./upload-targets";
import { cancelUpload, dismissUpload, retryUpload, type UploadJob, useUploads } from "./uploads";

const SHOWN = 3;

/** How far along it is, 0 to 1 (an empty file is done when it is sent). */
export const progressOf = (job: UploadJob): number => (job.state === "done" ? 1 : job.size > 0 ? Math.min(1, job.sent / job.size) : 0);

/** What the strip says of one upload, for the eye and for a screen reader. */
export function jobWords(job: UploadJob): string {
  switch (job.state) {
    case "waiting":
      return t`Waiting`;
    case "sending":
      return `${Math.round(progressOf(job) * 100)}%`;
    case "done":
      return t`Uploaded`;
    case "failed":
      return job.words ?? t`Couldn’t upload. Try again.`;
  }
}

export function UploadStrip({ bottom }: { bottom: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const jobs = useUploads((s) => s.jobs);
  if (jobs.length === 0) return null;
  const shown = jobs.slice(0, SHOWN);
  const all = uploadSummary(jobs);
  return (
    <View
      style={[
        styles.strip,
        { bottom, backgroundColor: colors.bg.surface, boxShadow: `0 8px 30px rgba(17,18,23,.16), inset 0 0 0 1px ${colors.border.subtle}` },
      ]}
      role="status"
      aria-live="polite"
      aria-label={t`Uploads`}
    >
      {all ? (
        <View style={styles.all} accessible accessibilityLabel={all.words}>
          <Text variant="subheadline.strong" style={all.failed ? { color: colors.status.dangerText } : undefined}>
            {all.words}
          </Text>
          {all.failed ? null : (
            <View style={[styles.allTrack, { backgroundColor: colors.bg.sunken }]} aria-hidden pointerEvents="none">
              <View style={[styles.fill, { backgroundColor: colors.accent.solid, width: `${Math.round(all.fraction * 100)}%` }]} />
            </View>
          )}
        </View>
      ) : null}
      {shown.map((job, index) => (
        <View key={job.id} style={[styles.job, index > 0 ? styles.nextJob : null]} accessible accessibilityLabel={t`${job.name}, ${jobWords(job)}`}>
          <View style={styles.line}>
            <Text variant="subheadline.strong" numberOfLines={1} style={styles.name}>
              {job.name}
            </Text>
            {job.state === "failed" ? (
              <>
                <PressableScale
                  onPress={() => retryUpload(job.id)}
                  accessibilityRole="button"
                  accessibilityLabel={t`Try ${job.name} again`}
                  containerStyle={styles.tryAgain}
                >
                  <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
                    <Trans>Try again</Trans>
                  </Text>
                </PressableScale>
                <PressableScale
                  onPress={() => dismissUpload(job.id)}
                  accessibilityRole="button"
                  accessibilityLabel={t`Dismiss ${job.name}`}
                  containerStyle={styles.dismiss}
                >
                  <Glyph ios="xmark" web="close" size={16} tint={colors.text.secondary} />
                </PressableScale>
              </>
            ) : job.state === "done" ? (
              <View style={styles.done}>
                <Glyph ios="checkmark" web="check" size={16} tint={colors.status.successText} weight="semibold" />
              </View>
            ) : (
              <PressableScale
                onPress={() => cancelUpload(job.id)}
                accessibilityRole="button"
                accessibilityLabel={t`Cancel ${job.name}`}
                containerStyle={styles.cancel}
              >
                <Text variant="subheadline" style={{ color: colors.text.link }}>
                  <Trans>Cancel</Trans>
                </Text>
              </PressableScale>
            )}
          </View>
          {job.state === "failed" ? (
            <Text variant="footnote" pointerEvents="none" style={[styles.note, { color: colors.status.dangerText }]}>
              {jobWords(job)}
            </Text>
          ) : (
            <View style={[styles.track, { backgroundColor: colors.bg.sunken }]} aria-hidden pointerEvents="none">
              <View style={[styles.fill, { backgroundColor: colors.accent.solid, width: `${Math.round(progressOf(job) * 100)}%` }]} />
            </View>
          )}
        </View>
      ))}
      {jobs.length > SHOWN ? (
        <Text variant="footnote" color="secondary" style={styles.more}>
          {plural(jobs.length - SHOWN, { one: "and # more", other: "and # more" })}
        </Text>
      ) : null}
    </View>
  );
}

const PAD = strip.pad;
const styles = StyleSheet.create({
  // the top and end padding belong to the 48 dp line, so its bounds are its own and nothing clips it
  strip: {
    position: "absolute",
    start: 12,
    end: 12,
    maxWidth: 480,
    alignSelf: "center",
    paddingStart: PAD,
    paddingBottom: PAD,
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  all: { paddingTop: PAD, marginEnd: PAD, gap: 8 },
  allTrack: { height: 4, borderRadius: 2, overflow: "hidden" },
  job: {},
  nextJob: progress.nextJob,
  line: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: TARGET },
  name: { flex: 1, minWidth: 0 },
  done: { marginEnd: PAD },
  note: { marginTop: strip.belowLine - strip.lineExtra / 2, marginEnd: PAD },
  more: { marginTop: strip.betweenJobs, marginEnd: PAD },
  ...hit,
  track: { position: "absolute", start: 0, end: PAD, bottom: progress.trackBottom, height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 2 },
});
