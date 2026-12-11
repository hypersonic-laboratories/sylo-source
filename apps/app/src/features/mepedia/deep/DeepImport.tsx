/**
 * Deep import: the person's full history from another app. For the app picked, the steps to ask it for the export, then the step that opens it
 * (the zip or the JSON, as it came), what it held, and a button to send it.
 *
 *   ① Open ChatGPT, then Settings → Data controls.
 *   ② Under Export data, choose Export, then Confirm export.
 *   ③ ChatGPT emails you …
 *   ▤ Choose the file                                 [Choose file]          or drop it here (the web and the desktop app)
 *
 *   ready:  [logo] 981 messages from you in 175 conversations. Sylo reads …   [ Start import ] [ Choose another file ]
 *
 * - The export is opened on this device (./read-export): the pictures and the rest of the archive are never read, and what goes to your Sylo
 *   (the screen sends it, as a source of the history kind) is the person's own words with the day each was said, and the start of the reply each
 *   answers. This is why the reading is here and not on the server: the server holds nothing readable but under a key only the person's devices
 *   have, and the export is the whole of their history.
 * - Where Sylo can't read an app's export yet, the steps still show and the file step says so, with the way to Quick import.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { copyLabel } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { announce, haptic, useTheme } from "@/design";
import { ErrorLine } from "@/features/settings/parts";
import { usePlan } from "@/features/settings/sparks";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { AssistantLogo } from "../AssistantLogo";
import type { ImportFrom } from "../assistants";
import { Card, Hairline, StepRow, sym } from "../imports/parts";
import { DryRunCard } from "./DryRunCard";
import { useFileDrop } from "./drop";
import type { DryRun } from "./dry-run";
import type { Service } from "./formats";
import { startGate } from "./gate";
import type { History } from "./history";
import { CAN_PICK_EXPORT, pickExport } from "./pick-export";
import { failureWords, type ReadFailure, type ReadProgress, readExport } from "./read-export";
import { APP_OF_SERVICE, deepSteps, readsExport } from "./steps";
import type { HistoryCap } from "./use-history-cap";
import { coverOf, readingWords, readyLines } from "./words";
import type { ByteSource } from "./zip";

/**
 * What was read: who it is from, what is sent, and, for a pack of files, what the dry run shows of it. `answered` reads the same files again for the body
 * with the other side's answers (undefined when they hold none, or can't be read again): called at Start only where the connection takes them, so no
 * other import reads an answer or holds a second body.
 */
export type DeepReady = { service: Service; history: History; answered?: () => Promise<History | undefined>; dry?: DryRun };

type Stage = { kind: "idle" } | { kind: "reading"; progress?: ReadProgress } | { kind: "ready"; ready: DeepReady } | { kind: "failed"; why: ReadFailure };

