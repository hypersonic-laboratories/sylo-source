/** A song being made: the elapsed time, a bar that has no percent (nothing says how far along it is), and each take as it lands. */
import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Text } from "@/ui";
import { useAutoplay } from "./autoplay";
import type { Job } from "./data/reduce";
import { music, useMusic } from "./data/store";
import { clock } from "./model";
import { Art } from "./parts";
import { playSongs } from "./play";
import { refusalWords, takeRefusal } from "./words";

/** The jobs the screen shows: making ones, and ready or failed ones for the ten minutes after they ended. */
export function useJobs(): Job[] {
  const jobs = useMusic((s) => s.jobs);
  return Object.values(jobs).sort((a, b) => b.startedAt - a.startedAt);
}

function useElapsed(since: number, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return Math.max(0, now - since);
}

/** A take's status line in full (never cut to its label): "Take 1 · Ready" when two takes were made, the state alone for one. */
export function takeLine(takes: number, take: Job["takes"][number], held: boolean, kept: boolean): string {
  const state = take.state === "making" ? t`Still making` : take.state === "failed" ? t`This take didn’t work` : kept ? t`Kept` : t`Ready`;
  return held && takes > 1 ? `${t`Take ${take.take}`} · ${state}` : state;
}

export function MakingRow({ job }: { job: Job }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const tracks = useMusic((s) => s.tracks);
  const making = job.state === "making";
  const elapsed = useElapsed(job.startedAt, making);
  const [kept, setKept] = useState<number | undefined>(undefined);
  // only an ask this device still holds for autoplay may say it plays by itself; any other song is ready for a tap
  const outcome = useAutoplay((s) => (job.ask === undefined ? undefined : s[job.ask]));
  const ready = job.takes.filter((take) => take.state === "ready" && take.track !== undefined);
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.sunken }]} testID="music-making">
      {making ? (
        <>
          <Text variant="subheadline.strong">{t`Making your song`}</Text>
          <Text variant="footnote" color="secondary">
            {outcome === "waiting" ? t`${clock(elapsed)} so far. It plays as soon as it is made.` : t`${clock(elapsed)} so far.`}
          </Text>
          <Bar />
        </>
      ) : job.state === "failed" && ready.length === 0 ? (
        <Text variant="subheadline.strong" color="danger">
          {refusalWords(takeRefusal(job.takes[0]), "make")}
        </Text>
      ) : null}
      {!making && ready.length > 0 && (outcome === "held" || outcome === "next") ? (
        <Text variant="subheadline.strong">{outcome === "next" ? t`Plays next` : t`Your song is ready`}</Text>
      ) : null}
      {job.takes.map((take) => {
        const song = take.track === undefined ? undefined : tracks[take.track];
        return (
          <View key={take.take} style={styles.take}>
            <View style={styles.takeTop}>
              <Art title={song?.title ?? String(take.take)} size={40} />
              <View style={styles.words}>
                <Text variant="body" numberOfLines={2}>
                  {song?.title ?? t`Take ${take.take}`}
                </Text>
                <Text variant="footnote" color="secondary">
                  {takeLine(job.takes.length, take, song !== undefined, kept === take.take)}
                </Text>
              </View>
            </View>
            {song ? (
              <View style={styles.buttons}>
                <Button label={t`Play`} variant="secondary" size="compact" onPress={() => void playSongs([song])} />
                {ready.length === 2 && kept === undefined ? (
                  <Button
                    label={t`Keep this one`}
                    variant="ghost"
                    size="compact"
                    onPress={() => {
                      setKept(take.take);
                      void music.keepTake(job.id, take.take);
                    }}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** An indeterminate bar: it says something is going on, never how much. */
function Bar() {
  const { colors } = useTheme();
  const [on, setOn] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setOn((v) => !v), 900);
    return () => clearInterval(timer);
  }, []);
  return (
    <View style={[styles.bar, { backgroundColor: colors.border.subtle }]} accessibilityRole="progressbar" accessibilityLabel={t`Making your song`}>
      <View style={[styles.fill, { backgroundColor: colors.accent.solid, marginLeft: on ? "55%" : "0%" }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, padding: 16, gap: 8, marginTop: 12 },
  take: { gap: 8 },
  takeTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 52 },
  words: { flex: 1, minWidth: 0 },
  bar: { height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { width: "45%", height: 4, borderRadius: 2 },
});
