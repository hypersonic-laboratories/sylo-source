/**
 * The app's own scanner, on a phone: the QR another device shows, read by this phone's camera for Add a device and Use your other device.
 * The camera is asked for when the scanner first opens, never before. Frames are read on the phone for a QR and kept nowhere: no picture
 * is taken or recorded, and the microphone is never used. Only this build's own pairing link counts, read as the link handler reads one
 * (src/core/pairing/link.ts `scanned`), which hands its code over; anything else says so, and the scanner looks on.
 */
import { type BarcodeScanningResult, CameraView } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { AppState, Linking, StyleSheet } from "react-native";

import { buildSettings } from "@/core/config/build-settings";
import { scanned } from "@/core/pairing/link";
import type { CameraStep } from "@/core/platform/camera-ask";
import { useCameraAsk } from "@/core/platform/use-camera-ask";

import { type ScanCodeProps, ScanPage, type ScanStatus } from "./scan-parts";

/** How long the line for a QR that isn't ours stays after the camera last saw one. */
const STRAY_MS = 3000;
const QR_ONLY = { barcodeTypes: ["qr" as const] };

export function ScanCode({ onScanned, onType, onShow, onBack }: ScanCodeProps) {
  const { step, read } = useCameraAsk();
  const [strayAt, setStrayAt] = useState<number>();
  // the camera reports the same QR many times a second: the first Sylo code read is the only one handed over
  const isDone = useRef(false);

  // the person may allow the camera in the phone's settings and come back
  useEffect(() => {
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "active") void read();
    });
    return () => watch.remove();
  }, [read]);
  useEffect(() => {
    if (strayAt === undefined) return;
    const timer = setTimeout(() => setStrayAt(undefined), STRAY_MS);
    return () => clearTimeout(timer);
  }, [strayAt]);

  const onCode = ({ data }: BarcodeScanningResult) => {
    if (isDone.current) return;
    if (scanned(data, buildSettings().env ?? "")) {
      isDone.current = true;
      onScanned();
      return;
    }
    setStrayAt(Date.now());
  };

  const status = statusOf(step);
  return (
    <ScanPage
      status={status}
      isStray={strayAt !== undefined}
      picture={
        status === "scanning" ? (
          <CameraView style={StyleSheet.absoluteFill} facing="back" mute barcodeScannerSettings={QR_ONLY} onBarcodeScanned={onCode} />
        ) : null
      }
      onSettings={() => void Linking.openSettings()}
      onType={onType}
      onShow={onShow}
      onBack={onBack}
    />
  );
}

function statusOf(step: CameraStep): ScanStatus {
  if (step === "allowed") return "scanning";
  return step === "off" ? "denied" : "asking";
}