export function DeepImport({
  from,
  canStart,
  cap = "yes",
  onStart,
  onQuick,
  onReady,
  sample,
}: {
  from: ImportFrom;
  /** Whether Sylo can take an import now (connected, nothing else on its way). */
  canStart: boolean;
  /** Whether the connection takes a full history (`history_import`): where it is open and does not, Start is off and says to update. */
  cap?: HistoryCap;
  onStart: (ready: DeepReady) => void;
  /** The way over to Quick import, for an app whose export Sylo can't read yet. */
  onQuick: () => void;
  /** The file has been read and Start import is showing, so the screen can bring it into view. */
  onReady?: () => void;
  /** Dev, in the sample-data build: files to read as soon as the screen is up, in place of the chooser (for shots). */
  sample?: () => ByteSource[];
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const cover = coverOf(usePlan());
  const { width } = useWindowDimensions();
  const steps = deepSteps(from);
  const reads = readsExport(from);
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  const { phase: copyPhase, copy: writeCopy } = useCopy();
  const busy = useRef(false);
  const target = useRef<View>(null);
  // the chosen files stay open while what was read of them is on screen, so Start can read the answers from them; let go on another file or on leaving
  const release = useRef<(() => void) | undefined>(undefined);
  const letGo = useCallback(() => {
    const done = release.current;
    release.current = undefined;
    done?.();
  }, []);
  useEffect(() => letGo, [letGo]);
  const another = () => {
    letGo();
    setStage({ kind: "idle" });
  };

  const open = useCallback(
    async (files: ByteSource[], done?: () => void) => {
      if (busy.current) return;
      busy.current = true;
      letGo();
      setStage({ kind: "reading" });
      const now = Date.now();
      const result = await readExport(files, (progress) => setStage({ kind: "reading", progress }), steps.service, now);
      busy.current = false;
      if (result.kind === "ok") {
        release.current = done;
        haptic("success");
        const answered = async (): Promise<History | undefined> => {
          const again = await readExport(files, undefined, steps.service, now, { answers: true }).catch(() => undefined);
          // only what the dry run showed: a file that changed since (its plain body differs) sends the plain body the person saw, not the new one
          return again?.kind === "ok" && again.history.text === result.history.text ? again.answered : undefined;
        };
        setStage({
          kind: "ready",
          ready: { service: result.service, history: result.history, answered, ...(result.dry === undefined ? {} : { dry: result.dry }) },
        });
        onReady?.();
      } else {
        done?.();
        haptic("warning");
        announce(failureWords(result.why), { assertive: true, shownIn: "alert" });
        setStage({ kind: "failed", why: result.why });
      }
    },
    [letGo, onReady, steps.service],
  );

  // dev link: the sample files are read once, as if the person had chosen them
  const sampled = useRef(false);
  useEffect(() => {
    if (!__DEV__ || sample === undefined || sampled.current) return;
    sampled.current = true;
    void open(sample());
  }, [open, sample]);

  // a second tap while the picker is up never opens it again (iOS refused the second, and the screen said the file was unreadable)
  const picking = useRef(false);
  const choose = async () => {
    if (busy.current || picking.current) return;
    picking.current = true;
    const picked = await pickExport().finally(() => {
      picking.current = false;
    });
    if (picked.kind === "cancelled") return;
    if (picked.kind === "failed") {
      setStage({ kind: "failed", why: "unreadable" });
      return;
    }
    await open(picked.files, picked.done);
  };
  const dragging = useFileDrop(target, (files) => void open(files), reads && stage.kind !== "ready");

  const copy = async () => {
    if (steps.prompt === undefined) return;
    const landed = await writeCopy(steps.prompt);
    haptic("select");
    setCopied(landed);
  };

  const gate = startGate(canStart, cap);
  const ready = stage.kind === "ready" ? stage.ready : undefined;
  const found = ready === undefined ? undefined : APP_OF_SERVICE[ready.service];

  return (
    <View style={styles.page}>
      {steps.steps.length > 0 ? (
        <Card>
          {steps.steps.map((line, i) => (
            <View key={line}>
              {i > 0 ? <Hairline /> : null}
              <StepRow
                n={i + 1}
                title={line}
                done={i === 0 && steps.prompt !== undefined && copied}
                action={
                  i === 0 && steps.prompt !== undefined
                    ? {
                        label: copyLabel(copied ? "copied" : copyPhase, t`Copy`),
                        onPress: () => void copy(),
                        primary: !copied,
                        done: copied,
                        hint: t`Copies the message to send to ${from}`,
                      }
                    : undefined
                }
              />
            </View>
          ))}
        </Card>
      ) : null}
      {steps.note ? (
        <Text variant="footnote" color="secondary" style={styles.note}>
          {steps.note}
        </Text>
      ) : null}

      {ready?.dry !== undefined && found !== undefined ? (
        <DryRunCard from={found} run={ready.dry} canStart={!gate.disabled} note={gate.note} onStart={() => onStart(ready)} onAnother={another} />
      ) : ready !== undefined && found !== undefined ? (
        <Card>
          <View style={styles.ready}>
            <AssistantLogo from={found} size={56} />
            <View style={styles.readyWords}>
              <Text variant="headline" accessibilityRole="header" accessibilityLiveRegion="polite">
                {found === from ? t`Ready to import from ${found}` : t`This is a ${found} export`}
              </Text>
              {readyLines(ready.history, cover).map((line) => (
                <Text key={line} variant="subheadline" color="secondary">
                  {line}
                </Text>
              ))}
            </View>
          </View>
          <View style={styles.readyButtons}>
            <Button
              label={t`Start import`}
              disabled={gate.disabled}
              onPress={() => onStart(ready)}
              accessibilityHint={t`Sends what you wrote, and the replies it answers, to your Sylo to read`}
            />
            {gate.note !== undefined ? (
              <Text variant="footnote" color="secondary" style={styles.held} accessibilityLiveRegion="polite">
                {gate.note}
              </Text>
            ) : null}
            <Button variant="ghost" label={t`Choose another file`} haptic="select" onPress={another} />
          </View>
        </Card>
      ) : reads ? (
        <View ref={target}>
          <Card lit={dragging}>
            <StepRow
              symbol={sym("doc.zipper", "folder_zip")}
              title={t`Choose the file`}
              line={
                stage.kind === "reading"
                  ? readingWords(stage.progress)
                  : (steps.file ??
                    t`The zip or the JSON, just as it came. It’s opened on this device. Your words and the replies they answer leave this device.`)
              }
              action={
                CAN_PICK_EXPORT
                  ? {
                      label: t`Choose file`,
                      onPress: () => void choose(),
                      primary: true,
                      disabled: stage.kind === "reading",
                      hint: t`Opens your files. Choose the export you downloaded`,
                    }
                  : undefined
              }
            />
            {stage.kind === "reading" ? <ActivityIndicator size="small" color={colors.text.secondary} style={styles.spin} accessible={false} /> : null}
          </Card>
          {stage.kind === "failed" ? <ErrorLine text={failureWords(stage.why)} style={styles.problem} /> : null}
          {Platform.OS === "web" && width >= 700 ? (
            <Text variant="footnote" color="tertiary" style={styles.note}>
              <Trans>Or drop it on this page.</Trans>
            </Text>
          ) : null}
        </View>
      ) : (
        <Card>
          <StepRow
            symbol={sym("clock", "schedule")}
            title={t`Choose the file`}
            line={from === "Another app" ? t`Coming soon for other apps.` : t`Coming soon for ${from}: Sylo can’t read its export yet.`}
            action={{ label: t`Quick import`, onPress: onQuick }}
          />
        </Card>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 12 },
  note: { paddingHorizontal: 4 },
  spin: { position: "absolute", top: 12, right: 14 },
  problem: { marginTop: 8, paddingHorizontal: 4 },
  ready: { flexDirection: "row", gap: 14, padding: 16, alignItems: "flex-start" },
  readyWords: { flex: 1, gap: 4 },
  readyButtons: { paddingHorizontal: 16, paddingBottom: 16, gap: 6 },
  held: { paddingHorizontal: 4 },
});
