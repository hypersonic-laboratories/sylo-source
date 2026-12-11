/**
 * The scanner's page: where the camera's picture goes, the line for a QR that isn't ours, what to do when the camera isn't allowed, and
 * typing the code instead. ScanCode (.native: the camera; .web: none) fills it; the sample-data build draws it with a stand-in for the
 * picture. Every word is SCAN_WORDS, on PairShell like the rest of pairing.
 */
import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { PairActions, PairShell } from "./PairShell";
import { PAIR } from "./pair-words";
import { Waiting } from "./parts";

/** What a person reads on and around the scanner. */
export const SCAN_WORDS = Object.freeze({
  get title() {
    return PAIR.scanTitle;
  },
  get lede() {
    return PAIR.scanLine;
  },
  get asking() {
    return t`Asking to use the camera…`;
  },
  get stray() {
    return t`That isn't a Sylo code.`;
  },
  get denied() {
    return t`The camera is off for Sylo. Turn it on in Settings, or type the code.`;
  },
  get settings() {
    return t`Open Settings`;
  },
  get none() {
    return t`There's no camera to scan with. Type the code.`;
  },
  get show() {
    return PAIR.showInstead;
  },
  get type() {
    return PAIR.typeInstead;
  },
  get picture() {
    return t`The camera, looking for a QR code`;
  },
});

/** `asking`: the camera's permission is being asked or read. `scanning`: the camera is on. `denied`: not allowed. `none`: no camera here. */
export type ScanStatus = "asking" | "scanning" | "denied" | "none";

/** What every ScanCode takes: where the person goes from it. */
export interface ScanCodeProps {
  /** Unused by the page itself (it is always Scan a code); kept for callers that name the flow they are in (onboarding's Approve). */
  readonly title?: string;
  /** A Sylo code was read and handed over (src/core/pairing/handoff.ts): the pairing screen takes it now. */
  readonly onScanned: () => void;
  readonly onType: () => void;
  /** Shows this device's own code instead: the other way to pair, one tap from the camera. Where the flow has no code to show, none. */
  readonly onShow?: (() => void) | undefined;
  readonly onBack: () => void;
}

export function ScanPage({
  status,
  isStray,
  picture,
  onSettings,
  onType,
  onShow,
  onBack,
}: {
  status: ScanStatus;
  isStray: boolean;
  picture?: ReactNode;
  onSettings?: () => void;
  onType: () => void;
  onShow?: (() => void) | undefined;
  onBack: () => void;
}) {
  useLanguageUpdates();
  const line = status === "denied" ? SCAN_WORDS.denied : status === "none" ? SCAN_WORDS.none : SCAN_WORDS.lede;
  return (
    <PairShell
      title={SCAN_WORDS.title}
      line={line}
      onBack={onBack}
      footer={
        <PairActions>
          {status === "denied" && onSettings ? <Button label={SCAN_WORDS.settings} onPress={onSettings} /> : null}
          {onShow ? <Button label={SCAN_WORDS.show} variant="secondary" onPress={onShow} /> : null}
          <Button label={SCAN_WORDS.type} variant={onShow ? "ghost" : "secondary"} onPress={onType} />
        </PairActions>
      }
    >
      {status === "asking" ? <Waiting line={SCAN_WORDS.asking} /> : null}
      {status === "scanning" ? (
        <View style={styles.picture} accessible accessibilityRole="image" accessibilityLabel={SCAN_WORDS.picture}>
          {picture}
        </View>
      ) : null}
      <View accessibilityLiveRegion="polite">
        {status === "scanning" && isStray ? (
          <Text variant="body" color="danger" align="center" accessibilityRole="alert">
            {SCAN_WORDS.stray}
          </Text>
        ) : null}
      </View>
    </PairShell>
  );
}

/** The sample-data build's stand-in for the camera's picture: a dark square where a phone shows what its camera sees. */
export function PictureStandIn() {
  return <View style={styles.standIn} />;
}

const styles = StyleSheet.create({
  picture: { width: "100%", maxWidth: 340, aspectRatio: 1, alignSelf: "center", borderRadius: 28, borderCurve: "continuous", overflow: "hidden" },
  standIn: { flex: 1, backgroundColor: "#1C1C1E" },
});
