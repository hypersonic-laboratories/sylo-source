/**
 * Approve your computer: scan or type the code it shows, read what is asking, and approve it with Face ID or the passcode. The pairing is
 * the app's own (approve.ts): every sentence about what is asking and every warning is the pairing's (src/core/pairing/words.ts), drawn on
 * this page's look. Approved and joined, the computer's name is kept and the page moves on; the code itself is never kept.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { MOCK } from "@/api/config";
import { rememberApproved } from "@/core/pairing/joined";
import { useTheme } from "@/design";
import { ComputerName, LengthChoice } from "@/features/pairing/ApprovalSheet";
import { Ended, TypeCode } from "@/features/pairing/parts";
import { ScanCode } from "@/features/pairing/ScanCode";
import { PictureStandIn } from "@/features/pairing/scan-parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { setWhere } from "@/state/onboarding";
import { Button, Segmented, Text } from "@/ui";
import { back, computerRecord, goOn } from "./go";
import { WherePage } from "./parts";
import { SCANS } from "./Setup";
import { useComputerApprove } from "./useComputerApprove";
import { APPROVE } from "./words";

type Mode = "scan" | "type";
const MODES = [
  { id: "scan" as const, label: APPROVE.scan },
  { id: "type" as const, label: APPROVE.type },
];
/** The sample-data build's stand-in camera "reads" the computer's code after this long. */
const SAMPLE_SCAN_MS = 2200;

export function Approve() {
  useLanguageUpdates();
  const state = useComputerApprove();
  const [mode, setMode] = useState<Mode>(SCANS ? "scan" : "type");
  const leave = () => back("/where/waiting");
  const label = useRef<string | undefined>(undefined);
  if (state.asking?.label) label.current = state.asking.label;

  // approved: the computer is kept as joining from here, so a quit while it finishes reopens on its moving in, never on approving it again.
  // Added, the device the approval named is held in memory beside its name (never kept): the next page waits for the chain to name it
  useEffect(() => {
    const joined = label.current ?? t`your computer`;
    if (state.step === "adding") setWhere({ ...computerRecord(), joined });
    if (state.step === "added") {
      if (state.added !== undefined) rememberApproved({ label: joined, device: state.added });
      goOn({ joined }, "replace");
    }
  }, [state.step, state.added]);

  // the sample camera: a moment of looking, then the computer's code, as a scan hands it over
  useEffect(() => {
    if (!MOCK || mode !== "scan" || state.step !== "typing") return;
    const t = setTimeout(state.takeHanded, SAMPLE_SCAN_MS);
    return () => clearTimeout(t);
  }, [mode, state.step, state.takeHanded]);

  if (!state.isAvailable) return <WherePage title={APPROVE.title} lede={t`Sign in on this device first.`} onBack={leave} />;

  switch (state.step) {
    case "idle":
    case "starting":
    case "showing":
    case "typing": {
      if (mode === "scan" && !MOCK) {
        return (
          <ScanCode
            title={APPROVE.title}
            onScanned={() => {
              setMode("type");
              state.takeHanded();
            }}
            onType={() => setMode("type")}
            onBack={leave}
          />
        );
      }
      return (
        <WherePage title={APPROVE.title} lede={mode === "scan" ? APPROVE.ledeScan : APPROVE.ledeType} onBack={leave}>
          {SCANS ? <Segmented label={APPROVE.title} options={MODES} value={mode} onChange={setMode} /> : null}
          {mode === "scan" ? (
            <Viewfinder />
          ) : (
            <View style={styles.type}>
              {/* the page's one field takes focus as it shows, as on the other pairing pages: a computer's window has no camera to scan with */}
              <TypeCode typed={state.typed} problem={state.typedProblem} onType={state.setTyped} onSubmit={state.submit} focus />
              <Text variant="footnote" color="tertiary" style={styles.center}>
                {APPROVE.changes}
              </Text>
            </View>
          )}
        </WherePage>
      );
    }
    case "finding":
    case "waiting":
    case "adding":
      return (
        <WherePage title={APPROVE.title} onBack={state.step === "adding" ? undefined : leave}>
          <Wait line={state.step === "finding" ? APPROVE.finding : state.step === "waiting" ? APPROVE.waiting : APPROVE.adding} />
        </WherePage>
      );
    case "asking":
    case "approving": {
      const words = state.words;
      return (
        <WherePage
          art="home-other"
          title={words?.title ?? APPROVE.title}
          lede={words?.what}
          footer={
            <>
              <Button label={APPROVE.approve} onPress={state.approve} loading={state.step === "approving"} accessibilityHint={APPROVE.confirm} />
              <Button label={APPROVE.decline} variant="ghost" onPress={state.decline} disabled={state.step === "approving"} />
            </>
          }
        >
          <AskingCard says={words?.says} where={words?.where} warning={words?.warning} problem={state.problem} />
          {words && "lengths" in words ? (
            <LengthChoice lengths={words.lengths} chosen={state.length} disabled={state.step === "approving"} onChoose={state.choose} />
          ) : null}
          {words && "lengths" in words ? (
            <ComputerName value={state.computer ?? ""} disabled={state.step === "approving"} onChange={state.nameComputer} />
          ) : null}
          {words && "ending" in words ? (
            <Text variant="footnote" color="tertiary" style={styles.caption}>
              {words.ending}
            </Text>
          ) : null}
        </WherePage>
      );
    }
    case "ended":
      return (
        <WherePage title={APPROVE.title} onBack={leave}>
          <Ended line={state.ended?.line ?? ""} onRetry={state.retry} onLeave={leave} />
        </WherePage>
      );
    default:
      return <WherePage title={APPROVE.title} onBack={leave} />;
  }
}

/** Where the camera's picture goes, framed: the sample-data build's stand-in, with the code's corners. */
function Viewfinder() {
  useLanguageUpdates();
  return (
    <View style={styles.finder} accessible accessibilityRole="image" accessibilityLabel={t`The camera, looking for the code`}>
      <PictureStandIn />
      <View style={styles.frame} pointerEvents="none" />
    </View>
  );
}

function Wait({ line }: { line: string }) {
  return (
    <View style={styles.wait} accessibilityLiveRegion="polite">
      <ActivityIndicator />
      <Text variant="body" color="secondary" style={styles.center}>
        {line}
      </Text>
    </View>
  );
}

/** What the computer says it is, where our servers saw it, and the warning, in a card. */
function AskingCard({ says, where, warning, problem }: { says?: string; where?: string; warning?: string; problem?: string }) {
  const { colors, elevation } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      {says ? <Text variant="headline">{says}</Text> : null}
      {where ? (
        <Text variant="subheadline" color="secondary">
          {where}
        </Text>
      ) : null}
      {warning ? (
        <Text variant="footnote" color="warning">
          {warning}
        </Text>
      ) : null}
      {problem ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {problem}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  type: { gap: 4 },
  center: { textAlign: "center" },
  caption: { marginHorizontal: 4 },
  finder: { width: "100%", maxWidth: 320, aspectRatio: 1, alignSelf: "center", borderRadius: 28, borderCurve: "continuous", overflow: "hidden" },
  frame: { position: "absolute", top: 48, left: 48, right: 48, bottom: 48, borderRadius: 18, borderWidth: 3, borderColor: "rgba(255,255,255,.85)" },
  wait: { alignItems: "center", gap: 12, paddingVertical: 24 },
  card: { borderRadius: 24, borderCurve: "continuous", padding: 18, gap: 8 },
});
