/**
 * The camera reading a site's authenticator QR code for Add an authenticator code: only an `otpauth://` code counts, handed to the form at
 * once and kept nowhere else; frames are read on the phone and no picture is taken. The web build takes ScanKey.tsx, which has no camera.
 */

import { t } from "@lingui/core/macro";
import { type BarcodeScanningResult, CameraView } from "expo-camera";
import { useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useCameraAsk } from "@/core/platform/use-camera-ask";
import { radius } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

const QR_ONLY = { barcodeTypes: ["qr" as const] };

/** Whether this build can scan a key's QR code. */
export const CAN_SCAN_KEY = true;

export function ScanKey({ onKey }: { onKey: (key: string) => void }) {
  useLanguageUpdates();
  const { step } = useCameraAsk();
  const done = useRef(false);
  const onCode = ({ data }: BarcodeScanningResult) => {
    if (done.current || !/^otpauth:\/\//i.test(data)) return;
    done.current = true;
    onKey(data);
  };
  if (step !== "allowed") {
    return (
      <Text variant="footnote" color="secondary" style={styles.words}>
        {step === "off" ? t`Allow the camera in Settings to scan, or type the key.` : t`Asking for the camera…`}
      </Text>
    );
  }
  return (
    <View style={styles.frame}>
      <CameraView style={StyleSheet.absoluteFill} facing="back" mute barcodeScannerSettings={QR_ONLY} onBarcodeScanned={onCode} />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { height: 240, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden", marginHorizontal: 16 },
  words: { marginHorizontal: 16 },
});
